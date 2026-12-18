import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceState, type ProposalHistoryRecord } from "@core/index";
import type { AgentEditAppliedEvent, BoardConversionInput } from "@shared/workspace-types";
import type { BoardConverter } from "./board-converter";
import { SaphrenMcpServer } from "./server";

describe("Local JSON HTTP API (/api/v1/*)", () => {
  const tempDirs: string[] = [];
  const servers: SaphrenMcpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix = "saphren-http-api-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function createWorkspace(files: Record<string, string>): WorkspaceState {
    const root = makeTempDir("saphren-http-ws-");
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = path.join(root, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf8");
    }
    return WorkspaceState.open(root);
  }

  function authHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  it("enforces Bearer auth and disables /mcp while /api/v1/* remains active", async () => {
    const state = createWorkspace({ "note.md": "# Hello\n" });
    const server = new SaphrenMcpServer({
      getWorkspaceState: () => state,
      port: 0,
      mcpEnabled: false,
    });
    servers.push(server);
    const status = await server.start();

    expect(status.running).toBe(true);
    expect(status.mcpEnabled).toBe(false);
    expect(status.apiUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);

    const noAuth = await fetch(`${status.apiUrl}/status`);
    expect(noAuth.status).toBe(401);

    const mcpDisabled = await fetch(status.url!, {
      method: "POST",
      headers: authHeaders(status.token, { "Content-Type": "application/json" }),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(mcpDisabled.status).toBe(403);

    const apiStatus = await fetch(`${status.apiUrl}/status`, {
      headers: authHeaders(status.token),
    });
    expect(apiStatus.status).toBe(200);
    expect(await apiStatus.json()).toMatchObject({
      ok: true,
      workspaceOpen: true,
      mcpEnabled: false,
    });

    await server.setMcpEnabled(true);
    expect(server.isMcpEnabled()).toBe(true);
    const apiStatusAfter = await fetch(`${status.apiUrl}/status`, {
      headers: authHeaders(status.token),
    });
    expect(((await apiStatusAfter.json()) as { mcpEnabled: boolean }).mcpEnabled).toBe(true);
  });

  it("supports list, live buffer read, search, create, edit, mkdir, move, delete with CLI provenance and status codes", async () => {
    const state = createWorkspace({ "notes.md": "# Initial\nalpha\n" });
    const trashed: string[] = [];
    const recorded: ProposalHistoryRecord[] = [];
    const server = new SaphrenMcpServer({
      getWorkspaceState: () => state,
      port: 0,
      mcpEnabled: false,
      trashItem: async (target) => {
        trashed.push(target);
        fs.rmSync(target, { recursive: true, force: true });
      },
      onEditApplied: (_event: AgentEditAppliedEvent, record: ProposalHistoryRecord) => {
        recorded.push(record);
      },
    });
    servers.push(server);
    const status = await server.start();
    const base = status.apiUrl!;
    const headers = authHeaders(status.token, {
      "Content-Type": "application/json",
      "X-Saphren-Actor": "claude-code",
      "X-Saphren-Actor-Version": "2.0.0",
    });

    // Live unsaved buffer is returned by GET /file.
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "# Unsaved\nalpha beta\n");

    const readRes = await fetch(`${base}/file?path=notes.md`, { headers: authHeaders(status.token) });
    expect(readRes.status).toBe(200);
    const readBody = (await readRes.json()) as { content: string; contentHash: string; isDirty: boolean };
    expect(readBody.content).toBe("# Unsaved\nalpha beta\n");
    expect(readBody.isDirty).toBe(true);

    const searchRes = await fetch(`${base}/search?query=beta`, { headers: authHeaders(status.token) });
    expect(searchRes.status).toBe(200);
    expect(((await searchRes.json()) as { matches: unknown[] }).matches).toHaveLength(1);

    // Stale expectedBaseHash returns 409 conflict.
    const conflictRes = await fetch(`${base}/files/edit`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        path: "notes.md",
        newContent: "# Conflict\n",
        reason: "test stale",
        expectedBaseHash: "deadbeef",
      }),
    });
    expect(conflictRes.status).toBe(409);
    expect(((await conflictRes.json()) as { error: { code: string } }).error.code).toBe("StaleBaseHash");

    // Path traversal returns 403.
    const escapeRes = await fetch(`${base}/file?path=../secret.md`, {
      headers: authHeaders(status.token),
    });
    expect(escapeRes.status).toBe(403);
    expect(((await escapeRes.json()) as { error: { code: string } }).error.code).toBe("PathOutsideRoot");

    // Valid edit succeeds and records source: "cli" + actor header.
    const editRes = await fetch(`${base}/files/edit`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        path: "notes.md",
        newContent: "# Saved\n",
        reason: "update note",
        expectedBaseHash: readBody.contentHash,
      }),
    });
    expect(editRes.status).toBe(200);
    expect(recorded[0]).toMatchObject({
      source: "cli",
      actor: { name: "claude-code", version: "2.0.0" },
    });

    // Create folder, create file, move, delete.
    const mkdirRes = await fetch(`${base}/folders/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "projects", reason: "organize" }),
    });
    expect(mkdirRes.status).toBe(201);

    const createRes = await fetch(`${base}/files/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "projects/plan.md", content: "# Plan\n", reason: "draft" }),
    });
    expect(createRes.status).toBe(201);

    const moveRes = await fetch(`${base}/entries/move`, {
      method: "POST",
      headers,
      body: JSON.stringify({ from: "projects/plan.md", to: "projects/roadmap.md", reason: "rename" }),
    });
    expect(moveRes.status).toBe(200);

    const deleteRes = await fetch(`${base}/entries/delete`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "projects/roadmap.md", reason: "cleanup" }),
    });
    expect(deleteRes.status).toBe(200);
    expect(trashed).toHaveLength(1);

    // No workspace open returns 503.
    const noWsServer = new SaphrenMcpServer({ getWorkspaceState: () => null, port: 0, mcpEnabled: false });
    servers.push(noWsServer);
    const noWsStatus = await noWsServer.start();
    const noWsRes = await fetch(`${noWsStatus.apiUrl}/files`, {
      headers: authHeaders(noWsStatus.token),
    });
    expect(noWsRes.status).toBe(503);
    expect(((await noWsRes.json()) as { error: { code: string } }).error.code).toBe("NoWorkspaceOpen");
  });

  it("supports board create and update endpoints via boardConverter", async () => {
    const state = createWorkspace({});
    const convertSpy = vi.fn(async (input: BoardConversionInput) => ({
      content: JSON.stringify({ type: "excalidraw", version: 2, elements: [{ id: "1" }], mermaid: input.mermaid }) + "\n",
      elementCount: 1,
      fileCount: 0,
    }));
    const boardConverter: BoardConverter = { convertToBoardJson: convertSpy };
    const server = new SaphrenMcpServer({
      getWorkspaceState: () => state,
      port: 0,
      mcpEnabled: false,
      boardConverter,
    });
    servers.push(server);
    const status = await server.start();
    const base = status.apiUrl!;
    const headers = authHeaders(status.token, { "Content-Type": "application/json" });

    const created = await fetch(`${base}/boards/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        path: "diagrams/arch.excalidraw",
        mermaid: "flowchart LR\n  A --> B\n",
        reason: "initial diagram",
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { resultHash: string; elementCount: number };
    expect(createdBody.elementCount).toBe(1);

    const updated = await fetch(`${base}/boards/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        path: "diagrams/arch.excalidraw",
        mermaid: "flowchart LR\n  A --> B --> C\n",
        mode: "append",
        reason: "add C",
        expectedBaseHash: createdBody.resultHash,
      }),
    });
    expect(updated.status).toBe(200);
    expect(convertSpy).toHaveBeenCalledTimes(2);
    expect(convertSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "append", mermaid: "flowchart LR\n  A --> B --> C\n" }),
    );
  });
});
