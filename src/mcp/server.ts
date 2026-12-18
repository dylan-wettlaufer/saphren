import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { CORE_VERSION, getErrnoCode, type ProposalHistoryRecord } from "@core/index";
import type { AgentEditAppliedEvent, ProposalActor } from "@shared/workspace-types";
import type { BoardConverter } from "./board-converter";
import {
  API_V1_PREFIX,
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  generateMcpToken,
  MCP_PATH,
} from "./config-store";
import { handleApiV1Request } from "./http-api";
import { createWorkspaceOperations, type WorkspaceOperations } from "./operations";
import {
  registerSaphrenTools,
  type McpMutationExecutor,
  type WorkspaceStateGetter,
} from "./tools";

const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;
const BEARER_PREFIX = "bearer ";
const DEFAULT_BIND_RETRY_ATTEMPTS = 3;
const DEFAULT_BIND_RETRY_DELAY_MS = 170;

/** Error thrown when the configured local MCP TCP port remains occupied after retries. */
export class McpPortInUseError extends Error {
  readonly code = "EADDRINUSE" as const;
  readonly port: number;

  constructor(port: number) {
    super(`Port ${port} on ${DEFAULT_BIND_HOST} is already in use`);
    this.name = "McpPortInUseError";
    this.port = port;
  }
}

/** Configuration options for `SaphrenMcpServer`. */
export interface SaphrenMcpServerOptions {
  /** Dynamic workspace getter evaluated on each tool call. */
  getWorkspaceState: WorkspaceStateGetter;
  /** Optional OS Trash handler used by the built-in mutation executor for `delete_file`. */
  trashItem?: (targetPath: string) => Promise<void>;
  /** Optional callback notified whenever an agent mutation is applied directly to disk. */
  onEditApplied?: (event: AgentEditAppliedEvent, record: ProposalHistoryRecord) => void;
  /** Optional controller-provided mutation executor coordinating watcher, history, and IPC events. */
  mutationExecutor?: McpMutationExecutor;
  /** Optional converter transforming Mermaid syntax or Excalidraw elements into `.excalidraw` JSON. */
  boardConverter?: BoardConverter;
  /** Optional callback notified whenever the number of active MCP client sessions changes. */
  onClientsChanged?: (connectedClients: number) => void;
  /** Whether the optional `/mcp` protocol endpoint is enabled (default: `true`). `/api/v1/*` is always enabled while running. */
  mcpEnabled?: boolean;
  /**
   * TCP port to bind on `127.0.0.1`.
   *
   * Defaults to `4721`. On `EADDRINUSE` for a non-zero port, retries binding briefly
   * before failing with `McpPortInUseError` rather than hopping to a random port.
   * Pass `0` in tests to bind an ephemeral port cleanly.
   */
  port?: number;
  /** Optional explicit Bearer token; when omitted, a random 256-bit hex token is generated. */
  token?: string;
  /** Number of `EADDRINUSE` retries after the initial bind attempt (default: `3`). */
  bindRetryAttempts?: number;
  /** Delay in milliseconds between `EADDRINUSE` bind retries (default: `170`). */
  bindRetryDelayMs?: number;
}

/** Snapshot of the MCP HTTP server runtime status for main/UI reporting. */
export interface McpServerStatus {
  readonly running: boolean;
  readonly mcpEnabled: boolean;
  readonly url: string | null;
  readonly apiUrl: string | null;
  readonly port: number | null;
  readonly token: string;
  readonly connectedClients: number;
}

interface ActiveSession {
  readonly server: McpServer;
  readonly transport: StreamableHTTPServerTransport;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request body exceeds maximum allowed size");
    this.name = "PayloadTooLargeError";
  }
}

