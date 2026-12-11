import * as fs from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hashContent,
  ProposalHistoryStore,
  WELCOME_FILE_NAME,
  WorkspaceRegistry,
} from "@core/index";
import { DEFAULT_BIND_HOST, McpConfigStore } from "@mcp/index";
import {
  IPC_CHANNELS,
  type FileAutoSaveErrorEvent,
  type IpcEventChannel,
  type IpcEventPayloadMap,
  type McpStatus,
  type OpenFileBuffer,
  type PendingChange,
  type ProposalHistorySummary,
  type TreeUpdatedEvent,
} from "@shared/ipc";
import { AppController, type AppControllerOptions, type ControllerWatcher } from "./app-controller";

interface EmittedEvent<K extends IpcEventChannel = IpcEventChannel> {
  channel: K;
  payload: IpcEventPayloadMap[K];
}

interface ConnectedClient {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

function makeTempDir(prefix = "saphren-main-test-"): string {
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
  return JSON.parse(content[0]!.text!) as T;
}

async function connectMcpClient(
  status: McpStatus,
  clientInfo: { name: string; version: string } = {
    name: "saphren-main-test-client",
    version: "0.1.0",
  },
): Promise<ConnectedClient> {
  if (!status.url || !status.token) {
    throw new Error("MCP server must be running with a URL and Bearer token");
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

async function waitFor<T>(
  predicate: () => T | undefined,
  timeoutMs = 3000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const value = predicate();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for expected event`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("AppController", () => {
  const controllers: AppController[] = [];
  const clients: ConnectedClient[] = [];
  const tempDirs: string[] = [];
  const extraHttpServers: HttpServer[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      const conn = clients.pop()!;
      await conn.client.close().catch(() => {});
    }
    while (controllers.length > 0) {
      const controller = controllers.pop()!;
      await controller.dispose().catch(() => {});
    }
    while (extraHttpServers.length > 0) {
      const server = extraHttpServers.pop()!;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createWorkspaceDir(files: Record<string, string>): string {
    const dir = makeTempDir();
    tempDirs.push(dir);
    for (const [relPath, content] of Object.entries(files)) {
      writeFile(dir, relPath, content);
    }
    return dir;
  }

  function createController(options?: {
    pickFolder?: () => Promise<string | null>;
    revealPath?: (targetPath: string) => void | Promise<void>;
    trashItem?: (targetPath: string) => Promise<void>;
    registry?: WorkspaceRegistry;
    mcpConfigStore?: McpConfigStore;
    proposalHistoryStore?: ProposalHistoryStore;
    onHistoryError?: (error: Error) => void;
    mcpOptions?: AppControllerOptions["mcpOptions"];
    agentEnvironment?: AppControllerOptions["agentEnvironment"];
    createWatcher?: AppControllerOptions["createWatcher"];
    autoSaveDelayMs?: number;
  }): { controller: AppController; events: EmittedEvent[] } {
    const events: EmittedEvent[] = [];
    const controller = new AppController({
      pickFolder: options?.pickFolder,
      revealPath: options?.revealPath,
      trashItem: options?.trashItem,
      registry: options?.registry,
      mcpConfigStore: options?.mcpConfigStore,
      proposalHistoryStore: options?.proposalHistoryStore,
      onHistoryError: options?.onHistoryError,
      agentEnvironment: options?.agentEnvironment,
      createWatcher: options?.createWatcher,
      autoSaveDelayMs: options?.autoSaveDelayMs,
      emit: (channel, payload) => {
        events.push({ channel, payload });
      },
      watcherOptions: { treeDebounceMs: 30 },
      mcpOptions: options?.mcpOptions ?? { port: 0 },
    });
    controllers.push(controller);
    return { controller, events };
  }

  it("keeps MCP stopped when unconfigured and reuses its Bearer token until regenerated", async () => {
    const { controller, events } = createController();

    expect(controller.getMcpStatus()).toEqual({
      running: false,
      enabled: false,
      url: null,
      port: null,
      configuredPort: 0,
      token: null,
      connectedClients: 0,
      error: null,
    });
    expect(controller.getMcpServer()).toBeNull();

    const firstStart = await controller.startMcp();
    expect(firstStart.running).toBe(true);
    expect(firstStart.enabled).toBe(true);
    expect(firstStart.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(firstStart.port).toBeGreaterThan(0);
    expect(firstStart.token).toMatch(/^[a-f0-9]{64}$/);
    expect(firstStart.connectedClients).toBe(0);
    expect(firstStart.error).toBeNull();

    const stopped = await controller.stopMcp();
    expect(stopped).toEqual({
      running: false,
      enabled: false,
      url: null,
      port: null,
      configuredPort: 0,
      token: null,
      connectedClients: 0,
      error: null,
    });

    const secondStart = await controller.startMcp();
    expect(secondStart.running).toBe(true);
    expect(secondStart.token).toBe(firstStart.token);

    const rotated = await controller.regenerateMcpToken();
    expect(rotated.running).toBe(true);
    expect(rotated.token).toMatch(/^[a-f0-9]{64}$/);
    expect(rotated.token).not.toBe(firstStart.token);

    const statusEvents = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED);
    expect(statusEvents.map((e) => (e.payload as McpStatus).running)).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });

  it("persists MCP enabled state and token across quit/relaunch and rotates token cleanly", async () => {
    const userDataDir = makeTempDir("saphren-mcp-userdata-");
    tempDirs.push(userDataDir);
    const configFilePath = path.join(userDataDir, "mcp.json");
    const wsDir = createWorkspaceDir({ "notes.md": "# Persistent\n" });

    // First launch: auto-starts via bootstrapMcp() with persisted token.
    const store1 = new McpConfigStore({ configFilePath });
    const { controller: controller1 } = createController({
      mcpConfigStore: store1,
      mcpOptions: { port: 0 },
    });
    await controller1.openWorkspace(wsDir);
    const launch1 = await controller1.bootstrapMcp();
    expect(launch1.running).toBe(true);
    expect(launch1.enabled).toBe(true);
    expect(launch1.token).toMatch(/^[a-f0-9]{64}$/);

    const conn1 = await connectMcpClient(launch1);
    clients.push(conn1);
    const list1 = parseToolJson<{ files: string[] }>(
      await conn1.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(list1.files).toEqual(["notes.md"]);

    // Quit app (dispose) without calling stopMcp(): enabled must remain true in mcp.json.
    await conn1.client.close();
    clients.pop();
    await controller1.dispose();
    expect(new McpConfigStore({ configFilePath }).getConfig().enabled).toBe(true);

    // Relaunch: auto-starts with the exact same Bearer token.
    const store2 = new McpConfigStore({ configFilePath });
    const { controller: controller2 } = createController({
      mcpConfigStore: store2,
      mcpOptions: { port: 0 },
    });
    await controller2.openWorkspace(wsDir);
    const launch2 = await controller2.bootstrapMcp();
    expect(launch2.running).toBe(true);
    expect(launch2.token).toBe(launch1.token);

    // Regenerating token immediately revokes the old token and persists the new one.
    const rotated = await controller2.regenerateMcpToken();
    expect(rotated.running).toBe(true);
    expect(rotated.token).not.toBe(launch1.token);
    expect(new McpConfigStore({ configFilePath }).getConfig().token).toBe(rotated.token);

    const oldTokenRes = await fetch(rotated.url!, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${launch1.token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(oldTokenRes.status).toBe(401);

    const conn2 = await connectMcpClient(rotated);
    clients.push(conn2);
    const list2 = parseToolJson<{ files: string[] }>(
      await conn2.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(list2.files).toEqual(["notes.md"]);

    // Explicitly stopping persists enabled: false so next launch stays stopped.
    await controller2.stopMcp();
    await controller2.dispose();

    const store3 = new McpConfigStore({ configFilePath });
    const { controller: controller3 } = createController({
      mcpConfigStore: store3,
      mcpOptions: { port: 0 },
    });
    const launch3 = await controller3.bootstrapMcp();
    expect(launch3.running).toBe(false);
    expect(launch3.enabled).toBe(false);
  });

  it("surfaces a non-blocking PortInUse error on startup and recovers on retry once the port frees", async () => {
    const userDataDir = makeTempDir("saphren-mcp-busy-");
    tempDirs.push(userDataDir);
    const configFilePath = path.join(userDataDir, "mcp.json");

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

    const store = new McpConfigStore({ configFilePath });
    const { controller, events } = createController({
      mcpConfigStore: store,
      mcpOptions: { port: busyPort, bindRetryAttempts: 1, bindRetryDelayMs: 15 },
    });

    const failed = await controller.bootstrapMcp();
    expect(failed.running).toBe(false);
    expect(failed.enabled).toBe(true);
    expect(failed.error?.code).toBe("PortInUse");
    expect(failed.error?.port).toBe(busyPort);

    // Free the port and retry via startMcp().
    await new Promise<void>((resolve) => {
      blocker.close(() => resolve());
      blocker.closeAllConnections();
    });

    const recovered = await controller.startMcp();
    expect(recovered.running).toBe(true);
    expect(recovered.port).toBe(busyPort);
    expect(recovered.error).toBeNull();

    const mcpEvents = events
      .filter((e) => e.channel === IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED)
      .map((e) => e.payload as McpStatus);
    expect(mcpEvents[0]?.error?.code).toBe("PortInUse");
    expect(mcpEvents[mcpEvents.length - 1]?.running).toBe(true);
    expect(mcpEvents[mcpEvents.length - 1]?.error).toBeNull();
  });

  it("switches workspaces by stopping the previous watcher and pointing getWorkspaceState() at the new folder", async () => {
    const folderA = createWorkspaceDir({ "alpha.md": "# Alpha\n" });
    const folderB = createWorkspaceDir({ "beta.md": "# Beta\n", "nested/gamma.md": "# Gamma\n" });

    const pickFolder = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(folderA)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(folderB);

    const { controller, events } = createController({ pickFolder });

    const snapA = await controller.openFolder();
    expect(snapA).toEqual({
      root: fs.realpathSync(folderA),
      files: ["alpha.md"],
      folders: [],
    });

    const watcherA = controller.getWatcher();
    expect(watcherA).not.toBeNull();
    expect(watcherA!.isRunning).toBe(true);
    expect(controller.getWorkspaceState()?.root).toBe(fs.realpathSync(folderA));

    // Queue a proposal in folderA to verify switching resets proposals:updated to empty.
    controller.getWorkspaceState()!.proposeEdit("alpha.md", "# Alpha v2\n", "Update alpha");
    expect(controller.listProposals()).toHaveLength(1);

    // Cancelling the dialog leaves the active workspace and watcher untouched.
    const cancelled = await controller.openFolder();
    expect(cancelled).toBeNull();
    expect(controller.getWatcher()).toBe(watcherA);
    expect(watcherA!.isRunning).toBe(true);
    expect(controller.getWorkspaceState()?.root).toBe(fs.realpathSync(folderA));

    // Start MCP before switching so we also verify MCP dynamically sees the new workspace.
    const mcpStatus = await controller.startMcp();
    expect(mcpStatus.connectedClients).toBe(0);
    const conn = await connectMcpClient(mcpStatus);
    clients.push(conn);
    expect(controller.getMcpStatus().connectedClients).toBe(1);

    const statusUpdates = events
      .filter((e) => e.channel === IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED)
      .map((e) => (e.payload as McpStatus).connectedClients);
    expect(statusUpdates).toContain(1);

    const beforeSwitch = parseToolJson<{ files: string[] }>(
      await conn.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(beforeSwitch.files).toEqual(["alpha.md"]);

    events.length = 0;

    // Switch to folderB.
    const snapB = await controller.openFolder();
    expect(snapB).toEqual({
      root: fs.realpathSync(folderB),
      files: ["beta.md", "nested/gamma.md"],
      folders: ["nested"],
    });

    const watcherB = controller.getWatcher();
    expect(watcherA!.isRunning).toBe(false);
    expect(watcherB).not.toBeNull();
    expect(watcherB).not.toBe(watcherA);
    expect(watcherB!.isRunning).toBe(true);
    expect(controller.getWorkspaceState()?.root).toBe(fs.realpathSync(folderB));
    expect(controller.listProposals()).toEqual([]);

    expect(events).toEqual([
      {
        channel: IPC_CHANNELS.EVENT_TREE_UPDATED,
        payload: {
          files: ["beta.md", "nested/gamma.md"],
          folders: ["nested"],
        } satisfies TreeUpdatedEvent,
      },
      {
        channel: IPC_CHANNELS.EVENT_PROPOSALS_UPDATED,
        payload: [],
      },
      {
        channel: IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED,
        payload: [],
      },
    ]);

    // Existing MCP session picks up folderB automatically via getWorkspaceState().
    const afterSwitch = parseToolJson<{ files: string[] }>(
      await conn.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(afterSwitch.files).toEqual(["beta.md", "nested/gamma.md"]);
  });

  it("pushes proposals:updated with diffLines and baseHash on incoming MCP propose_edit and on accept/reject", async () => {
    const workspaceDir = createWorkspaceDir({
      "notes.md": "# Notes\nLine 1\n",
      "todo.md": "- [ ] Item\n",
    });

    const { controller, events } = createController();
    await controller.openWorkspace(workspaceDir);

    const mcpStatus = await controller.startMcp();
    expect(mcpStatus.connectedClients).toBe(0);
    const conn = await connectMcpClient(mcpStatus);
    clients.push(conn);
    expect(controller.getMcpStatus().connectedClients).toBe(1);

    const statusUpdates = events
      .filter((e) => e.channel === IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED)
      .map((e) => (e.payload as McpStatus).connectedClients);
    expect(statusUpdates).toContain(1);

    events.length = 0;

    const proposedText = "# Notes\nLine 1\nLine 2\n";
    const proposeRes = parseToolJson<{
      id: string;
      path: string;
      baseHash: string;
      status: string;
    }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "notes.md",
          newContent: proposedText,
          reason: "Add line 2",
        },
      }),
    );

    expect(proposeRes.status).toBe("pending_review");
    expect(proposeRes.baseHash).toBe(hashContent("# Notes\nLine 1\n"));

    // Disk must remain untouched until explicit user acceptance.
    expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("# Notes\nLine 1\n");

    const proposalEvents = events.filter(
      (e) => e.channel === IPC_CHANNELS.EVENT_PROPOSALS_UPDATED,
    );
    expect(proposalEvents).toHaveLength(1);

    const pushedProposals = proposalEvents[0]!.payload as readonly PendingChange[];
    expect(pushedProposals).toHaveLength(1);
    expect(pushedProposals[0]).toMatchObject({
      id: proposeRes.id,
      path: "notes.md",
      baseHash: hashContent("# Notes\nLine 1\n"),
      proposedContent: proposedText,
      reason: "Add line 2",
    });
    expect(pushedProposals[0]!.diffLines).toEqual([
      { type: "context", value: "# Notes" },
      { type: "context", value: "Line 1" },
      { type: "added", value: "Line 2" },
    ]);

    // Accept the proposal and verify disk + pushed empty list.
    const acceptResult = await controller.acceptProposal(proposeRes.id);
    expect(acceptResult.status).toBe("accepted");
    expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe(proposedText);

    const afterAccept = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_PROPOSALS_UPDATED);
    expect(afterAccept).toHaveLength(2);
    expect(afterAccept[1]!.payload).toEqual([]);

    // Propose another edit and reject it; verify pushed empty list and disk untouched.
    const rejectRes = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "todo.md",
          newContent: "- [x] Item\n",
          reason: "Mark done",
        },
      }),
    );
    controller.rejectProposal(rejectRes.id);
    expect(fs.readFileSync(path.join(workspaceDir, "todo.md"), "utf8")).toBe("- [ ] Item\n");

    const afterReject = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_PROPOSALS_UPDATED);
    expect(afterReject.at(-1)!.payload).toEqual([]);
  });

  it("manages active file editing and forwards watcher reload and external-conflict events", async () => {
    const workspaceDir = createWorkspaceDir({ "doc.md": "Initial\n" });
    const { controller, events } = createController();
    await controller.openWorkspace(workspaceDir);

    const opened = controller.openFile("doc.md");
    expect(opened.content).toBe("Initial\n");
    expect(opened.isDirty).toBe(false);

    // Clean open file edited externally emits file:reloaded.
    writeFile(workspaceDir, "doc.md", "External v1\n");
    const reloaded = await waitFor(
      () =>
        events.find((e) => e.channel === IPC_CHANNELS.EVENT_FILE_RELOADED)?.payload as
          | OpenFileBuffer
          | undefined,
    );
    expect(reloaded.content).toBe("External v1\n");
    expect(reloaded.isDirty).toBe(false);

    // Dirty open file edited externally emits file:external-conflict.
    const dirty = controller.updateBuffer("Local edit\n");
    expect(dirty.isDirty).toBe(true);

    writeFile(workspaceDir, "doc.md", "External v2\n");
    const conflict = await waitFor(
      () =>
        events.find((e) => e.channel === IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT)?.payload as
          | OpenFileBuffer
          | undefined,
    );
    expect(conflict.hasExternalConflict).toBe(true);
    expect(conflict.content).toBe("Local edit\n");

    // Reload from disk clears the conflict and restores disk content.
    const restored = controller.reloadFileFromDisk();
    expect(restored.content).toBe("External v2\n");
    expect(restored.isDirty).toBe(false);
    expect(restored.hasExternalConflict).toBe(false);
  });

  it("stops both the watcher and the MCP server cleanly on dispose()", async () => {
    const workspaceDir = createWorkspaceDir({ "notes.md": "# Hello\n" });
    const { controller } = createController();

    await controller.openWorkspace(workspaceDir);
    const mcpStatus = await controller.startMcp();
    const watcher = controller.getWatcher();
    const server = controller.getMcpServer();

    expect(watcher?.isRunning).toBe(true);
    expect(mcpStatus.running).toBe(true);
    expect(server?.getStatus().running).toBe(true);

    const mcpUrl = mcpStatus.url!;
    const mcpToken = mcpStatus.token!;

    await controller.dispose();
    // Repeated dispose() calls must be safe and idempotent.
    await controller.dispose();

    expect(watcher?.isRunning).toBe(false);
    expect(server?.getStatus().running).toBe(false);
    expect(controller.getWatcher()).toBeNull();
    expect(controller.getMcpServer()).toBeNull();
    expect(controller.getWorkspaceState()).toBeNull();
    expect(controller.getMcpStatus()).toEqual({
      running: false,
      enabled: true,
      url: null,
      port: null,
      configuredPort: 0,
      token: null,
      connectedClients: 0,
      error: null,
    });

    await expect(
      fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mcpToken}`,
        },
        body: "{}",
      }),
    ).rejects.toThrow();
  });

  it("renames the active file with watcher suppression, proposal migration, and live MCP sync", async () => {
    const workspaceDir = createWorkspaceDir({
      "notes.md": "# Notes\nLine 1\n",
      "other.md": "# Other\n",
    });
    const { controller, events } = createController();
    await controller.openWorkspace(workspaceDir);

    const mcpStatus = await controller.startMcp();
    const conn = await connectMcpClient(mcpStatus);
    clients.push(conn);

    controller.openFile("notes.md");
    controller.updateBuffer("# Notes\nLine 1\nUnsaved edit\n");

    const proposeRes = parseToolJson<{ id: string; path: string; baseHash: string }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "notes.md",
          newContent: "# Notes\nLine 1\nUnsaved edit\nAgent line\n",
          reason: "Append agent line",
        },
      }),
    );
    expect(proposeRes.path).toBe("notes.md");

    events.length = 0;

    // Rename the dirty active file that also has a pending proposal.
    const renamed = controller.renameFile("project-plan.md");
    expect(renamed.oldPath).toBe("notes.md");
    expect(renamed.buffer.path).toBe("project-plan.md");
    expect(renamed.buffer.isDirty).toBe(true);
    expect(renamed.buffer.hasExternalConflict).toBe(false);
    expect(renamed.files).toEqual(["other.md", "project-plan.md"]);
    expect(renamed.migratedProposal?.id).toBe(proposeRes.id);
    expect(renamed.migratedProposal?.path).toBe("project-plan.md");

    // Verify immediate tree + proposal updates were pushed.
    const treeEvents = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED);
    expect(treeEvents.length).toBeGreaterThanOrEqual(1);
    expect((treeEvents[0]!.payload as TreeUpdatedEvent).files).toEqual([
      "other.md",
      "project-plan.md",
    ]);

    const proposalEvents = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_PROPOSALS_UPDATED);
    expect(proposalEvents).toHaveLength(1);
    expect((proposalEvents[0]!.payload as PendingChange[])[0]?.path).toBe("project-plan.md");

    // Wait past chokidar debounce window to confirm zero spurious conflict/reload events.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT)).toEqual([]);
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_RELOADED)).toEqual([]);

    // MCP tools immediately see the renamed file and its live unsaved buffer.
    const listed = parseToolJson<{ files: string[] }>(
      await conn.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(listed.files).toEqual(["other.md", "project-plan.md"]);

    const readRes = parseToolJson<{
      path: string;
      content: string;
      contentHash: string;
      isDirty: boolean;
    }>(
      await conn.client.callTool({ name: "read_file", arguments: { path: "project-plan.md" } }),
    );
    expect(readRes).toEqual({
      path: "project-plan.md",
      content: "# Notes\nLine 1\nUnsaved edit\n",
      contentHash: hashContent("# Notes\nLine 1\nUnsaved edit\n"),
      isDirty: true,
    });

    // Accepting the migrated proposal writes to the renamed file on disk.
    const acceptResult = await controller.acceptProposal(proposeRes.id);
    expect(acceptResult.status).toBe("accepted");
    expect(fs.readFileSync(path.join(workspaceDir, "project-plan.md"), "utf8")).toBe(
      "# Notes\nLine 1\nUnsaved edit\nAgent line\n",
    );
    expect(fs.existsSync(path.join(workspaceDir, "notes.md"))).toBe(false);
  });

  it("creates untitled files and folders, renames folders with watcher suppression, and syncs MCP", async () => {
    const workspaceDir = createWorkspaceDir({});
    const { controller, events } = createController();
    const initial = await controller.openWorkspace(workspaceDir);
    expect(initial.files).toEqual([]);
    expect(initial.folders).toEqual([]);

    const mcpStatus = await controller.startMcp();
    const conn = await connectMcpClient(mcpStatus);
    clients.push(conn);

    events.length = 0;

    // Create a new folder at root -> immediately appears in folders & tree event.
    const createdFolder = controller.createFolder();
    expect(createdFolder.path).toBe("Untitled");
    expect(createdFolder.folders).toEqual(["Untitled"]);

    // Create a new file inside that folder -> immediately created & opened.
    const createdFile = controller.createFile({ parentDir: "Untitled" });
    expect(createdFile.path).toBe("Untitled/Untitled.md");
    expect(createdFile.buffer.path).toBe("Untitled/Untitled.md");
    expect(createdFile.buffer.content).toBe("");
    expect(createdFile.files).toEqual(["Untitled/Untitled.md"]);
    expect(createdFile.folders).toEqual(["Untitled"]);

    // Create a second file in the same folder -> increments to Untitled 1.md.
    const secondFile = controller.createFile({ parentDir: "Untitled" });
    expect(secondFile.path).toBe("Untitled/Untitled 1.md");

    // Make the active file dirty and stage a proposal, then rename the parent folder.
    controller.updateBuffer("# Draft\n");
    const proposeRes = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "Untitled/Untitled 1.md",
          newContent: "# Draft\nExpanded\n",
          reason: "Expand draft",
        },
      }),
    );

    events.length = 0;
    const renamedFolder = controller.renameFolder("Untitled", "Projects");
    expect(renamedFolder.oldPath).toBe("Untitled");
    expect(renamedFolder.newPath).toBe("Projects");
    expect(renamedFolder.activeFile?.path).toBe("Projects/Untitled 1.md");
    expect(renamedFolder.activeFile?.isDirty).toBe(true);
    expect(renamedFolder.folders).toEqual(["Projects"]);
    expect(renamedFolder.files).toEqual(["Projects/Untitled 1.md", "Projects/Untitled.md"]);
    expect(renamedFolder.migratedProposals).toHaveLength(1);
    expect(renamedFolder.migratedProposals[0]?.id).toBe(proposeRes.id);
    expect(renamedFolder.migratedProposals[0]?.path).toBe("Projects/Untitled 1.md");

    // Wait past chokidar debounce window to confirm zero spurious conflicts.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT)).toEqual([]);

    // MCP list_files immediately sees the created & moved files.
    const listed = parseToolJson<{ files: string[] }>(
      await conn.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(listed.files).toEqual(["Projects/Untitled 1.md", "Projects/Untitled.md"]);
  });

  it("bootstraps default workspace, no-ops on same workspace, deduplicates folders, and handles removal with MCP", async () => {
    const base = makeTempDir("saphren-ctrl-reg-");
    tempDirs.push(base);
    const registry = new WorkspaceRegistry({
      registryFilePath: path.join(base, "userData", "workspaces.json"),
      defaultWorkspacesDir: path.join(base, "Saphren"),
    });
    const revealedPaths: string[] = [];
    const { controller } = createController({
      registry,
      revealPath: (targetPath) => {
        revealedPaths.push(targetPath);
      },
    });

    // Concurrent bootstrap calls (e.g. React StrictMode) share the same bootstrap lifecycle.
    const [bootA, bootB] = await Promise.all([
      controller.bootstrapWorkspace(),
      controller.bootstrapWorkspace(),
    ]);
    expect(bootA.workspace?.name).toBe("Personal");
    expect(bootA.openFile?.path).toBe(WELCOME_FILE_NAME);
    expect(bootB.workspace?.id).toBe(bootA.workspace?.id);

    const personalId = bootA.workspace!.id!;
    const personalRoot = bootA.workspace!.root;
    const personalWatcher = controller.getWatcher();
    expect(personalWatcher?.isRunning).toBe(true);

    // Edit Welcome.md without saving and confirm switching to the same workspace is a no-op.
    controller.updateBuffer("# Unsaved draft\n");
    const sameSwitch = await controller.switchWorkspace(personalId);
    expect(sameSwitch.id).toBe(personalId);
    expect(controller.getWatcher()).toBe(personalWatcher);
    expect(controller.getWorkspaceState()?.activeFile?.isDirty).toBe(true);

    // Opening a symlink pointing to the already-active workspace is also a clean no-op.
    const symlinkPath = path.join(base, "personal-link");
    fs.symlinkSync(personalRoot, symlinkPath);
    const sameFolder = await controller.openFolderPath(symlinkPath);
    expect(sameFolder.root).toBe(personalRoot);
    expect(controller.getWatcher()).toBe(personalWatcher);
    expect(controller.getWorkspaceState()?.activeFile?.isDirty).toBe(true);

    // Reveal works for valid IDs and returns false for unknown IDs.
    expect(await controller.revealWorkspace(personalId)).toBe(true);
    expect(revealedPaths).toEqual([personalRoot]);
    expect(await controller.revealWorkspace("non-existent-id")).toBe(false);

    // Create a second managed workspace and connect an MCP client.
    const workSnap = await controller.createWorkspace({ name: "Work" });
    expect(workSnap.name).toBe("Work");
    expect(workSnap.files).toEqual([]);
    expect(personalWatcher?.isRunning).toBe(false);
    const workId = workSnap.id!;

    const mcpStatus = await controller.startMcp();
    const conn = await connectMcpClient(mcpStatus);
    clients.push(conn);

    // Removing the active workspace (Work) falls back cleanly to Personal.
    const removeWork = await controller.removeWorkspace(workId);
    expect(removeWork.wasActive).toBe(true);
    expect(removeWork.activeWorkspace?.id).toBe(personalId);
    expect(fs.existsSync(workSnap.root)).toBe(true);

    const mcpInPersonal = parseToolJson<{ files: string[] }>(
      await conn.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(mcpInPersonal.files).toEqual([WELCOME_FILE_NAME]);

    // Removing the last remaining active workspace enters empty state; MCP gets structured NoWorkspaceOpen.
    const removePersonal = await controller.removeWorkspace(personalId);
    expect(removePersonal.wasActive).toBe(true);
    expect(removePersonal.activeWorkspace).toBeNull();
    expect(controller.getWorkspaceState()).toBeNull();
    expect(controller.getWatcher()).toBeNull();

    const mcpWhenEmpty = await conn.client.callTool({ name: "list_files", arguments: {} });
    expect(mcpWhenEmpty.isError).toBe(true);
    const emptyText = (mcpWhenEmpty.content as Array<{ text?: string }>)[0]?.text ?? "";
    expect(emptyText).toContain("NoWorkspaceOpen");
  });

  it("surfaces a notice when fallback workspace mount fails during removeWorkspace", async () => {
    const tmpBase = createWorkspaceDir({});
    const registry = new WorkspaceRegistry({
      registryFilePath: path.join(tmpBase, "workspaces.json"),
      defaultWorkspacesDir: path.join(tmpBase, "Workspaces"),
    });

    let failNextStart = false;
    const events: Array<{ channel: string; payload: unknown }> = [];
    const controller = new AppController({
      registry,
      emit: (channel, payload) => {
        events.push({ channel, payload });
      },
      createWatcher: () => {
        let running = false;
        const stub: ControllerWatcher = {
          get isRunning() {
            return running;
          },
          start: async () => {
            if (failNextStart) {
              failNextStart = false;
              throw new Error("simulated watcher failure");
            }
            running = true;
          },
          stop: async () => {
            running = false;
          },
          on: () => stub as unknown as ReturnType<ControllerWatcher["on"]>,
          removeAllListeners: () =>
            stub as unknown as ReturnType<ControllerWatcher["removeAllListeners"]>,
          suppressRename: () => {},
          clearSuppressedRename: () => {},
          suppressFolderRename: () => {},
          clearSuppressedFolderRename: () => {},
          suppressDelete: () => {},
          clearSuppressedDelete: () => {},
        };
        return stub;
      },
    });
    controllers.push(controller);

    await controller.bootstrapWorkspace();
    const workSnap = await controller.createWorkspace({ name: "Work" });

    failNextStart = true;
    const removal = await controller.removeWorkspace(workSnap.id!);
    expect(removal.wasActive).toBe(true);
    expect(removal.activeWorkspace).toBeNull();
    expect(removal.notice).toContain("Personal");
    expect(removal.notice).toContain("simulated watcher failure");
  });

  it("returns NoWorkspaceOpen to in-flight MCP requests while awaiting old watcher teardown mid-switch", async () => {
    const folderA = createWorkspaceDir({ "a.md": "# A\n" });
    const folderB = createWorkspaceDir({ "b.md": "# B\n" });

    let releaseStop!: () => void;
    let stopReached!: () => void;
    const stopReachedPromise = new Promise<void>((resolve) => {
      stopReached = resolve;
    });

    let watcherIndex = 0;
    const { controller } = createController({
      createWatcher: () => {
        const idx = watcherIndex++;
        let running = false;
        const stub: ControllerWatcher = {
          get isRunning() {
            return running;
          },
          start: async () => {
            running = true;
          },
          stop: async () => {
            if (idx === 0) {
              stopReached();
              await new Promise<void>((resolve) => {
                releaseStop = resolve;
              });
            }
            running = false;
          },
          on: () => stub as unknown as ReturnType<ControllerWatcher["on"]>,
          removeAllListeners: () =>
            stub as unknown as ReturnType<ControllerWatcher["removeAllListeners"]>,
          suppressRename: () => {},
          clearSuppressedRename: () => {},
          suppressFolderRename: () => {},
          clearSuppressedFolderRename: () => {},
          suppressDelete: () => {},
          clearSuppressedDelete: () => {},
        };
        return stub;
      },
    });

    await controller.openWorkspace(folderA);
    const mcpStatus = await controller.startMcp();
    const conn = await connectMcpClient(mcpStatus);
    clients.push(conn);

    // Begin switching to folderB; stop() pauses mid-teardown.
    const switchPromise = controller.openWorkspace(folderB);
    await stopReachedPromise;

    // While teardown is in progress, MCP must receive NoWorkspaceOpen rather than reading folderA.
    const midSwitchResult = await conn.client.callTool({
      name: "read_file",
      arguments: { path: "a.md" },
    });
    expect(midSwitchResult.isError).toBe(true);
    const errText = (midSwitchResult.content as Array<{ text?: string }>)[0]?.text ?? "";
    expect(errText).toContain("NoWorkspaceOpen");

    // Release teardown and verify folderB mounts cleanly.
    releaseStop();
    await switchPromise;

    const afterSwitch = parseToolJson<{ files: string[] }>(
      await conn.client.callTool({ name: "list_files", arguments: {} }),
    );
    expect(afterSwitch.files).toEqual(["b.md"]);
  });

  it("moves files and folders via AppController with watcher suppression and proposal/tree events", async () => {
    const dir = createWorkspaceDir({
      "Drafts/note.md": "# Note\n",
      "Target/existing.md": "# Existing\n",
    });

    const { controller, events } = createController();
    await controller.openWorkspace(dir);

    controller.openFile("Drafts/note.md");
    controller.updateBuffer("# Dirty note\n");
    const state = controller.getWorkspaceState()!;
    const proposal = state.proposeEdit("Drafts/note.md", "# Dirty note\n+agent\n", "Expand");

    events.length = 0;

    // Move dirty active file into Target.
    const movedFile = controller.moveFile("Drafts/note.md", "Target");
    expect(movedFile.changed).toBe(true);
    expect(movedFile.newPath).toBe("Target/note.md");
    expect(movedFile.activeFile?.path).toBe("Target/note.md");
    expect(movedFile.activeFile?.isDirty).toBe(true);
    expect(movedFile.migratedProposal?.id).toBe(proposal.id);
    expect(movedFile.migratedProposal?.path).toBe("Target/note.md");

    const treeEvents = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED);
    const proposalEvents = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_PROPOSALS_UPDATED);
    expect(treeEvents.length).toBeGreaterThanOrEqual(1);
    expect(proposalEvents.length).toBe(1);
    expect((proposalEvents[0]!.payload as PendingChange[])[0]?.path).toBe("Target/note.md");

    // Move Target folder inside Drafts, then back to root.
    const movedFolder = controller.moveFolder("Target", "Drafts");
    expect(movedFolder.changed).toBe(true);
    expect(movedFolder.newPath).toBe("Drafts/Target");
    expect(movedFolder.activeFile?.path).toBe("Drafts/Target/note.md");
    expect(movedFolder.migratedProposals[0]?.path).toBe("Drafts/Target/note.md");

    const movedBackToRoot = controller.moveFolder("Drafts/Target", "");
    expect(movedBackToRoot.changed).toBe(true);
    expect(movedBackToRoot.newPath).toBe("Target");
    expect(movedBackToRoot.activeFile?.path).toBe("Target/note.md");

    // Wait briefly to confirm no spurious external-conflict event fired.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT)).toEqual([]);
  });

  it("guards dirty buffers and pending proposals on deleteEntry, preserves state on trash failure, and cleans up after trash", async () => {
    const dir = createWorkspaceDir({
      "Docs/active.md": "# Active\n",
      "Docs/other.md": "# Other\n",
      "clean.md": "# Clean\n",
    });

    const trashedPaths: string[] = [];
    let shouldFailTrash = false;
    const { controller, events } = createController({
      trashItem: async (targetPath) => {
        if (shouldFailTrash) {
          throw new Error("OS Trash unavailable");
        }
        trashedPaths.push(targetPath);
        fs.rmSync(targetPath, { recursive: true, force: true });
      },
    });
    await controller.openWorkspace(dir);

    // Clean file deletes immediately when allowDirtyOrProposals is false.
    const cleanRes = await controller.deleteEntry("clean.md", "file", {
      allowDirtyOrProposals: false,
    });
    expect(cleanRes.status).toBe("deleted");
    if (cleanRes.status === "deleted") {
      expect(cleanRes.deletedPath).toBe("clean.md");
      expect(cleanRes.closedActiveFile).toBe(false);
      expect(cleanRes.files).toEqual(["Docs/active.md", "Docs/other.md"]);
    }
    expect(trashedPaths.length).toBe(1);

    // Dirty active file + pending proposal inside Docs requires confirmation when unconfirmed.
    controller.openFile("Docs/active.md");
    controller.updateBuffer("# Unsaved local edit\n");
    const state = controller.getWorkspaceState()!;
    const pOther = state.proposeEdit("Docs/other.md", "# Other v2\n", "Update other");

    const guardedRes = await controller.deleteEntry("Docs", "folder", {
      allowDirtyOrProposals: false,
    });
    expect(guardedRes.status).toBe("confirm_required");
    if (guardedRes.status === "confirm_required") {
      expect(guardedRes.impact.hasUnsavedChanges).toBe(true);
      expect(guardedRes.impact.activeFilePath).toBe("Docs/active.md");
      expect(guardedRes.impact.affectedProposals.map((p) => p.id)).toEqual([pOther.id]);
    }
    // Disk and state remain untouched when guard triggers.
    expect(fs.existsSync(path.join(dir, "Docs/active.md"))).toBe(true);
    expect(controller.getWorkspaceState()?.activeFile?.path).toBe("Docs/active.md");

    // If trashItem fails, active buffer and pending proposals remain intact.
    shouldFailTrash = true;
    await expect(
      controller.deleteEntry("Docs", "folder", { allowDirtyOrProposals: true }),
    ).rejects.toThrow("OS Trash unavailable");
    expect(controller.getWorkspaceState()?.activeFile?.path).toBe("Docs/active.md");
    expect(controller.listProposals().map((p) => p.id)).toEqual([pOther.id]);

    // Confirmed delete succeeds, clears active buffer, drops affected proposals, and emits events.
    shouldFailTrash = false;
    events.length = 0;
    const confirmedRes = await controller.deleteEntry("Docs", "folder", {
      allowDirtyOrProposals: true,
    });
    expect(confirmedRes.status).toBe("deleted");
    if (confirmedRes.status === "deleted") {
      expect(confirmedRes.closedActiveFile).toBe(true);
      expect(confirmedRes.droppedProposalIds).toEqual([pOther.id]);
      expect(confirmedRes.files).toEqual([]);
      expect(confirmedRes.folders).toEqual([]);
    }
    expect(controller.getWorkspaceState()?.activeFile).toBeNull();
    expect(controller.listProposals()).toEqual([]);

    const proposalEvents = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_PROPOSALS_UPDATED);
    expect(proposalEvents.length).toBe(1);
    expect(proposalEvents[0]!.payload).toEqual([]);

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT)).toEqual([]);
  });

  it("renames any file by path and reveals sandboxed entries via AppController", async () => {
    const dir = createWorkspaceDir({
      "active.md": "# Active\n",
      "Docs/other.md": "# Other\n",
    });

    const revealedPaths: string[] = [];
    const { controller } = createController({
      revealPath: (targetPath) => {
        revealedPaths.push(targetPath);
      },
    });
    await controller.openWorkspace(dir);

    controller.openFile("active.md");
    controller.updateBuffer("# Dirty active\n");
    const proposal = controller
      .getWorkspaceState()!
      .proposeEdit("Docs/other.md", "# Other v2\n", "Edit");

    const renamed = controller.renameFileAtPath("Docs/other.md", "updated.md");
    expect(renamed.changed).toBe(true);
    expect(renamed.newPath).toBe("Docs/updated.md");
    expect(renamed.activeFile?.path).toBe("active.md");
    expect(renamed.activeFile?.isDirty).toBe(true);
    expect(renamed.migratedProposal?.id).toBe(proposal.id);
    expect(renamed.migratedProposal?.path).toBe("Docs/updated.md");

    expect(await controller.revealEntry("Docs/updated.md", "file")).toBe(true);
    expect(await controller.revealEntry("Docs", "folder")).toBe(true);
    expect(revealedPaths).toEqual([
      fs.realpathSync(path.join(dir, "Docs/updated.md")),
      fs.realpathSync(path.join(dir, "Docs")),
    ]);
  });

  it("detects, installs, flags stale configs on token rotation, and rejects unsupported agent IDs", async () => {
    const userDataDir = makeTempDir("saphren-ctrl-agents-data-");
    const homeDir = makeTempDir("saphren-ctrl-agents-home-");
    tempDirs.push(userDataDir, homeDir);

    const store = new McpConfigStore({ configFilePath: path.join(userDataDir, "mcp.json") });
    const { controller } = createController({
      mcpConfigStore: store,
      mcpOptions: { port: 0 },
      agentEnvironment: { homeDir, platform: "darwin" },
    });

    const mcpStatus = await controller.bootstrapMcp();
    expect(mcpStatus.running).toBe(true);

    const before = controller.getMcpAgents();
    expect(before.url).toBe(mcpStatus.url);
    expect(before.token).toBe(mcpStatus.token);
    expect(before.genericJsonConfig).toContain(mcpStatus.token!);
    expect(before.agents.every((a) => !a.configured && !a.stale)).toBe(true);

    // Install Claude Code and Codex through controller.
    const claudeInstall = controller.installMcpAgent("claude-code");
    expect(claudeInstall.action).toBe("added");
    expect(claudeInstall.configPathDisplay).toBe("~/.claude.json");

    const codexInstall = controller.installMcpAgent("codex");
    expect(codexInstall.action).toBe("added");
    expect(codexInstall.agents.agents.find((a) => a.id === "claude-code")?.upToDate).toBe(true);
    expect(codexInstall.agents.agents.find((a) => a.id === "codex")?.upToDate).toBe(true);

    // Rotating the MCP token immediately marks configured agents stale.
    const rotated = await controller.regenerateMcpToken();
    expect(rotated.token).not.toBe(mcpStatus.token);

    const afterRotate = controller.getMcpAgents();
    expect(afterRotate.agents.find((a) => a.id === "claude-code")?.stale).toBe(true);
    expect(afterRotate.agents.find((a) => a.id === "codex")?.stale).toBe(true);

    // Updating Claude Code clears its stale flag while Codex remains stale.
    const claudeUpdated = controller.installMcpAgent("claude-code");
    expect(claudeUpdated.action).toBe("updated");
    expect(claudeUpdated.agents.agents.find((a) => a.id === "claude-code")?.upToDate).toBe(true);
    expect(claudeUpdated.agents.agents.find((a) => a.id === "codex")?.stale).toBe(true);

    // Reject arbitrary or non-allowlisted agent IDs cleanly.
    expect(() =>
      controller.installMcpAgent("../etc/passwd" as unknown as Parameters<typeof controller.installMcpAgent>[0]),
    ).toThrow(/Unsupported MCP agent/);
  });

  it("routes MCP create_file and create_folder proposals through human approval and immediately emits tree updates on accept", async () => {
    const dir = createWorkspaceDir({ "notes.md": "# Notes\n" });
    const { controller, events } = createController();
    await controller.openWorkspace(dir);

    const mcpStatus = await controller.startMcp();
    const conn = await connectMcpClient(mcpStatus);
    clients.push(conn);

    events.length = 0;

    const fileRes = parseToolJson<{ id: string; kind: string }>(
      await conn.client.callTool({
        name: "propose_create_file",
        arguments: {
          path: "Specs/design.md",
          content: "# Design\n",
          reason: "Create design doc",
        },
      }),
    );
    const folderRes = parseToolJson<{ id: string; kind: string }>(
      await conn.client.callTool({
        name: "propose_create_folder",
        arguments: {
          path: "Archive/2026",
          reason: "Create archive folder",
        },
      }),
    );

    // Proposals are pushed to the renderer, while disk remains untouched.
    expect(controller.listProposals().map((p) => p.kind)).toEqual([
      "create_file",
      "create_folder",
    ]);
    expect(fs.existsSync(path.join(dir, "Specs"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "Archive"))).toBe(false);

    // Accepting a single creation proposal immediately emits EVENT_TREE_UPDATED and EVENT_PROPOSALS_UPDATED.
    events.length = 0;
    const acceptedFolder = await controller.acceptProposal(folderRes.id);
    expect(acceptedFolder.status).toBe("accepted");
    expect(fs.statSync(path.join(dir, "Archive/2026")).isDirectory()).toBe(true);

    const folderTreeEvent = events.find((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED);
    expect(folderTreeEvent?.payload).toEqual({
      files: ["notes.md"],
      folders: ["Archive", "Archive/2026"],
    });
    expect(events.some((e) => e.channel === IPC_CHANNELS.EVENT_PROPOSALS_UPDATED)).toBe(true);

    // acceptAllProposals also emits EVENT_TREE_UPDATED immediately for remaining creation proposals.
    events.length = 0;
    const batch = await controller.acceptAllProposals();
    expect(batch.accepted.map((a) => a.id)).toEqual([fileRes.id]);
    expect(fs.readFileSync(path.join(dir, "Specs/design.md"), "utf8")).toBe("# Design\n");

    const fileTreeEvent = events.find((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED);
    expect(fileTreeEvent?.payload).toEqual({
      files: ["Specs/design.md", "notes.md"],
      folders: ["Archive", "Archive/2026", "Specs"],
    });
  });

  function createNoopWatcher(): ControllerWatcher {
    return {
      isRunning: true,
      start: async () => {},
      stop: async () => {},
      on: () => undefined as never,
      removeAllListeners: () => undefined as never,
      suppressRename: () => {},
      clearSuppressedRename: () => {},
      suppressFolderRename: () => {},
      clearSuppressedFolderRename: () => {},
      suppressDelete: () => {},
      clearSuppressedDelete: () => {},
    };
  }

  it("debounces auto-save after typing stops, writes atomically, and emits zero spurious watcher events", async () => {
    const workspaceDir = createWorkspaceDir({ "notes.md": "Initial\n" });
    const { controller, events } = createController({ autoSaveDelayMs: 120 });
    await controller.openWorkspace(workspaceDir);

    controller.openFile("notes.md");
    events.length = 0;

    controller.updateBuffer("Draft 1\n");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("Initial\n");

    // Typing again resets the debounce timer.
    controller.updateBuffer("Draft 2\n");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("Initial\n");

    const autoSaved = await waitFor(
      () =>
        events.find((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)?.payload as
          | OpenFileBuffer
          | undefined,
    );
    expect(autoSaved.path).toBe("notes.md");
    expect(autoSaved.content).toBe("Draft 2\n");
    expect(autoSaved.isDirty).toBe(false);
    expect(autoSaved.diskHash).toBe(hashContent("Draft 2\n"));
    expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("Draft 2\n");

    // Wait past chokidar debounce to verify our own auto-save does not cause reloads or conflicts.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toHaveLength(1);
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_RELOADED)).toEqual([]);
    expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT)).toEqual([]);
  });

  it("cancels auto-save when edits revert to disk content and flushes immediately on flushAutoSave()", async () => {
    vi.useFakeTimers();
    try {
      const workspaceDir = createWorkspaceDir({ "notes.md": "Initial\n" });
      const { controller, events } = createController({
        createWatcher: () => createNoopWatcher(),
        autoSaveDelayMs: 2000,
      });
      await controller.openWorkspace(workspaceDir);
      controller.openFile("notes.md");
      events.length = 0;

      // Reverting back to saved text clears the pending auto-save timer.
      controller.updateBuffer("Changed\n");
      controller.updateBuffer("Initial\n");
      vi.advanceTimersByTime(2500);
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toEqual([]);
      expect(controller.flushAutoSave()).toEqual({ status: "noop" });

      // Explicit flushAutoSave writes immediately and cancels the pending timer.
      controller.updateBuffer("Flushed edit\n");
      const flushResult = controller.flushAutoSave();
      expect(flushResult.status).toBe("saved");
      expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("Flushed edit\n");
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toHaveLength(1);

      vi.advanceTimersByTime(2500);
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never force-overwrites external conflicts and resumes auto-save once resolved", async () => {
    vi.useFakeTimers();
    try {
      const workspaceDir = createWorkspaceDir({ "notes.md": "Initial\n" });
      const { controller, events } = createController({
        createWatcher: () => createNoopWatcher(),
        autoSaveDelayMs: 2000,
      });
      await controller.openWorkspace(workspaceDir);
      controller.openFile("notes.md");
      events.length = 0;

      controller.updateBuffer("Local edit\n");
      // External process modifies disk before the debounce fires.
      writeFile(workspaceDir, "notes.md", "External change\n");

      vi.advanceTimersByTime(2000);
      expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("External change\n");
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toEqual([]);

      const conflicts = events.filter((e) => e.channel === IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT);
      expect(conflicts).toHaveLength(1);
      expect((conflicts[0]!.payload as OpenFileBuffer).hasExternalConflict).toBe(true);

      // Subsequent typing while conflicted stays paused and never force-overwrites.
      controller.updateBuffer("More local typing\n");
      vi.advanceTimersByTime(3000);
      expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("External change\n");
      expect(controller.flushAutoSave().status).toBe("conflict");

      // Resolving via Keep Local (force save) clears conflict and allows future auto-saves.
      const forced = controller.saveFile({ force: true });
      expect(forced.status).toBe("saved");
      expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe(
        "More local typing\n",
      );

      controller.updateBuffer("After resolve\n");
      vi.advanceTimersByTime(2000);
      expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("After resolve\n");
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("emits file:auto-save-error on disk write failure, pauses retries, and retries on next edit", async () => {
    vi.useFakeTimers();
    try {
      const workspaceDir = createWorkspaceDir({ "notes.md": "Initial\n" });
      const { controller, events } = createController({
        createWatcher: () => createNoopWatcher(),
        autoSaveDelayMs: 2000,
      });
      await controller.openWorkspace(workspaceDir);
      controller.openFile("notes.md");
      events.length = 0;

      const state = controller.getWorkspaceState()!;
      const saveSpy = vi.spyOn(state.workspace, "saveFile").mockImplementationOnce(() => {
        throw new Error("EACCES: permission denied");
      });

      controller.updateBuffer("Edit during read-only\n");
      vi.advanceTimersByTime(2000);

      const errorEvents = events.filter(
        (e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVE_ERROR,
      );
      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0]!.payload as FileAutoSaveErrorEvent).toEqual({
        path: "notes.md",
        message: "EACCES: permission denied",
      });
      expect(state.activeFile?.isDirty).toBe(true);

      // Does not retry automatically in a loop.
      vi.advanceTimersByTime(10000);
      expect(saveSpy).toHaveBeenCalledTimes(1);

      // Next edit schedules a fresh auto-save and succeeds once disk is writable again.
      controller.updateBuffer("Edit after recovery\n");
      vi.advanceTimersByTime(2000);
      expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe(
        "Edit after recovery\n",
      );
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toHaveLength(1);
      saveSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels pending auto-save timers on every state-resetting action", async () => {
    vi.useFakeTimers();
    try {
      const workspaceDir = createWorkspaceDir({
        "a.md": "A\n",
        "b.md": "B\n",
        "c.md": "C\n",
      });
      const trashPaths: string[] = [];
      let resolveTrash: (() => void) | null = null;
      const { controller, events } = createController({
        createWatcher: () => createNoopWatcher(),
        autoSaveDelayMs: 2000,
        trashItem: async (targetPath) => {
          trashPaths.push(targetPath);
          await new Promise<void>((resolve) => {
            resolveTrash = resolve;
          });
          fs.rmSync(targetPath, { force: true });
        },
      });
      await controller.openWorkspace(workspaceDir);

      // 1. Manual saveFile cancels pending timer.
      controller.openFile("a.md");
      controller.updateBuffer("A manual\n");
      controller.saveFile();
      events.length = 0;
      vi.advanceTimersByTime(2500);
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toEqual([]);

      // 2. reloadFileFromDisk cancels pending timer.
      controller.updateBuffer("A dirty before reload\n");
      controller.reloadFileFromDisk();
      vi.advanceTimersByTime(2500);
      expect(fs.readFileSync(path.join(workspaceDir, "a.md"), "utf8")).toBe("A manual\n");

      // 3. openFile with discardDirty cancels pending timer.
      controller.updateBuffer("A dirty before switch\n");
      controller.openFile("b.md", { discardDirty: true });
      vi.advanceTimersByTime(2500);
      expect(fs.readFileSync(path.join(workspaceDir, "a.md"), "utf8")).toBe("A manual\n");
      expect(fs.readFileSync(path.join(workspaceDir, "b.md"), "utf8")).toBe("B\n");

      // 4. createFile with discardDirty cancels pending timer.
      controller.updateBuffer("B dirty before create\n");
      controller.createFile({ discardDirty: true });
      vi.advanceTimersByTime(2500);
      expect(fs.readFileSync(path.join(workspaceDir, "b.md"), "utf8")).toBe("B\n");

      // 5. closeFile with discardDirty cancels pending timer.
      controller.openFile("b.md");
      controller.updateBuffer("B dirty before close\n");
      controller.closeFile({ discardDirty: true });
      vi.advanceTimersByTime(2500);
      expect(fs.readFileSync(path.join(workspaceDir, "b.md"), "utf8")).toBe("B\n");

      // 6. acceptProposal on active file cancels pending timer.
      controller.openFile("b.md");
      controller.updateBuffer("B dirty before proposal\n");
      const proposal = controller
        .getWorkspaceState()!
        .proposeEdit("b.md", "B proposed\n", "Accept proposal");
      const accepted = await controller.acceptProposal(proposal.id);
      expect(accepted.status).toBe("accepted");
      events.length = 0;
      vi.advanceTimersByTime(2500);
      expect(events.filter((e) => e.channel === IPC_CHANNELS.EVENT_FILE_AUTO_SAVED)).toEqual([]);
      expect(fs.readFileSync(path.join(workspaceDir, "b.md"), "utf8")).toBe("B proposed\n");

      // 7. deleteEntry on active file cancels pending timer even while OS trash is in flight.
      controller.openFile("c.md");
      controller.updateBuffer("C dirty before trash\n");
      const deletePromise = controller.deleteEntry("c.md", "file", {
        allowDirtyOrProposals: true,
      });
      vi.advanceTimersByTime(2500);
      expect(fs.readFileSync(path.join(workspaceDir, "c.md"), "utf8")).toBe("C\n");
      resolveTrash!();
      const deleted = await deletePromise;
      expect(deleted.status).toBe("deleted");
      expect(trashPaths).toHaveLength(1);
      vi.advanceTimersByTime(2500);
      expect(fs.existsSync(path.join(workspaceDir, "c.md"))).toBe(false);

      // 8. dispose() cancels pending timer.
      controller.openFile("a.md");
      controller.updateBuffer("A dirty before dispose\n");
      await controller.dispose();
      vi.advanceTimersByTime(2500);
      expect(fs.readFileSync(path.join(workspaceDir, "a.md"), "utf8")).toBe("A manual\n");
    } finally {
      vi.useRealTimers();
    }
  });

  it("searchWorkspace returns empty without an active workspace and delegates with live buffer edits once opened", async () => {
    const { controller } = createController();

    expect(controller.searchWorkspace("hello")).toEqual({
      matches: [],
      truncated: false,
      totalFilesMatched: 0,
    });

    const dir = createWorkspaceDir({
      "notes.md": "Hello world\n",
      "other.md": "hello again\n",
    });
    await controller.openWorkspace(dir);

    controller.openFile("notes.md");
    controller.updateBuffer("Hello live edit\n");

    const insensitive = controller.searchWorkspace("hello");
    expect(insensitive.matches).toHaveLength(2);
    expect(insensitive.matches[0]?.snippet).toBe("Hello live edit");
    expect(insensitive.totalFilesMatched).toBe(2);

    const sensitive = controller.searchWorkspace("Hello", { caseSensitive: true });
    expect(sensitive.matches).toHaveLength(1);
    expect(sensitive.matches[0]?.path).toBe("notes.md");
  });

  it("persists and restores last open file per workspace across relaunch, workspace switch, openFolderPath, and removeWorkspace fallback", async () => {
    const base = createWorkspaceDir({});
    const registryFilePath = path.join(base, "workspaces.json");
    const defaultWorkspacesDir = path.join(base, "Saphren");
    const externalFolder = createWorkspaceDir({
      "ext-a.md": "# External A\n",
      "ext-b.md": "# External B\n",
    });

    const createRegisteredController = () =>
      createController({
        registry: new WorkspaceRegistry({ registryFilePath, defaultWorkspacesDir }),
      }).controller;

    const controller1 = createRegisteredController();
    const boot1 = await controller1.bootstrapWorkspace();
    const personalId = boot1.workspace!.id!;
    expect(boot1.openFile?.path).toBe(WELCOME_FILE_NAME);

    // Create and open a second file in Personal.
    fs.writeFileSync(path.join(boot1.workspace!.root, "journal.md"), "# Journal\n", "utf8");
    controller1.openFile("journal.md");

    // Open an external folder and select ext-b.md.
    const extSnap = await controller1.openFolderPath(externalFolder);
    const extId = extSnap.id!;
    expect(extSnap.openFile).toBeUndefined();
    controller1.openFile("ext-b.md");

    // Switch back to Personal: restores journal.md.
    const backToPersonal = await controller1.switchWorkspace(personalId);
    expect(backToPersonal.openFile?.path).toBe("journal.md");
    expect(controller1.getWorkspaceState()?.activeFile?.path).toBe("journal.md");

    // Re-opening the already-registered external folder via openFolderPath restores ext-b.md.
    const backToExt = await controller1.openFolderPath(externalFolder);
    expect(backToExt.id).toBe(extId);
    expect(backToExt.openFile?.path).toBe("ext-b.md");
    expect(controller1.getWorkspaceState()?.activeFile?.path).toBe("ext-b.md");

    // Simulate closing and reopening the app with a fresh AppController + WorkspaceRegistry.
    await controller1.dispose();
    const controller2 = createRegisteredController();
    const boot2 = await controller2.bootstrapWorkspace();
    expect(boot2.workspace?.id).toBe(extId);
    expect(boot2.openFile?.path).toBe("ext-b.md");
    expect(boot2.openFile?.content).toBe("# External B\n");
    expect(controller2.getWorkspaceState()?.activeFile?.path).toBe("ext-b.md");

    // Removing the active workspace falls back to Personal and restores journal.md.
    const removal = await controller2.removeWorkspace(extId);
    expect(removal.wasActive).toBe(true);
    expect(removal.activeWorkspace?.id).toBe(personalId);
    expect(removal.activeWorkspace?.openFile?.path).toBe("journal.md");
    expect(controller2.getWorkspaceState()?.activeFile?.path).toBe("journal.md");
  });

  it("tracks last open file through create, rename, folder rename, and move, and clears on close or delete", async () => {
    const base = createWorkspaceDir({});
    const registryFilePath = path.join(base, "workspaces.json");
    const defaultWorkspacesDir = path.join(base, "Saphren");

    const createRegisteredController = () =>
      createController({
        registry: new WorkspaceRegistry({ registryFilePath, defaultWorkspacesDir }),
        trashItem: async (targetPath) => {
          fs.rmSync(targetPath, { recursive: true, force: true });
        },
      }).controller;

    const controller1 = createRegisteredController();
    const boot1 = await controller1.bootstrapWorkspace();
    const personalId = boot1.workspace!.id!;

    // Creating a file remembers it.
    const created = controller1.createFile();
    expect(created.path).toBe("Untitled.md");

    // Renaming the active file updates lastOpenFile.
    const renamed = controller1.renameFile("draft.md");
    expect(renamed.buffer.path).toBe("draft.md");

    // Moving the active file into a folder updates lastOpenFile.
    const folder = controller1.createFolder();
    const moved = controller1.moveFile("draft.md", folder.path);
    expect(moved.newPath).toBe(`${folder.path}/draft.md`);

    // Renaming the parent folder updates lastOpenFile.
    const renamedFolder = controller1.renameFolder(folder.path, "Notes");
    expect(renamedFolder.activeFile?.path).toBe("Notes/draft.md");

    // Moving the parent folder into another folder updates lastOpenFile.
    const archive = controller1.createFolder();
    const movedFolder = controller1.moveFolder("Notes", archive.path);
    expect(movedFolder.activeFile?.path).toBe(`${archive.path}/Notes/draft.md`);

    // Relaunch restores the moved path.
    await controller1.dispose();
    const controller2 = createRegisteredController();
    const boot2 = await controller2.bootstrapWorkspace();
    expect(boot2.workspace?.id).toBe(personalId);
    expect(boot2.openFile?.path).toBe(`${archive.path}/Notes/draft.md`);

    // Explicitly closing the active file clears lastOpenFile so relaunch opens empty.
    controller2.closeFile();
    await controller2.dispose();
    const controller3 = createRegisteredController();
    const boot3 = await controller3.bootstrapWorkspace();
    expect(boot3.openFile).toBeNull();
    expect(controller3.getWorkspaceState()?.activeFile).toBeNull();

    // Deleting the active file clears lastOpenFile so relaunch opens empty.
    controller3.openFile(`${archive.path}/Notes/draft.md`);
    const deleted = await controller3.deleteEntry(`${archive.path}/Notes/draft.md`, "file");
    expect(deleted.status).toBe("deleted");
    await controller3.dispose();
    const controller4 = createRegisteredController();
    const boot4 = await controller4.bootstrapWorkspace();
    expect(boot4.openFile).toBeNull();
  });

  it("silently opens empty workspace and clears stale lastOpenFile when the remembered file was deleted externally", async () => {
    const base = createWorkspaceDir({});
    const registryFilePath = path.join(base, "workspaces.json");
    const defaultWorkspacesDir = path.join(base, "Saphren");

    const createRegisteredController = () =>
      createController({
        registry: new WorkspaceRegistry({ registryFilePath, defaultWorkspacesDir }),
      }).controller;

    const controller1 = createRegisteredController();
    const boot1 = await controller1.bootstrapWorkspace();
    const personalId = boot1.workspace!.id!;
    const tempFilePath = path.join(boot1.workspace!.root, "ephemeral.md");
    fs.writeFileSync(tempFilePath, "# Ephemeral\n", "utf8");
    controller1.openFile("ephemeral.md");
    await controller1.dispose();

    // Delete the remembered file outside Saphren before reopening.
    fs.rmSync(tempFilePath);

    const controller2 = createRegisteredController();
    const boot2 = await controller2.bootstrapWorkspace();
    expect(boot2.workspace?.id).toBe(personalId);
    expect(boot2.openFile).toBeNull();
    expect(boot2.notice).toBeNull();
    expect(controller2.getWorkspaceState()?.activeFile).toBeNull();

    // Verify stale lastOpenFile was cleared in workspaces.json.
    const persisted = JSON.parse(fs.readFileSync(registryFilePath, "utf8")) as {
      workspaces: Array<{ id: string; lastOpenFile?: string | null }>;
    };
    const personalEntry = persisted.workspaces.find((w) => w.id === personalId);
    expect(personalEntry?.lastOpenFile).toBeNull();
  });

  it("persists accepted MCP proposals per workspace, broadcasts summaries, serves full diffs, and cleans up on removeWorkspace", async () => {
    const base = createWorkspaceDir({});
    const historyDir = path.join(base, "proposal-history");
    const registryFilePath = path.join(base, "workspaces.json");
    const defaultWorkspacesDir = path.join(base, "Saphren");
    const folderA = createWorkspaceDir({ "notes.md": "line 1\n", "todo.md": "- [ ] item\n" });
    const folderB = createWorkspaceDir({ "other.md": "hello\n" });

    const historyStore = new ProposalHistoryStore({ historyDir });
    const registry = new WorkspaceRegistry({ registryFilePath, defaultWorkspacesDir });
    const { controller, events } = createController({
      registry,
      proposalHistoryStore: historyStore,
      trashItem: async (targetPath) => {
        fs.rmSync(targetPath, { recursive: true, force: true });
      },
    });

    const snapA = await controller.openFolderPath(folderA);
    const mcpStatus = await controller.startMcp();
    const conn = await connectMcpClient(mcpStatus, { name: "claude-code", version: "1.4.0" });
    clients.push(conn);

    // 1. Single accept records history and pushes lightweight summaries.
    const editProposal = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: {
          path: "notes.md",
          newContent: "line 1\nline 2\n",
          reason: "Append line 2",
        },
      }),
    );

    events.length = 0;
    const accepted = await controller.acceptProposal(editProposal.id);
    expect(accepted.status).toBe("accepted");

    const historyEvent = events.find(
      (e) => e.channel === IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED,
    );
    expect(historyEvent).toBeDefined();
    const summaries = historyEvent!.payload as ProposalHistorySummary[];
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      proposalId: editProposal.id,
      kind: "edit",
      path: "notes.md",
      source: "mcp",
      actor: { name: "claude-code", version: "1.4.0" },
      reason: "Append line 2",
      forceOverwritten: false,
      addedLines: 1,
      removedLines: 0,
    });
    expect(summaries[0]).not.toHaveProperty("beforeContent");
    expect(summaries[0]).not.toHaveProperty("afterContent");
    expect(summaries[0]).not.toHaveProperty("diffLines");

    const fullEntry = controller.getProposalHistoryEntry(summaries[0]!.id);
    expect(fullEntry?.beforeContent).toBe("line 1\n");
    expect(fullEntry?.afterContent).toBe("line 1\nline 2\n");
    expect(fullEntry?.diffLines).toEqual([
      { type: "context", value: "line 1" },
      { type: "added", value: "line 2" },
    ]);

    // 2. Rejected proposal does not enter history.
    const rejectedProposal = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: { path: "todo.md", newContent: "nope\n", reason: "Reject me" },
      }),
    );
    controller.rejectProposal(rejectedProposal.id);
    expect(controller.listProposalHistory()).toHaveLength(1);

    // 3. Accept all records batch entries with shared batchId and path filter works.
    await conn.client.callTool({
      name: "propose_edit",
      arguments: { path: "todo.md", newContent: "- [x] item\n", reason: "Check item" },
    });
    await conn.client.callTool({
      name: "propose_create_file",
      arguments: { path: "new.md", content: "# New\n", reason: "Create note" },
    });
    const batchResult = await controller.acceptAllProposals();
    expect(batchResult.accepted).toHaveLength(2);
    const afterBatch = controller.listProposalHistory();
    expect(afterBatch).toHaveLength(3);
    expect(afterBatch[0]?.batchId).toBeTruthy();
    expect(afterBatch[0]?.batchId).toBe(afterBatch[1]?.batchId);
    expect(controller.listProposalHistory({ path: "notes.md" })).toHaveLength(1);

    // 4. Move and delete proposals also persist actor attribution, previousPath, and beforeContent.
    const moveProposal = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_move",
        arguments: { from: "new.md", to: "archive/new.md", reason: "Archive note" },
      }),
    );
    expect((await controller.acceptProposal(moveProposal.id)).status).toBe("accepted");
    const afterMove = controller.listProposalHistory();
    expect(afterMove[0]).toMatchObject({
      kind: "move",
      path: "archive/new.md",
      previousPath: "new.md",
      actor: { name: "claude-code", version: "1.4.0" },
    });

    const deleteProposal = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_delete",
        arguments: { path: "archive/new.md", reason: "Remove archived note" },
      }),
    );
    expect((await controller.acceptProposal(deleteProposal.id)).status).toBe("accepted");
    const afterDelete = controller.listProposalHistory();
    expect(afterDelete[0]).toMatchObject({
      kind: "delete",
      path: "archive/new.md",
      actor: { name: "claude-code", version: "1.4.0" },
      removedLines: 1,
    });
    const fullDelete = controller.getProposalHistoryEntry(afterDelete[0]!.id);
    expect(fullDelete?.beforeContent).toBe("# New\n");
    expect(fullDelete?.afterContent).toBeNull();
    expect(fullDelete?.diffLines).toEqual([{ type: "removed", value: "# New" }]);

    // 5. Switching workspaces isolates history; switching back restores it.
    const snapB = await controller.openFolderPath(folderB);
    expect(controller.listProposalHistory()).toEqual([]);

    await controller.switchWorkspace(snapA.id!);
    expect(controller.listProposalHistory()).toHaveLength(5);

    // 6. Clearing history empties store and broadcasts [].
    events.length = 0;
    controller.clearProposalHistory();
    expect(controller.listProposalHistory()).toEqual([]);
    expect(
      events.some(
        (e) =>
          e.channel === IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED &&
          Array.isArray(e.payload) &&
          e.payload.length === 0,
      ),
    ).toBe(true);

    // 7. Removing a workspace deletes its history JSON file on disk.
    await controller.switchWorkspace(snapB.id!);
    const editB = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: { path: "other.md", newContent: "hello world\n", reason: "Update B" },
      }),
    );
    await controller.acceptProposal(editB.id);
    const historyFileB = historyStore.getHistoryFilePath(folderB);
    expect(fs.existsSync(historyFileB)).toBe(true);

    await controller.removeWorkspace(snapB.id!);
    expect(fs.existsSync(historyFileB)).toBe(false);
  });

  it("treats proposal history write failures as non-fatal when accepting proposals", async () => {
    const workspaceDir = createWorkspaceDir({ "notes.md": "v1\n" });
    const historyErrors: Error[] = [];
    const failingStore = new ProposalHistoryStore({
      historyDir: path.join(workspaceDir, "unused"),
    });
    vi.spyOn(failingStore, "append").mockImplementation(() => {
      throw new Error("Simulated disk full");
    });

    const { controller } = createController({
      proposalHistoryStore: failingStore,
      onHistoryError: (err) => historyErrors.push(err),
    });

    await controller.openWorkspace(workspaceDir);
    const state = controller.getWorkspaceState()!;
    const prop = state.proposeEdit("notes.md", "v2\n", "Update to v2");

    const result = await controller.acceptProposal(prop.id);
    expect(result.status).toBe("accepted");
    expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("v2\n");
    expect(historyErrors).toHaveLength(1);
    expect(historyErrors[0]?.message).toContain("Simulated disk full");
  });

  it("auto-flushes dirty buffers, moves files/folders with mkdir -p, updates lastOpenFile, and routes deletes to OS Trash", async () => {
    const base = createWorkspaceDir({});
    const registryFilePath = path.join(base, "workspaces.json");
    const defaultWorkspacesDir = path.join(base, "Saphren");
    const workspaceDir = createWorkspaceDir({
      "drafts/note.md": "# Draft\n",
      "scratch.md": "# Scratch\n",
      "other.md": "# Other\n",
    });

    const trashedPaths: string[] = [];
    const { controller, events } = createController({
      registry: new WorkspaceRegistry({ registryFilePath, defaultWorkspacesDir }),
      trashItem: async (targetPath) => {
        trashedPaths.push(targetPath);
        fs.rmSync(targetPath, { recursive: true, force: true });
      },
    });

    const snap = await controller.openFolderPath(workspaceDir);
    const wsId = snap.id!;

    // 1. Accepting a move on a dirty active file auto-flushes edits first, creates missing parents,
    // updates activeFile.path and persisted lastOpenFile, and emits tree-updated.
    controller.openFile("drafts/note.md");
    controller.updateBuffer("# Draft with unsaved edits\n");
    const state = controller.getWorkspaceState()!;
    const fileMove = state.proposeMove("drafts/note.md", "projects/q2/note.md", "Move to projects");

    events.length = 0;
    const moveRes = await controller.acceptProposal(fileMove.id);
    expect(moveRes.status).toBe("accepted");
    if (moveRes.status === "accepted") {
      expect(moveRes.targetPath).toBe("projects/q2/note.md");
      expect(moveRes.openFile?.path).toBe("projects/q2/note.md");
      expect(moveRes.openFile?.isDirty).toBe(false);
    }
    expect(fs.existsSync(path.join(workspaceDir, "drafts/note.md"))).toBe(false);
    expect(fs.readFileSync(path.join(workspaceDir, "projects/q2/note.md"), "utf8")).toBe(
      "# Draft with unsaved edits\n",
    );
    expect(events.some((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED)).toBe(true);

    const readPersistedLastOpen = (): string | null | undefined => {
      const persisted = JSON.parse(fs.readFileSync(registryFilePath, "utf8")) as {
        workspaces: Array<{ id: string; lastOpenFile?: string | null }>;
      };
      return persisted.workspaces.find((w) => w.id === wsId)?.lastOpenFile;
    };
    expect(readPersistedLastOpen()).toBe("projects/q2/note.md");

    // 2. Accepting a folder move remaps the open file inside it and updates lastOpenFile.
    const folderMove = state.proposeMove("projects", "archive/projects", "Archive projects");
    const folderMoveRes = await controller.acceptProposal(folderMove.id);
    expect(folderMoveRes.status).toBe("accepted");
    expect(state.activeFile?.path).toBe("archive/projects/q2/note.md");
    expect(readPersistedLastOpen()).toBe("archive/projects/q2/note.md");

    // 3. Batch acceptAllProposals accepts edits & moves while skipping deletes (never calls trashItem).
    const pendingEdit = state.proposeEdit("other.md", "# Other updated\n", "Edit");
    const pendingDel = state.proposeDelete("scratch.md", "Delete scratch");
    const batch = await controller.acceptAllProposals();
    expect(batch.accepted.map((a) => a.id)).toEqual([pendingEdit.id]);
    expect(batch.skippedDeletes?.map((d) => d.id)).toEqual([pendingDel.id]);
    expect(trashedPaths).toHaveLength(0);
    expect(fs.existsSync(path.join(workspaceDir, "scratch.md"))).toBe(true);

    // 4. Accepting a folder delete containing the active file sends to OS Trash, closes active file,
    // clears lastOpenFile, and emits tree-updated.
    const folderDel = state.proposeDelete("archive", "Trash archive");
    expect(folderDel.deleteSummary).toEqual({ fileCount: 1, folderCount: 2 });
    events.length = 0;
    const delRes = await controller.acceptProposal(folderDel.id);
    expect(delRes).toEqual({
      status: "accepted",
      id: folderDel.id,
      kind: "delete",
      path: "archive",
      entryKind: "folder",
      openFile: null,
      closedActiveFile: true,
    });
    expect(trashedPaths).toHaveLength(1);
    expect(trashedPaths[0]).toBe(path.join(state.root, "archive"));
    expect(state.activeFile).toBeNull();
    expect(readPersistedLastOpen()).toBeNull();
    expect(events.some((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED)).toBe(true);
  });

  it("cancels pending auto-save timer before trashing an active dirty file on acceptProposal(delete)", async () => {
    vi.useFakeTimers();
    try {
      const workspaceDir = createWorkspaceDir({
        "active.md": "# Original\n",
      });

      let resolveTrash: (() => void) | null = null;
      const trashedPaths: string[] = [];
      const { controller } = createController({
        autoSaveDelayMs: 2000,
        trashItem: async (targetPath) => {
          trashedPaths.push(targetPath);
          await new Promise<void>((resolve) => {
            resolveTrash = resolve;
          });
          fs.rmSync(targetPath, { force: true });
        },
      });
      await controller.openWorkspace(workspaceDir);

      controller.openFile("active.md");
      controller.updateBuffer("# Dirty text that must not recreate file\n");

      const delProp = controller.getWorkspaceState()!.proposeDelete("active.md", "Trash note");
      const acceptPromise = controller.acceptProposal(delProp.id);

      // Advance past auto-save timer while OS trash is in flight: file must NOT be rewritten.
      vi.advanceTimersByTime(2500);
      expect(fs.readFileSync(path.join(workspaceDir, "active.md"), "utf8")).toBe("# Original\n");

      resolveTrash!();
      const accepted = await acceptPromise;
      expect(accepted.status).toBe("accepted");
      expect(trashedPaths).toHaveLength(1);

      // Advance again after trash completes: file must NOT be recreated.
      vi.advanceTimersByTime(2500);
      expect(fs.existsSync(path.join(workspaceDir, "active.md"))).toBe(false);
      expect(controller.getWorkspaceState()?.activeFile).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reverts accepted edit, create_file, create_folder, move, and delete history entries via AppController", async () => {
    const base = createWorkspaceDir({});
    const historyDir = path.join(base, "proposal-history");
    const registryFilePath = path.join(base, "workspaces.json");
    const defaultWorkspacesDir = path.join(base, "Saphren");
    const workspaceDir = createWorkspaceDir({
      "notes.md": "v1\n",
      "remove.md": "bye\n",
      "docs/guide.md": "# Guide\n",
    });

    const trashedPaths: string[] = [];
    const historyStore = new ProposalHistoryStore({ historyDir });
    const registry = new WorkspaceRegistry({ registryFilePath, defaultWorkspacesDir });
    const { controller, events } = createController({
      registry,
      proposalHistoryStore: historyStore,
      trashItem: async (targetPath) => {
        trashedPaths.push(targetPath);
        fs.rmSync(targetPath, { recursive: true, force: true });
      },
    });

    await controller.openFolderPath(workspaceDir);
    const mcpStatus = await controller.startMcp();
    const conn = await connectMcpClient(mcpStatus, { name: "claude-code", version: "1.4.0" });
    clients.push(conn);

    // 1. Revert accepted edit: updates disk + active buffer, marks revertedAt, blocks second revert.
    controller.openFile("notes.md");
    const editProp = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_edit",
        arguments: { path: "notes.md", newContent: "v2\n", reason: "Update notes" },
      }),
    );
    await controller.acceptProposal(editProp.id);
    const editHistId = controller.listProposalHistory()[0]!.id;

    // Modify buffer first to verify hash_mismatch conflict, then force: true succeeds.
    controller.updateBuffer("v3 user edit\n");
    const editConflict = await controller.revertProposalHistory(editHistId);
    expect(editConflict).toMatchObject({
      status: "conflict",
      conflictReason: "hash_mismatch",
      canForceRevert: true,
    });

    events.length = 0;
    const revertedEdit = await controller.revertProposalHistory(editHistId, { force: true });
    expect(revertedEdit.status).toBe("reverted");
    expect(fs.readFileSync(path.join(workspaceDir, "notes.md"), "utf8")).toBe("v1\n");
    expect(controller.getWorkspaceState()?.activeFile?.content).toBe("v1\n");
    expect(controller.listProposalHistory()[0]).toMatchObject({
      id: editHistId,
      canRevert: false,
    });
    expect(controller.listProposalHistory()[0]?.revertedAt).toBeTruthy();
    expect(events.some((e) => e.channel === IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED)).toBe(true);
    expect(await controller.revertProposalHistory(editHistId)).toMatchObject({
      status: "conflict",
      conflictReason: "already_reverted",
    });

    // 2. Revert accepted create_file: closes active file if open, trashes file, updates tree.
    const createFileProp = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_create_file",
        arguments: { path: "created.md", content: "# Created\n", reason: "Create note" },
      }),
    );
    await controller.acceptProposal(createFileProp.id);
    const createFileHistId = controller.listProposalHistory()[0]!.id;
    controller.openFile("created.md");

    events.length = 0;
    const revertedCreateFile = await controller.revertProposalHistory(createFileHistId);
    expect(revertedCreateFile).toMatchObject({
      status: "reverted",
      kind: "create_file",
      path: "created.md",
      closedActiveFile: true,
    });
    expect(fs.existsSync(path.join(workspaceDir, "created.md"))).toBe(false);
    expect(controller.getWorkspaceState()?.activeFile).toBeNull();
    expect(trashedPaths).toContain(path.join(controller.getWorkspaceState()!.root, "created.md"));
    expect(events.some((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED)).toBe(true);

    // 3. Revert accepted create_folder: detects non-empty folder_not_empty and supports force: true.
    const createDirProp = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_create_folder",
        arguments: { path: "scratch-dir", reason: "Create folder" },
      }),
    );
    await controller.acceptProposal(createDirProp.id);
    const createDirHistId = controller.listProposalHistory()[0]!.id;
    fs.writeFileSync(path.join(workspaceDir, "scratch-dir/added.md"), "# Added\n");

    const dirConflict = await controller.revertProposalHistory(createDirHistId);
    expect(dirConflict).toMatchObject({
      status: "conflict",
      conflictReason: "folder_not_empty",
      canForceRevert: true,
      folderSummary: { fileCount: 1, folderCount: 0 },
    });
    const forcedDir = await controller.revertProposalHistory(createDirHistId, { force: true });
    expect(forcedDir.status).toBe("reverted");
    expect(fs.existsSync(path.join(workspaceDir, "scratch-dir"))).toBe(false);

    // 4. Revert accepted move (folder): moves back to previousPath and updates active file.
    controller.openFile("docs/guide.md");
    const moveProp = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_move",
        arguments: { from: "docs", to: "archive/docs", reason: "Archive docs" },
      }),
    );
    await controller.acceptProposal(moveProp.id);
    expect(controller.getWorkspaceState()?.activeFile?.path).toBe("archive/docs/guide.md");
    const moveHistId = controller.listProposalHistory()[0]!.id;

    const revertedMove = await controller.revertProposalHistory(moveHistId);
    expect(revertedMove).toMatchObject({
      status: "reverted",
      kind: "move",
      path: "archive/docs",
      restoredPath: "docs",
      entryKind: "folder",
    });
    expect(controller.getWorkspaceState()?.activeFile?.path).toBe("docs/guide.md");
    expect(fs.existsSync(path.join(workspaceDir, "docs/guide.md"))).toBe(true);

    // 5. Revert accepted delete (file): restores deleted content and emits tree-updated.
    const delProp = parseToolJson<{ id: string }>(
      await conn.client.callTool({
        name: "propose_delete",
        arguments: { path: "remove.md", reason: "Delete note" },
      }),
    );
    await controller.acceptProposal(delProp.id);
    expect(fs.existsSync(path.join(workspaceDir, "remove.md"))).toBe(false);
    const delHistId = controller.listProposalHistory()[0]!.id;

    events.length = 0;
    const revertedDel = await controller.revertProposalHistory(delHistId);
    expect(revertedDel).toMatchObject({
      status: "reverted",
      kind: "delete",
      path: "remove.md",
      entryKind: "file",
    });
    expect(fs.readFileSync(path.join(workspaceDir, "remove.md"), "utf8")).toBe("bye\n");
    expect(events.some((e) => e.channel === IPC_CHANNELS.EVENT_TREE_UPDATED)).toBe(true);
  });
});
