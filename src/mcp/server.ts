import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { CORE_VERSION, type PendingChange } from "@core/index";
import { registerSaphrenTools, type WorkspaceStateGetter } from "./tools";

/** Default local loopback host for the Saphren MCP server. */
export const DEFAULT_BIND_HOST = "127.0.0.1";

/** Default local TCP port for the Saphren MCP server. */
export const DEFAULT_BIND_PORT = 4721;

/** Default local bind address for the Saphren MCP server. */
export const DEFAULT_BIND_ADDR = `${DEFAULT_BIND_HOST}:${DEFAULT_BIND_PORT}`;

/** HTTP path where the Streamable HTTP MCP endpoint is mounted. */
export const MCP_PATH = "/mcp";

const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;
const BEARER_PREFIX = "bearer ";

/** Configuration options for `SaphrenMcpServer`. */
export interface SaphrenMcpServerOptions {
  /** Dynamic workspace getter evaluated on each tool call. */
  getWorkspaceState: WorkspaceStateGetter;
  /** Optional callback notified whenever an agent queues a new edit proposal. */
  onProposalCreated?: (proposal: PendingChange) => void;
  /** Optional callback notified whenever the number of active MCP client sessions changes. */
  onClientsChanged?: (connectedClients: number) => void;
  /**
   * TCP port to bind on `127.0.0.1`.
   *
   * Defaults to `4721` with automatic fallback to an ephemeral port (`0`) on `EADDRINUSE`.
   * Passing an explicit port (including `0` for tests) disables fallback and binds strictly
   * to that port.
   */
  port?: number;
  /** Optional explicit Bearer token; when omitted, a random 256-bit hex token is generated. */
  token?: string;
}

/** Snapshot of the MCP HTTP server runtime status for main/UI reporting. */
export interface McpServerStatus {
  readonly running: boolean;
  readonly url: string | null;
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

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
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

/**
 * Local Streamable HTTP MCP server for Saphren.
 *
 * Binds strictly to `127.0.0.1`, authenticates every request with a constant-time
 * Bearer token check, manages concurrent MCP sessions in memory, and evaluates
 * workspace state dynamically per tool call.
 */
export class SaphrenMcpServer {
  private readonly getWorkspaceState: WorkspaceStateGetter;
  private readonly onProposalCreated?: (proposal: PendingChange) => void;
  private readonly onClientsChanged?: (connectedClients: number) => void;
  private readonly configuredPort?: number;
  private readonly token: string;

  private httpServer: Server | null = null;
  private boundPort: number | null = null;
  private startPromise: Promise<McpServerStatus> | null = null;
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

    this.getWorkspaceState = options.getWorkspaceState;
    this.onProposalCreated = options.onProposalCreated;
    this.onClientsChanged = options.onClientsChanged;
    this.configuredPort = options.port;
    this.token = options.token ?? randomBytes(32).toString("hex");
  }

  /** Returns the current running status, bound URL/port, Bearer token, and active client count. */
  getStatus(): McpServerStatus {
    const running = this.httpServer !== null && this.boundPort !== null;
    return {
      running,
      url: running ? `http://${DEFAULT_BIND_HOST}:${this.boundPort}${MCP_PATH}` : null,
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

    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  /** Closes all active MCP sessions and stops listening on the local TCP port. */
  async stop(): Promise<void> {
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

    const activeSessions = Array.from(this.sessions.values());
    this.sessions.clear();
    await Promise.allSettled(
      activeSessions.map(async (session) => {
        await session.transport.close();
        await session.server.close();
      }),
    );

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

  private createHttpServer(): Server {
    return createServer((req, res) => {
      void this.handleHttpRequest(req, res).catch(() => {
        sendJsonRpcError(res, 500, -32603, "Internal server error");
      });
    });
  }

  private async startInternal(): Promise<McpServerStatus> {
    const targetPort = this.configuredPort ?? DEFAULT_BIND_PORT;
    let server = this.createHttpServer();

    try {
      const boundPort = await listenOnce(server, targetPort);
      this.httpServer = server;
      this.boundPort = boundPort;
      return this.getStatus();
    } catch (err) {
      server.close();
      if (this.configuredPort === undefined && getErrnoCode(err) === "EADDRINUSE") {
        server = this.createHttpServer();
        try {
          const boundPort = await listenOnce(server, 0);
          this.httpServer = server;
          this.boundPort = boundPort;
          return this.getStatus();
        } catch (fallbackErr) {
          server.close();
          throw fallbackErr;
        }
      }
      throw err;
    }
  }

  private createProtocolServer(): McpServer {
    const mcpServer = new McpServer({
      name: "saphren",
      version: CORE_VERSION,
    });
    registerSaphrenTools(mcpServer, {
      getWorkspaceState: this.getWorkspaceState,
      onProposalCreated: this.onProposalCreated,
    });
    return mcpServer;
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = new URL(req.url ?? "/", `http://${DEFAULT_BIND_HOST}`).pathname;
    if (pathname !== MCP_PATH) {
      sendJson(res, 404, { error: "Not Found" });
      return;
    }

    if (!isAuthorized(req.headers.authorization, this.token)) {
      sendJson(
        res,
        401,
        { error: "Unauthorized" },
        { "WWW-Authenticate": 'Bearer realm="saphren-mcp"' },
      );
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

    const mcpServer = this.createProtocolServer();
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