function isAllowedHost(hostHeader: string | string[] | undefined, boundPort: number): boolean {
  if (typeof hostHeader !== "string") {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  return normalized === `${DEFAULT_BIND_HOST}:${boundPort}` || normalized === `localhost:${boundPort}`;
}

function isAllowedOrigin(originHeader: string | string[] | undefined, boundPort: number): boolean {
  if (originHeader === undefined) {
    // Non-browser CLI agents (Claude Code, Codex, etc.) normally omit Origin.
    return true;
  }
  if (typeof originHeader !== "string") {
    return false;
  }
  const normalized = originHeader.trim().toLowerCase();
  return (
    normalized === `http://${DEFAULT_BIND_HOST}:${boundPort}` ||
    normalized === `http://localhost:${boundPort}`
  );
}

function isAuthorized(authHeader: string | string[] | undefined, expectedToken: string): boolean {
  if (typeof authHeader !== "string") {
    return false;
  }
  if (
    authHeader.length <= BEARER_PREFIX.length ||
    authHeader.slice(0, BEARER_PREFIX.length).toLowerCase() !== BEARER_PREFIX
  ) {
    return false;
  }

  const providedBuf = Buffer.from(authHeader.slice(BEARER_PREFIX.length), "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

function extractSessionId(header: string | string[] | undefined): string | undefined {
  if (typeof header === "string" && header.length > 0) {
    return header;
  }
  return undefined;
}

function extractClientActor(parsedBody: unknown): ProposalActor {
  if (typeof parsedBody !== "object" || parsedBody === null) {
    return { name: "unknown" };
  }
  const params = (parsedBody as Record<string, unknown>)["params"];
  if (typeof params !== "object" || params === null) {
    return { name: "unknown" };
  }
  const clientInfo = (params as Record<string, unknown>)["clientInfo"];
  if (typeof clientInfo !== "object" || clientInfo === null) {
    return { name: "unknown" };
  }
  const rawName = (clientInfo as Record<string, unknown>)["name"];
  const rawVersion = (clientInfo as Record<string, unknown>)["version"];
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (name.length === 0) {
    return { name: "unknown" };
  }
  const version = typeof rawVersion === "string" ? rawVersion.trim() : "";
  return version.length > 0 ? { name, version } : { name };
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): void {
  if (res.headersSent) {
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

function sendJsonRpcError(
  res: ServerResponse,
  statusCode: number,
  code: number,
  message: string,
  extraHeaders?: Record<string, string>,
): void {
  sendJson(
    res,
    statusCode,
    {
      jsonrpc: "2.0",
      error: { code, message },
      id: null,
    },
    extraHeaders,
  );
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const declaredLength = req.headers["content-length"];
    if (typeof declaredLength === "string") {
      const parsedLength = Number(declaredLength);
      if (Number.isFinite(parsedLength) && parsedLength > MAX_REQUEST_BODY_BYTES) {
        req.resume();
        reject(new PayloadTooLargeError());
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_REQUEST_BODY_BYTES) {
        req.removeAllListeners("data");
        req.removeAllListeners("end");
        req.resume();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });

    req.on("error", reject);
  });
}

function listenOnce(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      const addr = server.address() as AddressInfo | null;
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to determine bound TCP port"));
        return;
      }
      resolve(addr.port);
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, DEFAULT_BIND_HOST);
  });
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  if (ms <= 0) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Local Streamable HTTP MCP server for Saphren.
 *
 * Binds strictly to `127.0.0.1`, validates `Host` and `Origin` headers against an explicit
 * loopback allowlist, authenticates every request with a constant-time Bearer token check,
 * manages concurrent MCP sessions in memory, and evaluates workspace state dynamically per tool call.
 */
