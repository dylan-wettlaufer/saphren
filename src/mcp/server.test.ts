import * as fs from "node:fs";
import {
  createServer as createHttpServer,
  request as httpRequest,
  type Server as HttpServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashContent, WorkspaceState, type PendingChange } from "@core/index";
import {
  DEFAULT_BIND_HOST,
  MCP_PATH,
  McpPortInUseError,
  SaphrenMcpServer,
  type McpServerStatus,
} from "./index";

interface ConnectedClient {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root: string, relPath: string, content: string): void {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
}

function parseToolJson<T>(result: Awaited<ReturnType<Client["callTool"]>>): T {
  expect(result.isError).not.toBe(true);
  const content = result.content as Array<{ type: string; text?: string }>;
  expect(content.length).toBeGreaterThan(0);
  expect(content[0]?.type).toBe("text");
  return JSON.parse(content[0]!.text!) as T;
}

function getToolErrorText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  expect(result.isError).toBe(true);
  const content = result.content as Array<{ type: string; text?: string }>;
  expect(content.length).toBeGreaterThan(0);
  return content[0]?.text ?? "";
}

function sendRawHttpRequest(options: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: DEFAULT_BIND_HOST,
        port: options.port,
        path: options.path,
        method: options.method ?? "POST",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

async function connectClient(
  status: McpServerStatus,
  clientInfo: { name: string; version: string } = { name: "saphren-test-client", version: "0.1.0" },
): Promise<ConnectedClient> {
  if (!status.url) {
    throw new Error("Server status URL is null");
  }
  const transport = new StreamableHTTPClientTransport(new URL(status.url), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${status.token}`,
      },
    },
  });
  const client = new Client(clientInfo);
  await client.connect(transport);
  return { client, transport };
}

describe("SaphrenMcpServer", () => {
  const servers: SaphrenMcpServer[] = [];
  const clients: ConnectedClient[] = [];
  const tempDirs: string[] = [];
  const extraHttpServers: HttpServer[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      const conn = clients.pop()!;
      await conn.client.close().catch(() => {});
    }
    while (servers.length > 0) {
      const server = servers.pop()!;
      await server.stop().catch(() => {});
    }
    while (extraHttpServers.length > 0) {
      const httpServer = extraHttpServers.pop()!;
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
      });
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createWorkspaceDir(files: Record<string, string>): string {
    const dir = makeTempDir("saphren-mcp-ws-");
    tempDirs.push(dir);
    for (const [rel, content] of Object.entries(files)) {
      writeFile(dir, rel, content);
    }
    return dir;
  }

  describe("authentication, HTTP routing, and lifecycle", () => {
    it("rejects requests without a valid Authorization: Bearer token with 401 Unauthorized", async () => {
      const server = new SaphrenMcpServer({
        getWorkspaceState: () => null,
        port: 0,
      });
      servers.push(server);

      const initialStatus = server.getStatus();
      expect(initialStatus.running).toBe(false);
      expect(initialStatus.url).toBeNull();
      expect(initialStatus.port).toBeNull();
      expect(initialStatus.token).toMatch(/^[a-f0-9]{64}$/);

      const status = await server.start();
      expect(status.running).toBe(true);
      expect(status.port).toBeGreaterThan(0);
      expect(status.url).toBe(`http://${DEFAULT_BIND_HOST}:${status.port}${MCP_PATH}`);

      const url = status.url!;
      const initPayload = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "raw", version: "0.1.0" },
        },
      });

      // Missing Authorization header
      const missingRes = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: initPayload,
      });
      expect(missingRes.status).toBe(401);
      expect(missingRes.headers.get("www-authenticate")).toContain("Bearer");

      // Wrong token of different length
      const wrongShortRes = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer wrong-token",
          "Content-Type": "application/json",
        },
        body: initPayload,
      });
      expect(wrongShortRes.status).toBe(401);

      // Wrong token of identical length (exercises timingSafeEqual path)
      const flippedChar = status.token[0] === "a" ? "b" : "a";
      const wrongSameLengthToken = flippedChar + status.token.slice(1);
      const wrongSameLenRes = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${wrongSameLengthToken}`,
          "Content-Type": "application/json",
        },
        body: initPayload,
      });
      expect(wrongSameLenRes.status).toBe(401);

      // Non-Bearer scheme
      const basicRes = await fetch(url, {
        method: "GET",
        headers: { Authorization: `Basic ${status.token}` },
      });
      expect(basicRes.status).toBe(401);

      // Unknown path returns 404
      const notFoundRes = await fetch(`http://${DEFAULT_BIND_HOST}:${status.port}/other`, {
        method: "GET",
        headers: { Authorization: `Bearer ${status.token}` },
      });
      expect(notFoundRes.status).toBe(404);

      // Unsupported HTTP method on /mcp with valid token returns 405
      const methodRes = await fetch(url, {
        method: "PUT",
        headers: { Authorization: `Bearer ${status.token}` },
      });
      expect(methodRes.status).toBe(405);
    });

    it("supports explicit token, idempotent start/stop, restart, and EADDRINUSE behavior", async () => {
      expect(() => new SaphrenMcpServer({ getWorkspaceState: () => null, token: "   " })).toThrow();

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => null,
        port: 0,
        token: "custom-secret-token",
      });
      servers.push(server);

      const s1 = await server.start();
      const s2 = await server.start();
      expect(s2).toEqual(s1);
      expect(s1.token).toBe("custom-secret-token");

      // Explicit port conflict fails with McpPortInUseError without hopping to a random port
      const conflicting = new SaphrenMcpServer({
        getWorkspaceState: () => null,
        port: s1.port!,
        bindRetryAttempts: 1,
        bindRetryDelayMs: 10,
      });
      servers.push(conflicting);
      await expect(conflicting.start()).rejects.toBeInstanceOf(McpPortInUseError);

      await server.stop();
      expect(server.getStatus()).toEqual({
        running: false,
        url: null,
        port: null,
        token: "custom-secret-token",
        connectedClients: 0,
      });

      // Restart cleanly after stop
      const restarted = await server.start();
      expect(restarted.running).toBe(true);
      expect(restarted.port).toBeGreaterThan(0);
    });

    it("enforces explicit Host and Origin allowlists for DNS-rebinding protection", async () => {
      const server = new SaphrenMcpServer({
        getWorkspaceState: () => null,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const port = status.port!;
      const authHeaders = {
        Authorization: `Bearer ${status.token}`,
        "Content-Type": "application/json",
      };

      // Disallowed Host header is rejected with 403 even with valid Bearer token
      const evilHost = await sendRawHttpRequest({
        port,
        path: MCP_PATH,
        headers: { ...authHeaders, Host: `evil.example:${port}` },
        body: "{}",
      });
      expect(evilHost.statusCode).toBe(403);

      // Wrong port in Host header is rejected with 403
      const wrongPortHost = await sendRawHttpRequest({
        port,
        path: MCP_PATH,
        headers: { ...authHeaders, Host: `127.0.0.1:${port === 65535 ? 65534 : port + 1}` },
        body: "{}",
      });
      expect(wrongPortHost.statusCode).toBe(403);

      // Matching evil Host and Origin are STILL rejected (never compared against each other)
      const matchingEvil = await sendRawHttpRequest({
        port,
        path: MCP_PATH,
        headers: {
          ...authHeaders,
          Host: `rebind.attacker.test:${port}`,
          Origin: `http://rebind.attacker.test:${port}`,
        },
        body: "{}",
      });
      expect(matchingEvil.statusCode).toBe(403);

      // Disallowed Origin header with valid Host + valid Bearer token returns 403
      const evilOrigin = await fetch(status.url!, {
        method: "POST",
        headers: {
          ...authHeaders,
          Origin: "https://evil.example",
        },
        body: "{}",
      });
      expect(evilOrigin.status).toBe(403);

      // Different localhost port Origin returns 403
      const otherPortOrigin = await fetch(status.url!, {
        method: "POST",
        headers: {
          ...authHeaders,
          Origin: `http://localhost:${port === 65535 ? 65534 : port + 1}`,
        },
        body: "{}",
      });
      expect(otherPortOrigin.status).toBe(403);

      // Allowed localhost Host + absent Origin proceeds to Bearer auth (401 without token)
      const localhostNoToken = await sendRawHttpRequest({
        port,
        path: MCP_PATH,
        headers: {
          Host: `localhost:${port}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      expect(localhostNoToken.statusCode).toBe(401);

      // Allowed Origin proceeds to Bearer auth (401 without token, 405 on PUT with valid token)
      const allowedOriginNoToken = await fetch(status.url!, {
        method: "PUT",
        headers: { Origin: `http://localhost:${port}` },
      });
      expect(allowedOriginNoToken.status).toBe(401);

      const allowedOriginValidToken = await fetch(status.url!, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${status.token}`,
          Origin: `http://127.0.0.1:${port}`,
        },
      });
      expect(allowedOriginValidToken.status).toBe(405);
    });

    it("retries binding during the EADDRINUSE grace period and succeeds once the port frees", async () => {
      const blocker = createHttpServer((_req, res) => {
        res.writeHead(200);
        res.end("busy");
      });
      extraHttpServers.push(blocker);

      const busyPort = await new Promise<number>((resolve, reject) => {
        blocker.once("error", reject);
        blocker.once("listening", () => {
          resolve((blocker.address() as AddressInfo).port);
        });
        blocker.listen(0, DEFAULT_BIND_HOST);
      });

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => null,
        port: busyPort,
        bindRetryAttempts: 5,
        bindRetryDelayMs: 40,
      });
      servers.push(server);

      // Release the blocking socket partway through the retry grace period.
      setTimeout(() => {
        blocker.close();
        blocker.closeAllConnections();
      }, 60);

      const status = await server.start();
      expect(status.running).toBe(true);
      expect(status.port).toBe(busyPort);
    });

    it("throws McpPortInUseError without hopping ports if EADDRINUSE persists past retries", async () => {
      const blocker = createHttpServer((_req, res) => {
        res.writeHead(200);
        res.end("busy");
      });
      extraHttpServers.push(blocker);

      const busyPort = await new Promise<number>((resolve, reject) => {
        blocker.once("error", reject);
        blocker.once("listening", () => {
          resolve((blocker.address() as AddressInfo).port);
        });
        blocker.listen(0, DEFAULT_BIND_HOST);
      });

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => null,
        port: busyPort,
        bindRetryAttempts: 2,
        bindRetryDelayMs: 20,
      });
      servers.push(server);

      await expect(server.start()).rejects.toSatisfy(
        (err: unknown) => err instanceof McpPortInUseError && err.port === busyPort,
      );
      expect(server.getStatus().running).toBe(false);
    });
  });

  describe("workspace tools over Streamable HTTP", () => {
    it("returns isError: true with no data leaked when no workspace is open", async () => {
      const server = new SaphrenMcpServer({
        getWorkspaceState: () => null,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      const { tools } = await conn.client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "list_files",
        "propose_create_file",
        "propose_create_folder",
        "propose_delete",
        "propose_edit",
        "propose_move",
        "read_file",
        "search_files",
      ]);

      const listRes = await conn.client.callTool({ name: "list_files", arguments: {} });
      expect(getToolErrorText(listRes)).toContain("NoWorkspaceOpen");
      expect(listRes.structuredContent).toBeUndefined();

      const readRes = await conn.client.callTool({
        name: "read_file",
        arguments: { path: "notes.md" },
      });
      expect(getToolErrorText(readRes)).toContain("NoWorkspaceOpen");

      const searchRes = await conn.client.callTool({
        name: "search_files",
        arguments: { query: "hello" },
      });
      expect(getToolErrorText(searchRes)).toContain("NoWorkspaceOpen");

      const proposeRes = await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "notes.md",
          newContent: "# Updated\n",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(proposeRes)).toContain("NoWorkspaceOpen");

      const createFileRes = await conn.client.callTool({
        name: "propose_create_file",
        arguments: {
          path: "new.md",
          content: "# New\n",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(createFileRes)).toContain("NoWorkspaceOpen");

      const createFolderRes = await conn.client.callTool({
        name: "propose_create_folder",
        arguments: {
          path: "new-folder",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(createFolderRes)).toContain("NoWorkspaceOpen");

      const moveRes = await conn.client.callTool({
        name: "propose_move",
        arguments: {
          from: "a.md",
          to: "b.md",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(moveRes)).toContain("NoWorkspaceOpen");

      const deleteRes = await conn.client.callTool({
        name: "propose_delete",
        arguments: {
          path: "a.md",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(deleteRes)).toContain("NoWorkspaceOpen");
    });

    it("rejects path traversal, escaping symlinks, and non-.md paths with isError: true", async () => {
      const parentDir = makeTempDir("saphren-mcp-parent-");
      tempDirs.push(parentDir);

      const outsideSecret = path.join(parentDir, "secret.txt");
      const outsideMd = path.join(parentDir, "outside.md");
      fs.writeFileSync(outsideSecret, "TOP_SECRET_DATA", "utf8");
      fs.writeFileSync(outsideMd, "# OUTSIDE_SECRET_MD\n", "utf8");

      const wsDir = path.join(parentDir, "workspace");
      fs.mkdirSync(wsDir, { recursive: true });
      writeFile(wsDir, "notes.md", "# Notes\n");
      writeFile(wsDir, "plain.txt", "Not markdown");
      fs.symlinkSync(outsideMd, path.join(wsDir, "escape.md"));

      const state = WorkspaceState.open(wsDir);
      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      // Path traversal on read_file
      const traversalRead = await conn.client.callTool({
        name: "read_file",
        arguments: { path: "../secret.txt" },
      });
      const traversalReadText = getToolErrorText(traversalRead);
      expect(traversalReadText).toContain("PathOutsideRoot");
      expect(traversalReadText).not.toContain("TOP_SECRET_DATA");
      expect(traversalReadText).not.toContain(parentDir);

      // Path traversal on list_files subpath
      const traversalList = await conn.client.callTool({
        name: "list_files",
        arguments: { subpath: ".." },
      });
      expect(getToolErrorText(traversalList)).toContain("PathOutsideRoot");

      // Symlink escaping workspace root
      const symlinkRead = await conn.client.callTool({
        name: "read_file",
        arguments: { path: "escape.md" },
      });
      const symlinkText = getToolErrorText(symlinkRead);
      expect(symlinkText).toContain("PathOutsideRoot");
      expect(symlinkText).not.toContain("OUTSIDE_SECRET_MD");

      // Non-.md file on read_file and propose_edit
      const nonMdRead = await conn.client.callTool({
        name: "read_file",
        arguments: { path: "plain.txt" },
      });
      expect(getToolErrorText(nonMdRead)).toContain("UnsupportedFileType");

      const nonMdPropose = await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "plain.txt",
          newContent: "hacked",
          reason: "Attempt non-md edit",
        },
      });
      expect(getToolErrorText(nonMdPropose)).toContain("UnsupportedFileType");

      // Path traversal on propose_edit
      const traversalPropose = await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "../outside.md",
          newContent: "hacked",
          reason: "Attempt traversal edit",
        },
      });
      expect(getToolErrorText(traversalPropose)).toContain("PathOutsideRoot");
      expect(fs.readFileSync(outsideMd, "utf8")).toBe("# OUTSIDE_SECRET_MD\n");
      expect(state.listProposals()).toHaveLength(0);
    });

    it("lists, reads live unsaved buffers, searches across live buffer + disk, and tracks workspace switches", async () => {
      const wsDirA = createWorkspaceDir({
        "notes.md": "# Notes\nSaved line\n",
        "guides/intro.md": "# Intro\nShared keyword here\n",
        "ignored.txt": "ignored",
      });
      const wsDirB = createWorkspaceDir({
        "second.md": "# Workspace B\n",
      });

      const stateA = WorkspaceState.open(wsDirA);
      const stateB = WorkspaceState.open(wsDirB);
      let activeWorkspace: WorkspaceState | null = stateA;

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => activeWorkspace,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      // list_files full workspace & subpath
      const allFiles = parseToolJson<{ files: string[] }>(
        await conn.client.callTool({ name: "list_files", arguments: {} }),
      );
      expect(allFiles.files).toEqual(["guides/intro.md", "notes.md"]);

      const subFiles = parseToolJson<{ files: string[] }>(
        await conn.client.callTool({ name: "list_files", arguments: { subpath: "guides" } }),
      );
      expect(subFiles.files).toEqual(["guides/intro.md"]);

      // read_file clean disk file
      const cleanRead = parseToolJson<{
        path: string;
        content: string;
        contentHash: string;
        isDirty: boolean;
      }>(await conn.client.callTool({ name: "read_file", arguments: { path: "notes.md" } }));
      expect(cleanRead).toEqual({
        path: "notes.md",
        content: "# Notes\nSaved line\n",
        contentHash: hashContent("# Notes\nSaved line\n"),
        isDirty: false,
      });

      // Open and edit notes.md in memory without saving to disk
      stateA.openFile("notes.md");
      const unsavedText = "# Notes\nUnsaved draft with shared keyword\n";
      stateA.updateBuffer("notes.md", unsavedText);

      // read_file serves live unsaved buffer with isDirty: true
      const dirtyRead = parseToolJson<{
        path: string;
        content: string;
        contentHash: string;
        isDirty: boolean;
      }>(await conn.client.callTool({ name: "read_file", arguments: { path: "notes.md" } }));
      expect(dirtyRead).toEqual({
        path: "notes.md",
        content: unsavedText,
        contentHash: hashContent(unsavedText),
        isDirty: true,
      });

      // search_files searches live buffer for open file + disk for others
      const searchRes = parseToolJson<{
        matches: Array<{ path: string; line: number; snippet: string }>;
      }>(await conn.client.callTool({ name: "search_files", arguments: { query: "SHARED KEYWORD" } }));
      expect(searchRes.matches).toEqual([
        { path: "guides/intro.md", line: 2, snippet: "Shared keyword here" },
        { path: "notes.md", line: 2, snippet: "Unsaved draft with shared keyword" },
      ]);

      // Switch workspace dynamically without reconnecting
      activeWorkspace = stateB;
      const switchedFiles = parseToolJson<{ files: string[] }>(
        await conn.client.callTool({ name: "list_files", arguments: {} }),
      );
      expect(switchedFiles.files).toEqual(["second.md"]);

      // Close workspace dynamically
      activeWorkspace = null;
      const closedRes = await conn.client.callTool({ name: "list_files", arguments: {} });
      expect(getToolErrorText(closedRes)).toContain("NoWorkspaceOpen");
    });

    it("queues proposals via propose_edit without writing to disk and rejects stale expectedBaseHash", async () => {
      const originalDisk = "# Plan\nInitial version\n";
      const wsDir = createWorkspaceDir({
        "plan.md": originalDisk,
      });
      const state = WorkspaceState.open(wsDir);
      const createdProposals: PendingChange[] = [];
      const onProposalCreated = vi.fn((proposal: PendingChange) => {
        createdProposals.push(proposal);
      });

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        onProposalCreated,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      // Read file to capture contentHash
      const readRes = parseToolJson<{
        path: string;
        content: string;
        contentHash: string;
        isDirty: boolean;
      }>(await conn.client.callTool({ name: "read_file", arguments: { path: "plan.md" } }));

      // Queue proposal with matching expectedBaseHash
      const proposedText = "# Plan\nExpanded section 2\n";
      const proposeRes = parseToolJson<{
        id: string;
        path: string;
        baseHash: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "propose_edit",
          arguments: {
            path: "plan.md",
            newContent: proposedText,
            reason: "Expand section 2",
            expectedBaseHash: readRes.contentHash,
          },
        }),
      );

      expect(proposeRes.path).toBe("plan.md");
      expect(proposeRes.baseHash).toBe(readRes.contentHash);
      expect(proposeRes.status).toBe("pending_review");
      expect(proposeRes.id.length).toBeGreaterThan(0);

      // Callback fired and proposal queued in core
      expect(onProposalCreated).toHaveBeenCalledTimes(1);
      expect(createdProposals[0]?.id).toBe(proposeRes.id);
      const queued = state.getProposal(proposeRes.id);
      expect(queued).not.toBeNull();
      expect(queued?.proposedContent).toBe(proposedText);
      expect(queued?.reason).toBe("Expand section 2");

      // Disk MUST remain untouched
      expect(fs.readFileSync(path.join(wsDir, "plan.md"), "utf8")).toBe(originalDisk);

      // User edits plan.md in the live buffer -> previous hash is now stale
      state.openFile("plan.md");
      state.updateBuffer("plan.md", "# Plan\nUser edited line\n");

      const staleRes = await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "plan.md",
          newContent: "# Plan\nStale rewrite\n",
          reason: "Rewrite using outdated snapshot",
          expectedBaseHash: readRes.contentHash,
        },
      });
      const staleError = getToolErrorText(staleRes);
      expect(staleError).toContain("StaleBaseHash");
      expect(staleError).toContain("read_file");

      // Original proposal was NOT replaced and callback was NOT fired again
      expect(onProposalCreated).toHaveBeenCalledTimes(1);
      expect(state.getProposal(proposeRes.id)).not.toBeNull();
      expect(fs.readFileSync(path.join(wsDir, "plan.md"), "utf8")).toBe(originalDisk);
    });

    it("supports concurrent sessions and cleans up terminated sessions", async () => {
      const wsDir = createWorkspaceDir({ "doc.md": "# Doc\n" });
      const state = WorkspaceState.open(wsDir);
      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn1 = await connectClient(status);
      const conn2 = await connectClient(status);
      clients.push(conn1, conn2);

      expect(conn1.transport.sessionId).toBeTruthy();
      expect(conn2.transport.sessionId).toBeTruthy();
      expect(conn1.transport.sessionId).not.toBe(conn2.transport.sessionId);

      const [res1, res2] = await Promise.all([
        conn1.client.callTool({ name: "list_files", arguments: {} }),
        conn2.client.callTool({ name: "list_files", arguments: {} }),
      ]);
      expect(parseToolJson<{ files: string[] }>(res1).files).toEqual(["doc.md"]);
      expect(parseToolJson<{ files: string[] }>(res2).files).toEqual(["doc.md"]);

      const terminatedSessionId = conn1.transport.sessionId!;
      await conn1.transport.terminateSession();

      // Reusing terminated session ID returns 404
      const reuseRes = await fetch(status.url!, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${status.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "mcp-session-id": terminatedSessionId,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/list",
          params: {},
        }),
      });
      expect(reuseRes.status).toBe(404);

      // Second concurrent client remains healthy
      const stillWorking = parseToolJson<{ files: string[] }>(
        await conn2.client.callTool({ name: "list_files", arguments: {} }),
      );
      expect(stillWorking.files).toEqual(["doc.md"]);
    });

    it("lists folders (including empty ones) and stages file/folder creations without writing to disk", async () => {
      const wsDir = createWorkspaceDir({
        "notes.md": "# Notes\n",
      });
      fs.mkdirSync(path.join(wsDir, "EmptyFolder"), { recursive: true });
      fs.mkdirSync(path.join(wsDir, "Projects/Q1"), { recursive: true });

      const state = WorkspaceState.open(wsDir);
      const createdProposals: PendingChange[] = [];
      const onProposalCreated = vi.fn((proposal: PendingChange) => {
        createdProposals.push(proposal);
      });

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        onProposalCreated,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      // list_files includes both files and folders (including empty directories).
      const listed = parseToolJson<{ files: string[]; folders: string[] }>(
        await conn.client.callTool({ name: "list_files", arguments: {} }),
      );
      expect(listed).toEqual({
        files: ["notes.md"],
        folders: ["EmptyFolder", "Projects", "Projects/Q1"],
      });

      // propose_create_file with nested missing parents + optional empty content.
      const fileRes = parseToolJson<{
        id: string;
        path: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "propose_create_file",
          arguments: {
            path: "Projects/Q2/roadmap.md",
            content: "# Q2 Roadmap\n",
            reason: "Draft Q2 roadmap",
          },
        }),
      );
      expect(fileRes.kind).toBe("create_file");
      expect(fileRes.path).toBe("Projects/Q2/roadmap.md");
      expect(fileRes.status).toBe("pending_review");

      const emptyFileRes = parseToolJson<{
        id: string;
        path: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "propose_create_file",
          arguments: {
            path: "scratch.md",
            reason: "Create empty scratchpad",
          },
        }),
      );
      expect(state.getProposal(emptyFileRes.id)?.proposedContent).toBe("");

      // propose_create_folder with nested missing parents.
      const folderRes = parseToolJson<{
        id: string;
        path: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "propose_create_folder",
          arguments: {
            path: "Research/2026",
            reason: "Organize 2026 research notes",
          },
        }),
      );
      expect(folderRes.kind).toBe("create_folder");
      expect(folderRes.path).toBe("Research/2026");
      expect(folderRes.status).toBe("pending_review");

      expect(onProposalCreated).toHaveBeenCalledTimes(3);
      expect(createdProposals.map((p) => p.kind)).toEqual([
        "create_file",
        "create_file",
        "create_folder",
      ]);

      // Disk MUST remain completely untouched.
      expect(fs.existsSync(path.join(wsDir, "Projects/Q2"))).toBe(false);
      expect(fs.existsSync(path.join(wsDir, "scratch.md"))).toBe(false);
      expect(fs.existsSync(path.join(wsDir, "Research"))).toBe(false);

      // Rejects existing paths, traversal, dotfiles, and non-.md files without leaking OS paths.
      const existingErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_create_file",
          arguments: { path: "notes.md", content: "dup", reason: "Duplicate" },
        }),
      );
      expect(existingErr).toContain("AlreadyExists");
      expect(existingErr).not.toContain(wsDir);

      const traversalErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_create_folder",
          arguments: { path: "../escape", reason: "Escape" },
        }),
      );
      expect(traversalErr).toContain("PathOutsideRoot");
      expect(traversalErr).not.toContain(wsDir);

      const dotfileErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_create_file",
          arguments: { path: ".secret.md", content: "x", reason: "Hidden" },
        }),
      );
      expect(dotfileErr).toContain("InvalidFileName");

      const nonMdErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_create_file",
          arguments: { path: "script.ts", content: "x", reason: "Non md" },
        }),
      );
      expect(nonMdErr).toContain("UnsupportedFileType");
    });

    it("binds per-session clientInfo actor independently across concurrent clients and defaults when omitted", async () => {
      const wsDir = makeTempDir("saphren-mcp-actor-");
      tempDirs.push(wsDir);
      writeFile(wsDir, "a.md", "# A\n");
      writeFile(wsDir, "b.md", "# B\n");
      const state = WorkspaceState.open(wsDir);

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        port: 0,
      });
      servers.push(server);
      const status = await server.start();

      // Connect two concurrent MCP clients with distinct clientInfo identities.
      const claudeConn = await connectClient(status, { name: "claude-code", version: "1.2.0" });
      clients.push(claudeConn);
      const cursorConn = await connectClient(status, { name: "cursor", version: "2.4.1" });
      clients.push(cursorConn);

      // Client 1 proposes AFTER Client 2 initialized to ensure no singleton overwrite occurs.
      const editA = parseToolJson<{ id: string }>(
        await claudeConn.client.callTool({
          name: "propose_edit",
          arguments: { path: "a.md", newContent: "# A updated\n", reason: "Claude edit" },
        }),
      );
      const editB = parseToolJson<{ id: string }>(
        await cursorConn.client.callTool({
          name: "propose_edit",
          arguments: { path: "b.md", newContent: "# B updated\n", reason: "Cursor edit" },
        }),
      );
      const createFolder = parseToolJson<{ id: string }>(
        await claudeConn.client.callTool({
          name: "propose_create_folder",
          arguments: { path: "notes", reason: "Claude folder" },
        }),
      );

      expect(state.getProposal(editA.id)?.source).toBe("mcp");
      expect(state.getProposal(editA.id)?.actor).toEqual({
        name: "claude-code",
        version: "1.2.0",
      });
      expect(state.getProposal(editB.id)?.source).toBe("mcp");
      expect(state.getProposal(editB.id)?.actor).toEqual({
        name: "cursor",
        version: "2.4.1",
      });
      expect(state.getProposal(createFolder.id)?.actor).toEqual({
        name: "claude-code",
        version: "1.2.0",
      });

      // Raw initialize request with blank clientInfo.name defaults actor to { name: "unknown" }.
      const anonConn = await connectClient(status, { name: "   ", version: "" });
      clients.push(anonConn);
      const anonCreate = parseToolJson<{ id: string }>(
        await anonConn.client.callTool({
          name: "propose_create_file",
          arguments: { path: "anon.md", content: "hi\n", reason: "Anon create" },
        }),
      );
      expect(state.getProposal(anonCreate.id)?.source).toBe("mcp");
      expect(state.getProposal(anonCreate.id)?.actor).toEqual({ name: "unknown" });
    });

    it("stages propose_move and propose_delete for files and folders without mutating disk", async () => {
      const wsDir = createWorkspaceDir({
        "a.md": "# A\n",
        "drafts/one.md": "# One\n",
        "drafts/nested/two.md": "# Two\n",
      });
      fs.mkdirSync(path.join(wsDir, ".git"), { recursive: true });

      const state = WorkspaceState.open(wsDir);
      const createdProposals: PendingChange[] = [];
      const onProposalCreated = vi.fn((proposal: PendingChange) => {
        createdProposals.push(proposal);
      });

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        onProposalCreated,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      // 1. Move file into a missing folder.
      const fileMoveRes = parseToolJson<{
        id: string;
        from: string;
        to: string;
        entryKind: string;
        kind: string;
        missingParents: string[];
        status: string;
      }>(
        await conn.client.callTool({
          name: "propose_move",
          arguments: {
            from: "a.md",
            to: "projects/2026/renamed.md",
            reason: "Move note into projects",
          },
        }),
      );
      expect(fileMoveRes).toMatchObject({
        from: "a.md",
        to: "projects/2026/renamed.md",
        entryKind: "file",
        kind: "move",
        missingParents: ["projects", "projects/2026"],
        status: "pending_review",
      });

      // 2. Move folder into archive.
      const folderMoveRes = parseToolJson<{
        id: string;
        from: string;
        to: string;
        entryKind: string;
        kind: string;
        missingParents: string[];
        status: string;
      }>(
        await conn.client.callTool({
          name: "propose_move",
          arguments: {
            from: "drafts",
            to: "archive/drafts",
            reason: "Archive drafts",
          },
        }),
      );
      expect(folderMoveRes).toMatchObject({
        from: "drafts",
        to: "archive/drafts",
        entryKind: "folder",
        kind: "move",
        missingParents: ["archive"],
        status: "pending_review",
      });

      // 3. Delete non-empty folder returns exact nested counts.
      const folderDelRes = parseToolJson<{
        id: string;
        path: string;
        entryKind: string;
        kind: string;
        fileCount?: number;
        folderCount?: number;
        status: string;
      }>(
        await conn.client.callTool({
          name: "propose_delete",
          arguments: {
            path: "drafts",
            reason: "Remove obsolete drafts",
          },
        }),
      );
      expect(folderDelRes).toMatchObject({
        path: "drafts",
        entryKind: "folder",
        kind: "delete",
        fileCount: 2,
        folderCount: 1,
        status: "pending_review",
      });

      expect(onProposalCreated).toHaveBeenCalledTimes(3);
      // Disk MUST remain untouched.
      expect(fs.existsSync(path.join(wsDir, "a.md"))).toBe(true);
      expect(fs.existsSync(path.join(wsDir, "projects"))).toBe(false);
      expect(fs.existsSync(path.join(wsDir, "archive"))).toBe(false);
      expect(fs.existsSync(path.join(wsDir, "drafts/nested/two.md"))).toBe(true);

      // 4. Rejects non-.md file move, traversal, and .git without leaking canonical OS paths.
      const nonMdMoveErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_move",
          arguments: { from: "a.md", to: "a.txt", reason: "Bad ext" },
        }),
      );
      expect(nonMdMoveErr).toContain("UnsupportedFileType");
      expect(nonMdMoveErr).not.toContain(wsDir);

      const scriptMoveErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_move",
          arguments: { from: "a.md", to: "script.sh", reason: "Bad ext" },
        }),
      );
      expect(scriptMoveErr).toContain("UnsupportedFileType");

      const escapeErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_move",
          arguments: { from: "a.md", to: "../escape.md", reason: "Escape" },
        }),
      );
      expect(escapeErr).toContain("PathOutsideRoot");
      expect(escapeErr).not.toContain(wsDir);

      const hiddenDeleteErr = getToolErrorText(
        await conn.client.callTool({
          name: "propose_delete",
          arguments: { path: ".git", reason: "Dangerous" },
        }),
      );
      expect(hiddenDeleteErr).toContain("InvalidFileName");
      expect(hiddenDeleteErr).not.toContain(wsDir);
    });
  });
});
