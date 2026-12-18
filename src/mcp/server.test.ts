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
import {
  EMPTY_EXCALIDRAW_TEMPLATE,
  hashContent,
  WorkspaceState,
  type ProposalHistoryRecord,
} from "@core/index";
import type { AgentEditAppliedEvent, BoardConversionInput } from "@shared/workspace-types";
import {
  BoardConversionError,
  DEFAULT_BIND_HOST,
  MCP_PATH,
  McpPortInUseError,
  SaphrenMcpServer,
  type BoardConverter,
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
        mcpEnabled: true,
        url: null,
        apiUrl: null,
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
        "create_board",
        "create_file",
        "create_folder",
        "delete_file",
        "edit_file",
        "list_files",
        "move_file",
        "read_file",
        "search_files",
        "update_board",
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

      const editRes = await conn.client.callTool({
        name: "edit_file",
        arguments: {
          path: "notes.md",
          newContent: "# Updated\n",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(editRes)).toContain("NoWorkspaceOpen");

      const createFileRes = await conn.client.callTool({
        name: "create_file",
        arguments: {
          path: "new.md",
          content: "# New\n",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(createFileRes)).toContain("NoWorkspaceOpen");

      const createFolderRes = await conn.client.callTool({
        name: "create_folder",
        arguments: {
          path: "new-folder",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(createFolderRes)).toContain("NoWorkspaceOpen");

      const moveRes = await conn.client.callTool({
        name: "move_file",
        arguments: {
          from: "a.md",
          to: "b.md",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(moveRes)).toContain("NoWorkspaceOpen");

      const deleteRes = await conn.client.callTool({
        name: "delete_file",
        arguments: {
          path: "a.md",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(deleteRes)).toContain("NoWorkspaceOpen");

      const createBoardRes = await conn.client.callTool({
        name: "create_board",
        arguments: {
          path: "arch.excalidraw",
          mermaid: "flowchart LR\n  A --> B",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(createBoardRes)).toContain("NoWorkspaceOpen");

      const updateBoardRes = await conn.client.callTool({
        name: "update_board",
        arguments: {
          path: "arch.excalidraw",
          mermaid: "flowchart LR\n  A --> B",
          reason: "Test without workspace",
        },
      });
      expect(getToolErrorText(updateBoardRes)).toContain("NoWorkspaceOpen");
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

      // Non-.md file on read_file and edit_file
      const nonMdRead = await conn.client.callTool({
        name: "read_file",
        arguments: { path: "plain.txt" },
      });
      expect(getToolErrorText(nonMdRead)).toContain("UnsupportedFileType");

      const nonMdEdit = await conn.client.callTool({
        name: "edit_file",
        arguments: {
          path: "plain.txt",
          newContent: "hacked",
          reason: "Attempt non-md edit",
        },
      });
      expect(getToolErrorText(nonMdEdit)).toContain("UnsupportedFileType");

      // Path traversal on edit_file
      const traversalEdit = await conn.client.callTool({
        name: "edit_file",
        arguments: {
          path: "../outside.md",
          newContent: "hacked",
          reason: "Attempt traversal edit",
        },
      });
      expect(getToolErrorText(traversalEdit)).toContain("PathOutsideRoot");
      expect(fs.readFileSync(outsideMd, "utf8")).toBe("# OUTSIDE_SECRET_MD\n");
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

    it("applies edit_file directly to disk, syncs live buffer, emits onEditApplied, and rejects stale expectedBaseHash", async () => {
      const originalDisk = "# Plan\nInitial version\n";
      const wsDir = createWorkspaceDir({
        "plan.md": originalDisk,
      });
      const state = WorkspaceState.open(wsDir);
      const appliedEvents: Array<{ event: AgentEditAppliedEvent; record: ProposalHistoryRecord }> =
        [];
      const onEditApplied = vi.fn((event: AgentEditAppliedEvent, record: ProposalHistoryRecord) => {
        appliedEvents.push({ event, record });
      });

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        onEditApplied,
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

      // Apply edit directly with matching expectedBaseHash
      const updatedText = "# Plan\nExpanded section 2\n";
      const editRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        baseHash: string;
        resultHash: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "edit_file",
          arguments: {
            path: "plan.md",
            newContent: updatedText,
            reason: "Expand section 2",
            expectedBaseHash: readRes.contentHash,
          },
        }),
      );

      expect(editRes.path).toBe("plan.md");
      expect(editRes.baseHash).toBe(readRes.contentHash);
      expect(editRes.resultHash).toBe(hashContent(updatedText));
      expect(editRes.status).toBe("applied");
      expect(editRes.historyEntryId.length).toBeGreaterThan(0);

      // Disk is immediately updated and callback fired with matching history record
      expect(fs.readFileSync(path.join(wsDir, "plan.md"), "utf8")).toBe(updatedText);
      expect(onEditApplied).toHaveBeenCalledTimes(1);
      expect(appliedEvents[0]?.event).toMatchObject({
        entryId: editRes.historyEntryId,
        path: "plan.md",
        operation: "edit",
        canRevert: true,
      });
      expect(appliedEvents[0]?.record).toMatchObject({
        id: editRes.historyEntryId,
        beforeContent: originalDisk,
        afterContent: updatedText,
        reason: "Expand section 2",
      });

      // User edits plan.md in the live buffer -> previous resultHash is now stale
      state.openFile("plan.md");
      state.updateBuffer("plan.md", "# Plan\nUser edited line\n");

      const staleRes = await conn.client.callTool({
        name: "edit_file",
        arguments: {
          path: "plan.md",
          newContent: "# Plan\nStale rewrite\n",
          reason: "Rewrite using outdated snapshot",
          expectedBaseHash: editRes.resultHash,
        },
      });
      const staleError = getToolErrorText(staleRes);
      expect(staleError).toContain("StaleBaseHash");
      expect(staleError).toContain("read_file");

      // Callback was NOT fired again and disk + live buffer remained untouched
      expect(onEditApplied).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(path.join(wsDir, "plan.md"), "utf8")).toBe(updatedText);
      expect(state.activeFile?.content).toBe("# Plan\nUser edited line\n");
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

    it("lists folders (including empty ones) and creates files/folders directly on disk", async () => {
      const wsDir = createWorkspaceDir({
        "notes.md": "# Notes\n",
      });
      fs.mkdirSync(path.join(wsDir, "EmptyFolder"), { recursive: true });
      fs.mkdirSync(path.join(wsDir, "Projects/Q1"), { recursive: true });

      const state = WorkspaceState.open(wsDir);
      const appliedEvents: AgentEditAppliedEvent[] = [];
      const onEditApplied = vi.fn((event: AgentEditAppliedEvent) => {
        appliedEvents.push(event);
      });

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        onEditApplied,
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

      // create_file with nested missing parents + optional empty content.
      const fileRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        resultHash: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "create_file",
          arguments: {
            path: "Projects/Q2/roadmap.md",
            content: "# Q2 Roadmap\n",
            reason: "Draft Q2 roadmap",
          },
        }),
      );
      expect(fileRes).toMatchObject({
        kind: "create_file",
        path: "Projects/Q2/roadmap.md",
        resultHash: hashContent("# Q2 Roadmap\n"),
        status: "applied",
      });
      expect(fs.readFileSync(path.join(wsDir, "Projects/Q2/roadmap.md"), "utf8")).toBe(
        "# Q2 Roadmap\n",
      );

      const emptyFileRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        resultHash: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "create_file",
          arguments: {
            path: "scratch.md",
            reason: "Create empty scratchpad",
          },
        }),
      );
      expect(emptyFileRes.resultHash).toBe(hashContent(""));
      expect(fs.readFileSync(path.join(wsDir, "scratch.md"), "utf8")).toBe("");

      // create_folder with nested missing parents.
      const folderRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "create_folder",
          arguments: {
            path: "Research/2026",
            reason: "Organize 2026 research notes",
          },
        }),
      );
      expect(folderRes).toMatchObject({
        kind: "create_folder",
        path: "Research/2026",
        status: "applied",
      });
      expect(fs.statSync(path.join(wsDir, "Research/2026")).isDirectory()).toBe(true);

      expect(onEditApplied).toHaveBeenCalledTimes(3);
      expect(appliedEvents.map((e) => e.operation)).toEqual([
        "create_file",
        "create_file",
        "create_folder",
      ]);

      // Rejects existing paths, traversal, dotfiles, and non-.md files without leaking OS paths.
      const existingErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_file",
          arguments: { path: "notes.md", content: "dup", reason: "Duplicate" },
        }),
      );
      expect(existingErr).toContain("AlreadyExists");
      expect(existingErr).not.toContain(wsDir);

      const traversalErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_folder",
          arguments: { path: "../escape", reason: "Escape" },
        }),
      );
      expect(traversalErr).toContain("PathOutsideRoot");
      expect(traversalErr).not.toContain(wsDir);

      const dotfileErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_file",
          arguments: { path: ".secret.md", content: "x", reason: "Hidden" },
        }),
      );
      expect(dotfileErr).toContain("InvalidFileName");

      const nonMdErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_file",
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
      const recordsById = new Map<string, ProposalHistoryRecord>();

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        onEditApplied: (_event, record) => {
          recordsById.set(record.id, record);
        },
        port: 0,
      });
      servers.push(server);
      const status = await server.start();

      // Connect two concurrent MCP clients with distinct clientInfo identities.
      const claudeConn = await connectClient(status, { name: "claude-code", version: "1.2.0" });
      clients.push(claudeConn);
      const cursorConn = await connectClient(status, { name: "cursor", version: "2.4.1" });
      clients.push(cursorConn);

      // Client 1 writes AFTER Client 2 initialized to ensure no singleton overwrite occurs.
      const editA = parseToolJson<{ historyEntryId: string }>(
        await claudeConn.client.callTool({
          name: "edit_file",
          arguments: { path: "a.md", newContent: "# A updated\n", reason: "Claude edit" },
        }),
      );
      const editB = parseToolJson<{ historyEntryId: string }>(
        await cursorConn.client.callTool({
          name: "edit_file",
          arguments: { path: "b.md", newContent: "# B updated\n", reason: "Cursor edit" },
        }),
      );
      const createFolder = parseToolJson<{ historyEntryId: string }>(
        await claudeConn.client.callTool({
          name: "create_folder",
          arguments: { path: "notes", reason: "Claude folder" },
        }),
      );

      expect(recordsById.get(editA.historyEntryId)?.source).toBe("mcp");
      expect(recordsById.get(editA.historyEntryId)?.actor).toEqual({
        name: "claude-code",
        version: "1.2.0",
      });
      expect(recordsById.get(editB.historyEntryId)?.source).toBe("mcp");
      expect(recordsById.get(editB.historyEntryId)?.actor).toEqual({
        name: "cursor",
        version: "2.4.1",
      });
      expect(recordsById.get(createFolder.historyEntryId)?.actor).toEqual({
        name: "claude-code",
        version: "1.2.0",
      });

      // Raw initialize request with blank clientInfo.name defaults actor to { name: "unknown" }.
      const anonConn = await connectClient(status, { name: "   ", version: "" });
      clients.push(anonConn);
      const anonCreate = parseToolJson<{ historyEntryId: string }>(
        await anonConn.client.callTool({
          name: "create_file",
          arguments: { path: "anon.md", content: "hi\n", reason: "Anon create" },
        }),
      );
      expect(recordsById.get(anonCreate.historyEntryId)?.source).toBe("mcp");
      expect(recordsById.get(anonCreate.historyEntryId)?.actor).toEqual({ name: "unknown" });
    });

    it("applies move_file and delete_file directly (routing deletes through OS Trash) and enforces safety rules", async () => {
      const wsDir = createWorkspaceDir({
        "a.md": "# A\n",
        "drafts/one.md": "# One\n",
        "drafts/nested/two.md": "# Two\n",
        "trash-me.md": "# Trash me\n",
      });
      fs.mkdirSync(path.join(wsDir, ".git"), { recursive: true });

      const state = WorkspaceState.open(wsDir);
      const trashedTargets: string[] = [];
      const appliedEvents: AgentEditAppliedEvent[] = [];

      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        trashItem: async (targetPath) => {
          trashedTargets.push(targetPath);
          fs.rmSync(targetPath, { recursive: true, force: true });
        },
        onEditApplied: (event) => {
          appliedEvents.push(event);
        },
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      // 1. Move file into a missing folder.
      const fileMoveRes = parseToolJson<{
        historyEntryId: string;
        from: string;
        to: string;
        entryKind: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "move_file",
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
        status: "applied",
      });
      expect(fs.existsSync(path.join(wsDir, "a.md"))).toBe(false);
      expect(fs.readFileSync(path.join(wsDir, "projects/2026/renamed.md"), "utf8")).toBe("# A\n");

      // 2. Move folder into archive.
      const folderMoveRes = parseToolJson<{
        historyEntryId: string;
        from: string;
        to: string;
        entryKind: string;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "move_file",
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
        status: "applied",
      });
      expect(fs.existsSync(path.join(wsDir, "archive/drafts/nested/two.md"))).toBe(true);

      // 3. Delete file with stale expectedBaseHash fails without invoking trashItem.
      const staleDeleteErr = getToolErrorText(
        await conn.client.callTool({
          name: "delete_file",
          arguments: {
            path: "trash-me.md",
            reason: "Remove stale",
            expectedBaseHash: hashContent("outdated"),
          },
        }),
      );
      expect(staleDeleteErr).toContain("StaleBaseHash");
      expect(trashedTargets).toHaveLength(0);
      expect(fs.existsSync(path.join(wsDir, "trash-me.md"))).toBe(true);

      // 4. Delete non-empty folder routes through trashItem and returns exact nested counts.
      const folderDelRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        entryKind: string;
        kind: string;
        fileCount?: number;
        folderCount?: number;
        status: string;
      }>(
        await conn.client.callTool({
          name: "delete_file",
          arguments: {
            path: "archive/drafts",
            reason: "Remove obsolete drafts",
          },
        }),
      );
      expect(folderDelRes).toMatchObject({
        path: "archive/drafts",
        entryKind: "folder",
        kind: "delete",
        fileCount: 2,
        folderCount: 1,
        status: "applied",
      });
      expect(trashedTargets).toHaveLength(1);
      expect(fs.existsSync(path.join(wsDir, "archive/drafts"))).toBe(false);
      expect(appliedEvents.map((e) => e.operation)).toEqual(["move", "move", "delete"]);

      // 5. Rejects non-.md file move, traversal, and .git without leaking canonical OS paths.
      const nonMdMoveErr = getToolErrorText(
        await conn.client.callTool({
          name: "move_file",
          arguments: { from: "trash-me.md", to: "a.txt", reason: "Bad ext" },
        }),
      );
      expect(nonMdMoveErr).toContain("UnsupportedFileType");
      expect(nonMdMoveErr).not.toContain(wsDir);

      const scriptMoveErr = getToolErrorText(
        await conn.client.callTool({
          name: "move_file",
          arguments: { from: "trash-me.md", to: "script.sh", reason: "Bad ext" },
        }),
      );
      expect(scriptMoveErr).toContain("UnsupportedFileType");

      const escapeErr = getToolErrorText(
        await conn.client.callTool({
          name: "move_file",
          arguments: { from: "trash-me.md", to: "../escape.md", reason: "Escape" },
        }),
      );
      expect(escapeErr).toContain("PathOutsideRoot");
      expect(escapeErr).not.toContain(wsDir);

      const hiddenDeleteErr = getToolErrorText(
        await conn.client.callTool({
          name: "delete_file",
          arguments: { path: ".git", reason: "Dangerous" },
        }),
      );
      expect(hiddenDeleteErr).toContain("InvalidFileName");
      expect(hiddenDeleteErr).not.toContain(wsDir);
    });

    it("supports create_board and update_board with Mermaid, Excalidraw elements, replace/append, sandbox guards, and concurrency checks", async () => {
      const parentDir = makeTempDir("saphren-mcp-board-parent-");
      tempDirs.push(parentDir);
      const outsideBoard = path.join(parentDir, "outside.excalidraw");
      fs.writeFileSync(outsideBoard, EMPTY_EXCALIDRAW_TEMPLATE, "utf8");

      const wsDir = path.join(parentDir, "workspace");
      fs.mkdirSync(wsDir, { recursive: true });
      writeFile(wsDir, "notes.md", "# Architecture Notes\n");
      fs.symlinkSync(outsideBoard, path.join(wsDir, "escape.excalidraw"));

      const wsDirB = createWorkspaceDir({ "other.md": "# Other\n" });

      const stateA = WorkspaceState.open(wsDir);
      const stateB = WorkspaceState.open(wsDirB);
      let activeWorkspace: WorkspaceState | null = stateA;

      const converterInputs: BoardConversionInput[] = [];
      let nextConversionHook:
        | ((input: BoardConversionInput) => Promise<void> | void)
        | null = null;
      const boardConverter: BoardConverter = {
        async convertToBoardJson(input) {
          converterInputs.push(input);
          if (nextConversionHook) {
            const hook = nextConversionHook;
            nextConversionHook = null;
            await hook(input);
          }
          if (input.mermaid?.includes("INVALID")) {
            throw new BoardConversionError("InvalidMermaid", "Syntax error on line 1");
          }
          const elements = input.mermaid
            ? [{ id: "m1", type: "rectangle", text: input.mermaid }]
            : (input.elements ?? []);
          const existingElements =
            input.mode === "append" && input.existingContent
              ? ((JSON.parse(input.existingContent) as { elements?: unknown[] }).elements ?? [])
              : [];
          const merged = [...existingElements, ...elements];
          const content =
            JSON.stringify(
              {
                type: "excalidraw",
                version: 2,
                source: "saphren",
                elements: merged,
                appState: { gridSize: null, ...(input.appState ?? {}) },
                files: input.files ?? {},
              },
              null,
              2,
            ) + "\n";
          return {
            content,
            elementCount: merged.length,
            fileCount: Object.keys(input.files ?? {}).length,
          };
        },
      };

      const appliedEvents: AgentEditAppliedEvent[] = [];
      const server = new SaphrenMcpServer({
        getWorkspaceState: () => activeWorkspace,
        boardConverter,
        onEditApplied: (event) => {
          appliedEvents.push(event);
        },
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status, { name: "claude-code", version: "2.0.0" });
      clients.push(conn);

      // 1. Pre-flight sandbox, extension, and input validation fail BEFORE invoking converter.
      const traversalErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "../outside-new.excalidraw",
            mermaid: "flowchart LR\n  A --> B",
            reason: "Traversal attempt",
          },
        }),
      );
      expect(traversalErr).toContain("PathOutsideRoot");
      expect(traversalErr).not.toContain(parentDir);

      const nonBoardCreateErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "wrong.md",
            mermaid: "flowchart LR\n  A --> B",
            reason: "Wrong extension",
          },
        }),
      );
      expect(nonBoardCreateErr).toContain("UnsupportedFileType");

      const symlinkUpdateErr = getToolErrorText(
        await conn.client.callTool({
          name: "update_board",
          arguments: {
            path: "escape.excalidraw",
            mermaid: "flowchart LR\n  A --> B",
            reason: "Symlink escape",
          },
        }),
      );
      expect(symlinkUpdateErr).toContain("PathOutsideRoot");

      const mdUpdateErr = getToolErrorText(
        await conn.client.callTool({
          name: "update_board",
          arguments: {
            path: "notes.md",
            mermaid: "flowchart LR\n  A --> B",
            reason: "Attempt to overwrite markdown note",
          },
        }),
      );
      expect(mdUpdateErr).toContain("UnsupportedFileType");

      const bothInputsErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "both.excalidraw",
            mermaid: "flowchart LR\n  A --> B",
            elements: [{ type: "rectangle", x: 0, y: 0 }],
            reason: "Mutually exclusive",
          },
        }),
      );
      expect(bothInputsErr).toContain("InvalidInput");

      const emptyUpdateErr = getToolErrorText(
        await conn.client.callTool({
          name: "update_board",
          arguments: {
            path: "notes.md",
            reason: "Missing content",
          },
        }),
      );
      expect(emptyUpdateErr).toContain("InvalidInput");
      expect(converterInputs).toHaveLength(0);

      // 2. Empty create_board creates a valid empty board without calling the converter.
      const emptyBoardRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        resultHash: string;
        elementCount: number;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "boards/blank.excalidraw",
            reason: "Create blank board",
          },
        }),
      );
      expect(emptyBoardRes).toMatchObject({
        path: "boards/blank.excalidraw",
        resultHash: hashContent(EMPTY_EXCALIDRAW_TEMPLATE),
        elementCount: 0,
        kind: "create_board",
        status: "applied",
      });
      expect(converterInputs).toHaveLength(0);
      expect(fs.readFileSync(path.join(wsDir, "boards/blank.excalidraw"), "utf8")).toBe(
        EMPTY_EXCALIDRAW_TEMPLATE,
      );

      // 3. create_board with Mermaid creates nested folders, converts, and writes to disk.
      const mermaidRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        resultHash: string;
        elementCount: number;
        kind: string;
        status: string;
      }>(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "diagrams/system.excalidraw",
            mermaid: "flowchart LR\n  A[Notes] --> B[Board]",
            mermaidConfig: { elbow: true, fontSize: 18 },
            reason: "Generate system architecture diagram",
          },
        }),
      );
      expect(mermaidRes).toMatchObject({
        path: "diagrams/system.excalidraw",
        elementCount: 1,
        kind: "create_board",
        status: "applied",
      });
      expect(converterInputs[0]).toMatchObject({
        mermaid: "flowchart LR\n  A[Notes] --> B[Board]",
        mermaidConfig: { elbow: true, fontSize: 18 },
      });

      // Duplicate create_board fails fast before conversion.
      const beforeDupCount = converterInputs.length;
      const dupErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "diagrams/system.excalidraw",
            mermaid: "flowchart LR\n  X --> Y",
            reason: "Duplicate",
          },
        }),
      );
      expect(dupErr).toContain("AlreadyExists");
      expect(converterInputs).toHaveLength(beforeDupCount);

      // 4. Invalid Mermaid returns structured InvalidMermaid error without writing to disk.
      const invalidMermaidErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "diagrams/broken.excalidraw",
            mermaid: "INVALID SYNTAX",
            reason: "Broken syntax",
          },
        }),
      );
      expect(invalidMermaidErr).toContain("InvalidMermaid");
      expect(fs.existsSync(path.join(wsDir, "diagrams/broken.excalidraw"))).toBe(false);

      // 5. Open board in active buffer, read_file returns live hash, update_board appends & live-syncs.
      const opened = stateA.openFile("diagrams/system.excalidraw");
      const readBoardRes = parseToolJson<{ path: string; contentHash: string }>(
        await conn.client.callTool({
          name: "read_file",
          arguments: { path: "diagrams/system.excalidraw" },
        }),
      );
      expect(readBoardRes.contentHash).toBe(opened.contentHash);

      const appendRes = parseToolJson<{
        historyEntryId: string;
        path: string;
        baseHash: string;
        resultHash: string;
        elementCount: number;
        status: string;
      }>(
        await conn.client.callTool({
          name: "update_board",
          arguments: {
            path: "diagrams/system.excalidraw",
            elements: [{ id: "e2", type: "ellipse", x: 100, y: 200 }],
            mode: "append",
            expectedBaseHash: readBoardRes.contentHash,
            reason: "Append extra node",
          },
        }),
      );
      expect(appendRes).toMatchObject({
        path: "diagrams/system.excalidraw",
        baseHash: readBoardRes.contentHash,
        elementCount: 2,
        status: "applied",
      });
      expect(stateA.activeFile?.contentHash).toBe(appendRes.resultHash);
      expect(stateA.activeFile?.isDirty).toBe(false);
      expect(appliedEvents[appliedEvents.length - 1]?.openFile?.contentHash).toBe(
        appendRes.resultHash,
      );

      // 6. Stale expectedBaseHash rejects before invoking converter.
      const beforeStaleCount = converterInputs.length;
      const staleUpdateErr = getToolErrorText(
        await conn.client.callTool({
          name: "update_board",
          arguments: {
            path: "diagrams/system.excalidraw",
            elements: [],
            expectedBaseHash: readBoardRes.contentHash,
            reason: "Stale update",
          },
        }),
      );
      expect(staleUpdateErr).toContain("StaleBaseHash");
      expect(converterInputs).toHaveLength(beforeStaleCount);

      // 7. Concurrent canvas edit during async append conversion is caught by automatic baseHash guard.
      nextConversionHook = () => {
        stateA.updateBuffer(
          "diagrams/system.excalidraw",
          JSON.stringify({ type: "excalidraw", version: 2, elements: [{ id: "user-edit" }] }) +
            "\n",
        );
      };
      const concurrentAppendErr = getToolErrorText(
        await conn.client.callTool({
          name: "update_board",
          arguments: {
            path: "diagrams/system.excalidraw",
            elements: [{ id: "e3", type: "rectangle" }],
            mode: "append",
            reason: "Append racing with user canvas drag",
          },
        }),
      );
      expect(concurrentAppendErr).toContain("StaleBaseHash");

      // 8. Workspace switch during async conversion aborts without mutating the new workspace.
      nextConversionHook = () => {
        activeWorkspace = stateB;
      };
      const switchedErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "diagrams/raced.excalidraw",
            mermaid: "flowchart LR\n  A --> B",
            reason: "Switch mid-flight",
          },
        }),
      );
      expect(switchedErr).toContain("WorkspaceChanged");
      expect(fs.existsSync(path.join(wsDir, "diagrams/raced.excalidraw"))).toBe(false);
      expect(fs.existsSync(path.join(wsDirB, "diagrams/raced.excalidraw"))).toBe(false);
    });

    it("returns ConversionUnavailable when create_board/update_board need conversion without a configured boardConverter", async () => {
      const wsDir = createWorkspaceDir({
        "existing.excalidraw": EMPTY_EXCALIDRAW_TEMPLATE,
      });
      const state = WorkspaceState.open(wsDir);
      const server = new SaphrenMcpServer({
        getWorkspaceState: () => state,
        port: 0,
      });
      servers.push(server);

      const status = await server.start();
      const conn = await connectClient(status);
      clients.push(conn);

      const createErr = getToolErrorText(
        await conn.client.callTool({
          name: "create_board",
          arguments: {
            path: "arch.excalidraw",
            mermaid: "flowchart LR\n  A --> B",
            reason: "No converter configured",
          },
        }),
      );
      expect(createErr).toContain("ConversionUnavailable");

      const updateErr = getToolErrorText(
        await conn.client.callTool({
          name: "update_board",
          arguments: {
            path: "existing.excalidraw",
            elements: [{ type: "rectangle", x: 0, y: 0 }],
            reason: "No converter configured",
          },
        }),
      );
      expect(updateErr).toContain("ConversionUnavailable");
    });
  });
});