export class SaphrenMcpServer {
  private readonly getWorkspaceState: WorkspaceStateGetter;
  private readonly trashItem?: (targetPath: string) => Promise<void>;
  private readonly onEditApplied?: (
    event: AgentEditAppliedEvent,
    record: ProposalHistoryRecord,
  ) => void;
  private readonly mutationExecutor?: McpMutationExecutor;
  private readonly boardConverter?: BoardConverter;
  private readonly onClientsChanged?: (connectedClients: number) => void;
  private readonly operations: WorkspaceOperations;
  private readonly configuredPort: number;
  private readonly token: string;
  private readonly bindRetryAttempts: number;
  private readonly bindRetryDelayMs: number;
  private mcpEnabled: boolean;

  private httpServer: Server | null = null;
  private boundPort: number | null = null;
  private startPromise: Promise<McpServerStatus> | null = null;
  private startAbortController: AbortController | null = null;
  private readonly sessions = new Map<string, ActiveSession>();

  constructor(options: SaphrenMcpServerOptions) {
    if (options.token !== undefined && options.token.trim().length === 0) {
      throw new Error("MCP server token must be a non-empty string");
    }
    if (
      options.port !== undefined &&
      (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535)
    ) {
      throw new RangeError(`Invalid MCP server port: ${options.port}`);
    }
    if (
      options.bindRetryAttempts !== undefined &&
      (!Number.isInteger(options.bindRetryAttempts) || options.bindRetryAttempts < 0)
    ) {
      throw new RangeError(`Invalid MCP bindRetryAttempts: ${options.bindRetryAttempts}`);
    }
    if (
      options.bindRetryDelayMs !== undefined &&
      (!Number.isFinite(options.bindRetryDelayMs) || options.bindRetryDelayMs < 0)
    ) {
      throw new RangeError(`Invalid MCP bindRetryDelayMs: ${options.bindRetryDelayMs}`);
    }

    this.getWorkspaceState = options.getWorkspaceState;
    this.trashItem = options.trashItem;
    this.onEditApplied = options.onEditApplied;
    this.mutationExecutor = options.mutationExecutor;
    this.boardConverter = options.boardConverter;
    this.onClientsChanged = options.onClientsChanged;
    this.operations = createWorkspaceOperations({
      getWorkspaceState: options.getWorkspaceState,
      trashItem: options.trashItem,
      onEditApplied: options.onEditApplied,
      mutationExecutor: options.mutationExecutor,
      boardConverter: options.boardConverter,
    });
    this.mcpEnabled = options.mcpEnabled ?? true;
    this.configuredPort = options.port ?? DEFAULT_BIND_PORT;
    this.token = options.token ?? generateMcpToken();
    this.bindRetryAttempts = options.bindRetryAttempts ?? DEFAULT_BIND_RETRY_ATTEMPTS;
    this.bindRetryDelayMs = options.bindRetryDelayMs ?? DEFAULT_BIND_RETRY_DELAY_MS;
  }

  /** Returns whether the optional `/mcp` endpoint is currently enabled. */
  isMcpEnabled(): boolean {
    return this.mcpEnabled;
  }

  /**
   * Enables or disables the optional `/mcp` protocol endpoint dynamically while keeping
   * the local CLI JSON API (`/api/v1/*`) listening uninterrupted.
   */
  async setMcpEnabled(enabled: boolean): Promise<void> {
    if (this.mcpEnabled === enabled) {
      return;
    }
    this.mcpEnabled = enabled;
    if (!enabled) {
      await this.closeAllMcpSessions();
    }
  }

  /** Returns the current running status, bound URLs/port, Bearer token, and active client count. */
  getStatus(): McpServerStatus {
    const running = this.httpServer !== null && this.boundPort !== null;
    return {
      running,
      mcpEnabled: this.mcpEnabled,
      url: running ? `http://${DEFAULT_BIND_HOST}:${this.boundPort}${MCP_PATH}` : null,
      apiUrl: running ? `http://${DEFAULT_BIND_HOST}:${this.boundPort}${API_V1_PREFIX}` : null,
      port: running ? this.boundPort : null,
      token: this.token,
      connectedClients: running ? this.sessions.size : 0,
    };
  }

  /** Starts the local HTTP server on `127.0.0.1` and returns its live status. */
  async start(): Promise<McpServerStatus> {
    if (this.httpServer !== null && this.boundPort !== null) {
      return this.getStatus();
    }
    if (this.startPromise !== null) {
      return this.startPromise;
    }

    const abortController = new AbortController();
    this.startAbortController = abortController;
    this.startPromise = this.startInternal(abortController.signal).finally(() => {
      if (this.startAbortController === abortController) {
        this.startAbortController = null;
      }
      this.startPromise = null;
    });
    return this.startPromise;
  }

  /** Closes all active MCP sessions and stops listening on the local TCP port. */
  async stop(): Promise<void> {
    if (this.startAbortController) {
      this.startAbortController.abort();
    }
    if (this.startPromise !== null) {
      try {
        await this.startPromise;
      } catch {
        // Ignore startup errors when stopping.
      }
    }

    const server = this.httpServer;
    this.httpServer = null;
    this.boundPort = null;

    await this.closeAllMcpSessions();

    if (!server) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err && getErrnoCode(err) !== "ERR_SERVER_NOT_RUNNING") {
          reject(err);
          return;
        }
        resolve();
      });
      // Tear down idle keep-alive sockets and SSE streams so shutdown never stalls.
      server.closeAllConnections();
    });
  }

  private async closeAllMcpSessions(): Promise<void> {
    const activeSessions = Array.from(this.sessions.values());
    if (activeSessions.length === 0) {
      return;
    }
    this.sessions.clear();
    await Promise.allSettled(
      activeSessions.map(async (session) => {
        await session.transport.close();
        await session.server.close();
      }),
    );
    this.onClientsChanged?.(0);
  }

  private createHttpServer(): Server {
    return createServer((req, res) => {
      void this.handleHttpRequest(req, res).catch(() => {
        sendJsonRpcError(res, 500, -32603, "Internal server error");
      });
    });
  }

  private async startInternal(signal: AbortSignal): Promise<McpServerStatus> {
    const targetPort = this.configuredPort;
    const maxRetries = targetPort === 0 ? 0 : this.bindRetryAttempts;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (signal.aborted) {
        throw new Error("MCP server startup aborted");
      }

      const server = this.createHttpServer();
      try {
        const boundPort = await listenOnce(server, targetPort);
        if (signal.aborted) {
          server.close();
          server.closeAllConnections();
          throw new Error("MCP server startup aborted");
        }
        this.httpServer = server;
        this.boundPort = boundPort;
        return this.getStatus();
      } catch (err) {
        server.close();
        if (getErrnoCode(err) !== "EADDRINUSE") {
          throw err;
        }
        if (attempt < maxRetries) {
          const shouldContinue = await waitWithAbort(this.bindRetryDelayMs, signal);
          if (!shouldContinue) {
            throw new Error("MCP server startup aborted");
          }
          continue;
        }
        throw new McpPortInUseError(targetPort);
      }
    }

    throw new McpPortInUseError(targetPort);
  }

  private createProtocolServer(actor: ProposalActor): McpServer {
    const mcpServer = new McpServer({
      name: "saphren",
      version: CORE_VERSION,
    });
    registerSaphrenTools(mcpServer, {
      getWorkspaceState: this.getWorkspaceState,
      trashItem: this.trashItem,
      onEditApplied: this.onEditApplied,
      mutationExecutor: this.mutationExecutor,
      boardConverter: this.boardConverter,
      actor,
    });
    return mcpServer;
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const boundPort = this.boundPort;
    if (boundPort === null || !isAllowedHost(req.headers.host, boundPort)) {
      sendJson(res, 403, { error: "Forbidden: Invalid Host header" });
      return;
    }

    if (!isAllowedOrigin(req.headers.origin, boundPort)) {
      sendJson(res, 403, { error: "Forbidden: Origin not allowed" });
      return;
    }

    const url = new URL(req.url ?? "/", `http://${DEFAULT_BIND_HOST}`);
    const pathname = url.pathname;
    const isApiRoute = pathname.startsWith(`${API_V1_PREFIX}/`);
    if (!isApiRoute && pathname !== MCP_PATH) {
      sendJson(res, 404, { error: "Not Found" });
      return;
    }

    if (!isAuthorized(req.headers.authorization, this.token)) {
      sendJson(
        res,
        401,
        { error: "Unauthorized" },
        { "WWW-Authenticate": 'Bearer realm="saphren"' },
      );
      return;
    }

    if (isApiRoute) {
      await handleApiV1Request(req, res, url, {
        operations: this.operations,
        getWorkspaceState: this.getWorkspaceState,
        isMcpEnabled: () => this.mcpEnabled,
        readJsonBody,
        sendJson,
        isPayloadTooLargeError: (err) => err instanceof PayloadTooLargeError,
      });
      return;
    }

    if (!this.mcpEnabled) {
      sendJson(res, 403, {
        error: "MCP endpoint is disabled. Enable it in Saphren Settings → MCP.",
      });
      return;
    }

    const method = req.method?.toUpperCase();
    if (method === "POST") {
      await this.handlePost(req, res);
      return;
    }
    if (method === "GET" || method === "DELETE") {
      await this.handleSessionRequest(req, res);
      return;
    }

    sendJsonRpcError(res, 405, -32000, "Method Not Allowed", {
      Allow: "GET, POST, DELETE",
    });
  }

  private async handlePost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const contentType = req.headers["content-type"] ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      sendJsonRpcError(res, 415, -32000, "Unsupported Media Type: expected application/json");
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = await readJsonBody(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJsonRpcError(res, 413, -32000, err.message);
        return;
      }
      sendJsonRpcError(res, 400, -32700, "Parse error: Invalid JSON");
      return;
    }

    const sessionId = extractSessionId(req.headers["mcp-session-id"]);
    if (sessionId !== undefined) {
      const session = this.sessions.get(sessionId);
      if (!session) {
        sendJsonRpcError(res, 404, -32001, "Session not found");
        return;
      }
      await session.transport.handleRequest(req, res, parsedBody);
      return;
    }

    if (!isInitializeRequest(parsedBody)) {
      sendJsonRpcError(res, 400, -32000, "Bad Request: Missing mcp-session-id header");
      return;
    }

    const actor = extractClientActor(parsedBody);
    const mcpServer = this.createProtocolServer(actor);
    let registeredSessionId: string | undefined;

    const cleanupSession = (id: string | undefined): void => {
      const key = id ?? registeredSessionId;
      if (key !== undefined && this.sessions.delete(key)) {
        this.onClientsChanged?.(this.sessions.size);
      }
    };

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        registeredSessionId = id;
        this.sessions.set(id, { server: mcpServer, transport });
        this.onClientsChanged?.(this.sessions.size);
      },
      onsessionclosed: (id) => {
        cleanupSession(id);
        void mcpServer.close();
      },
    });

    mcpServer.server.onclose = () => {
      cleanupSession(transport.sessionId);
    };

    await mcpServer.connect(transport);
    try {
      await transport.handleRequest(req, res, parsedBody);
    } finally {
      // Release resources if initialization failed before a session was registered.
      if (registeredSessionId === undefined) {
        await transport.close();
        await mcpServer.close();
      }
    }
  }

  private async handleSessionRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sessionId = extractSessionId(req.headers["mcp-session-id"]);
    if (sessionId === undefined) {
      sendJsonRpcError(res, 400, -32000, "Bad Request: Missing mcp-session-id header");
      return;
    }

    const session = this.sessions.get(sessionId);
    if (!session) {
      sendJsonRpcError(res, 404, -32001, "Session not found");
      return;
    }

    await session.transport.handleRequest(req, res);
  }
}
