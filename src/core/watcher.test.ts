import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hashContent,
  WorkspaceState,
  WorkspaceWatcher,
  type OpenFileBuffer,
  type WorkspaceTreeUpdatedEvent,
  type WorkspaceWatcherEventMap,
} from "./index";

const tempDirs: string[] = [];
const activeWatchers: WorkspaceWatcher[] = [];

function makeTempDir(prefix = "saphren-watcher-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createWatcher(state: WorkspaceState, treeDebounceMs = 40): WorkspaceWatcher {
  const watcher = new WorkspaceWatcher(state, { treeDebounceMs });
  activeWatchers.push(watcher);
  return watcher;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForEvent<K extends keyof WorkspaceWatcherEventMap>(
  watcher: WorkspaceWatcher,
  event: K,
  timeoutMs = 3000,
): Promise<WorkspaceWatcherEventMap[K][0]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      watcher.off(event, listener as never);
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for '${String(event)}'`));
    }, timeoutMs);

    const listener = (payload: WorkspaceWatcherEventMap[K][0]): void => {
      clearTimeout(timer);
      resolve(payload);
    };

    watcher.once(event, listener as never);
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    }
    await delay(20);
  }
}

afterEach(async () => {
  while (activeWatchers.length > 0) {
    const watcher = activeWatchers.pop()!;
    await watcher.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("WorkspaceWatcher", () => {
  it("does not emit initial add events for existing files on start", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "existing.md"), "# Existing\n");
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/guide.md"), "# Guide\n");

    const state = WorkspaceState.open(dir);
    const watcher = createWatcher(state);

    const events: string[] = [];
    watcher.on("workspace:tree-updated", () => events.push("tree"));
    watcher.on("file:reloaded", () => events.push("reloaded"));
    watcher.on("file:external-conflict", () => events.push("conflict"));

    expect(watcher.isRunning).toBe(false);
    await watcher.start();
    expect(watcher.isRunning).toBe(true);

    await delay(200);
    expect(events).toEqual([]);
  });

  it("reloads a clean open file and emits file:reloaded on external edit", async () => {
    const dir = makeTempDir();
    const notePath = path.join(dir, "notes.md");
    fs.writeFileSync(notePath, "# Initial\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");

    const watcher = createWatcher(state);
    await watcher.start();

    const conflicts: OpenFileBuffer[] = [];
    watcher.on("file:external-conflict", (buf) => conflicts.push(buf));

    const reloadedPromise = waitForEvent(watcher, "file:reloaded");
    fs.writeFileSync(notePath, "# Updated externally\nSecond line\n");

    const reloaded = await reloadedPromise;
    expect(reloaded).toEqual({
      path: "notes.md",
      kind: "markdown",
      content: "# Updated externally\nSecond line\n",
      contentHash: hashContent("# Updated externally\nSecond line\n"),
      diskHash: hashContent("# Updated externally\nSecond line\n"),
      isDirty: false,
      hasExternalConflict: false,
    });
    expect(state.activeFile).toEqual(reloaded);
    expect(conflicts).toEqual([]);
  });

  it("preserves local edits and emits file:external-conflict on external edit to a dirty open file", async () => {
    const dir = makeTempDir();
    const notePath = path.join(dir, "notes.md");
    fs.writeFileSync(notePath, "Original\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "Unsaved local edits\n");

    const watcher = createWatcher(state);
    await watcher.start();

    const reloaded: OpenFileBuffer[] = [];
    watcher.on("file:reloaded", (buf) => reloaded.push(buf));

    const conflictPromise = waitForEvent(watcher, "file:external-conflict");
    fs.writeFileSync(notePath, "External edit on disk\n");

    const conflicted = await conflictPromise;
    expect(conflicted.path).toBe("notes.md");
    expect(conflicted.content).toBe("Unsaved local edits\n");
    expect(conflicted.contentHash).toBe(hashContent("Unsaved local edits\n"));
    expect(conflicted.diskHash).toBe(hashContent("Original\n"));
    expect(conflicted.isDirty).toBe(true);
    expect(conflicted.hasExternalConflict).toBe(true);
    expect(state.activeFile).toEqual(conflicted);
    expect(reloaded).toEqual([]);
  });

  it("does not emit file:reloaded, file:external-conflict, or tree updates on Saphren's own saveActiveFile()", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "notes.md"), "v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");

    const watcher = createWatcher(state);
    await watcher.start();

    const events: string[] = [];
    watcher.on("file:reloaded", () => events.push("file:reloaded"));
    watcher.on("file:external-conflict", () => events.push("file:external-conflict"));
    watcher.on("workspace:tree-updated", () => events.push("workspace:tree-updated"));

    state.updateBuffer("notes.md", "v2 saved by Saphren\n");
    const saved = state.saveActiveFile();
    expect(saved.status).toBe("saved");

    await delay(300);
    expect(events).toEqual([]);
    expect(state.activeFile?.content).toBe("v2 saved by Saphren\n");
    expect(state.activeFile?.isDirty).toBe(false);
    expect(state.activeFile?.hasExternalConflict).toBe(false);
  });

  it("emits debounced workspace:tree-updated on adding or deleting .md files and ignores .txt, temp, .git, and node_modules files", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "notes.md"), "# Notes\n");
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules/pkg"), { recursive: true });

    const state = WorkspaceState.open(dir);
    const watcher = createWatcher(state, 50);
    await watcher.start();

    const treeEvents: WorkspaceTreeUpdatedEvent[] = [];
    watcher.on("workspace:tree-updated", (event) => treeEvents.push(event));

    // Ignored files must emit nothing.
    fs.writeFileSync(path.join(dir, "scratch.txt"), "plain text");
    fs.writeFileSync(path.join(dir, "notes.md.tmp"), "temp content");
    fs.writeFileSync(path.join(dir, ".notes.md.swp"), "vim swap");
    fs.writeFileSync(path.join(dir, ".saphren-tmp-999-0"), "atomic temp");
    fs.writeFileSync(path.join(dir, ".git/README.md"), "git internal");
    fs.writeFileSync(path.join(dir, "node_modules/pkg/README.md"), "dep readme");
    fs.unlinkSync(path.join(dir, "scratch.txt"));
    fs.unlinkSync(path.join(dir, "notes.md.tmp"));

    await delay(250);
    expect(treeEvents).toEqual([]);

    // Adding a burst of .md files coalesces into a debounced workspace:tree-updated event.
    const addedPromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.writeFileSync(path.join(dir, "alpha.md"), "# Alpha\n");
    fs.writeFileSync(path.join(dir, "beta.md"), "# Beta\n");

    const addedEvent = await addedPromise;
    expect(addedEvent.files).toContain("alpha.md");
    expect(addedEvent.files).toContain("beta.md");
    expect(addedEvent.files).toContain("notes.md");

    // Wait briefly to confirm burst coalesced cleanly, then delete a .md file.
    await delay(120);
    const countBeforeDelete = treeEvents.length;

    const deletedPromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.unlinkSync(path.join(dir, "alpha.md"));

    const deletedEvent = await deletedPromise;
    expect(treeEvents.length).toBeGreaterThan(countBeforeDelete);
    expect(deletedEvent.files).not.toContain("alpha.md");
    expect(deletedEvent.files).toContain("beta.md");
    expect(deletedEvent.files).toContain("notes.md");
  });

  it("clears openFile without conflict when a clean active file is deleted externally", async () => {
    const dir = makeTempDir();
    const notePath = path.join(dir, "notes.md");
    fs.writeFileSync(notePath, "# Clean\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");

    const watcher = createWatcher(state);
    await watcher.start();

    const conflicts: OpenFileBuffer[] = [];
    const reloads: OpenFileBuffer[] = [];
    watcher.on("file:external-conflict", (buf) => conflicts.push(buf));
    watcher.on("file:reloaded", (buf) => reloads.push(buf));

    const treePromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.unlinkSync(notePath);

    const treeEvent = await treePromise;
    await waitUntil(() => state.activeFile === null);

    expect(state.activeFile).toBeNull();
    expect(treeEvent.files).toEqual([]);
    expect(conflicts).toEqual([]);
    expect(reloads).toEqual([]);
  });

  it("emits file:external-conflict and workspace:tree-updated when a dirty active file is deleted externally", async () => {
    const dir = makeTempDir();
    const notePath = path.join(dir, "notes.md");
    fs.writeFileSync(notePath, "# Original\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "# Unsaved local work\n");

    const watcher = createWatcher(state);
    await watcher.start();

    const conflictPromise = waitForEvent(watcher, "file:external-conflict");
    const treePromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.unlinkSync(notePath);

    const [conflicted, treeEvent] = await Promise.all([conflictPromise, treePromise]);
    expect(conflicted.path).toBe("notes.md");
    expect(conflicted.content).toBe("# Unsaved local work\n");
    expect(conflicted.isDirty).toBe(true);
    expect(conflicted.hasExternalConflict).toBe(true);
    expect(state.activeFile).toEqual(conflicted);
    expect(treeEvent.files).toEqual([]);
  });

  it("ignores change events on non-active .md files", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "active.md"), "Active\n");
    const otherPath = path.join(dir, "other.md");
    fs.writeFileSync(otherPath, "Other\n");

    const state = WorkspaceState.open(dir);
    state.openFile("active.md");

    const watcher = createWatcher(state);
    await watcher.start();

    const events: string[] = [];
    watcher.on("file:reloaded", () => events.push("reloaded"));
    watcher.on("file:external-conflict", () => events.push("conflict"));
    watcher.on("workspace:tree-updated", () => events.push("tree"));

    fs.writeFileSync(otherPath, "Other modified externally\n");

    await delay(250);
    expect(events).toEqual([]);
    expect(state.activeFile?.content).toBe("Active\n");
  });

  it("supports idempotent start/stop, restarting, and emits nothing after stop()", async () => {
    const dir = makeTempDir();
    const notePath = path.join(dir, "notes.md");
    fs.writeFileSync(notePath, "v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");

    const watcher = createWatcher(state);
    await Promise.all([watcher.start(), watcher.start()]);
    expect(watcher.isRunning).toBe(true);

    await Promise.all([watcher.stop(), watcher.stop()]);
    expect(watcher.isRunning).toBe(false);

    const eventsAfterStop: string[] = [];
    watcher.on("file:reloaded", () => eventsAfterStop.push("reloaded"));
    watcher.on("workspace:tree-updated", () => eventsAfterStop.push("tree"));

    fs.writeFileSync(notePath, "v2 while stopped\n");
    fs.writeFileSync(path.join(dir, "added-while-stopped.md"), "# New\n");
    await delay(250);
    expect(eventsAfterStop).toEqual([]);

    // Restarting picks up subsequent changes cleanly.
    await watcher.start();
    expect(watcher.isRunning).toBe(true);

    const reloadedPromise = waitForEvent(watcher, "file:reloaded");
    fs.writeFileSync(notePath, "v3 after restart\n");
    const reloaded = await reloadedPromise;
    expect(reloaded.content).toBe("v3 after restart\n");
  });

  it("ignores symlinks escaping the workspace root", async () => {
    const dir = makeTempDir();
    const outsideDir = makeTempDir("saphren-outside-");
    const outsideFile = path.join(outsideDir, "secret.md");
    fs.writeFileSync(outsideFile, "outside v1\n");
    fs.symlinkSync(outsideFile, path.join(dir, "escape.md"));

    const state = WorkspaceState.open(dir);
    const watcher = createWatcher(state);
    await watcher.start();

    const events: string[] = [];
    watcher.on("workspace:tree-updated", () => events.push("tree"));
    watcher.on("file:reloaded", () => events.push("reloaded"));
    watcher.on("file:external-conflict", () => events.push("conflict"));

    fs.writeFileSync(outsideFile, "outside v2\n");
    await delay(250);
    expect(events).toEqual([]);
  });

  it("suppresses self-initiated rename events for clean, dirty, and case-only renames while still catching later external changes", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "notes.md"), "# Initial\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "# Unsaved local edit\n");

    const watcher = createWatcher(state, 30);
    await watcher.start();

    const conflicts: OpenFileBuffer[] = [];
    const reloads: OpenFileBuffer[] = [];
    const treeUpdates: WorkspaceTreeUpdatedEvent[] = [];
    watcher.on("file:external-conflict", (buf) => conflicts.push(buf));
    watcher.on("file:reloaded", (buf) => reloads.push(buf));
    watcher.on("workspace:tree-updated", (evt) => treeUpdates.push(evt));

    // Standard rename of a dirty file should not flag external conflict or close buffer.
    watcher.suppressRename("notes.md", "plan.md");
    state.renameActiveFile("plan.md");
    await delay(250);

    expect(conflicts).toEqual([]);
    expect(reloads).toEqual([]);
    expect(state.activeFile?.path).toBe("plan.md");
    expect(state.activeFile?.isDirty).toBe(true);
    expect(state.activeFile?.hasExternalConflict).toBe(false);

    // Case-only rename should also emit no spurious conflict or reload.
    watcher.suppressRename("plan.md", "Plan.md");
    state.renameActiveFile("Plan.md");
    await delay(250);

    expect(conflicts).toEqual([]);
    expect(reloads).toEqual([]);
    expect(treeUpdates).toEqual([]);
    expect(state.activeFile?.path).toBe("Plan.md");
    expect(state.activeFile?.hasExternalConflict).toBe(false);

    // A genuine external deletion immediately after a case-only rename MUST still be detected.
    const conflictPromise = waitForEvent(watcher, "file:external-conflict");
    const treeUpdatePromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.unlinkSync(path.join(dir, "Plan.md"));
    const [detectedConflict, detectedTree] = await Promise.all([
      conflictPromise,
      treeUpdatePromise,
    ]);
    expect(detectedConflict.path).toBe("Plan.md");
    expect(detectedConflict.hasExternalConflict).toBe(true);
    expect(detectedTree.files).toEqual([]);
  });

  it("emits workspace:tree-updated with folders on external folder creation/deletion and suppresses in-app folder renames", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Drafts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Drafts/note.md"), "# Note\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Drafts/note.md");
    state.updateBuffer("Drafts/note.md", "# Unsaved edit\n");

    const watcher = createWatcher(state, 30);
    await watcher.start();

    // External empty folder creation emits tree-updated with the new folder.
    const addDirEventPromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.mkdirSync(path.join(dir, "EmptyDir"));
    const addDirEvent = await addDirEventPromise;
    expect(addDirEvent.folders).toEqual(["Drafts", "EmptyDir"]);

    // External empty folder removal emits tree-updated without it.
    const rmDirEventPromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.rmdirSync(path.join(dir, "EmptyDir"));
    const rmDirEvent = await rmDirEventPromise;
    expect(rmDirEvent.folders).toEqual(["Drafts"]);

    // Suppressed in-app folder rename containing a dirty open file causes zero spurious conflicts.
    const conflicts: OpenFileBuffer[] = [];
    watcher.on("file:external-conflict", (buf) => conflicts.push(buf));
    watcher.suppressFolderRename("Drafts", "Projects");
    state.renameFolder("Drafts", "Projects");
    await delay(250);

    expect(conflicts).toEqual([]);
    expect(state.activeFile?.path).toBe("Projects/note.md");
    expect(state.activeFile?.isDirty).toBe(true);
    expect(state.activeFile?.hasExternalConflict).toBe(false);
  });

  it("suppresses in-app delete events for dirty files and folders so no spurious external conflict fires", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Docs/note.md"), "# Note\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Docs/note.md");
    state.updateBuffer("Docs/note.md", "# Unsaved edit\n");

    const watcher = createWatcher(state, 30);
    await watcher.start();

    const conflicts: OpenFileBuffer[] = [];
    const treeUpdates: WorkspaceTreeUpdatedEvent[] = [];
    watcher.on("file:external-conflict", (buf) => conflicts.push(buf));
    watcher.on("workspace:tree-updated", (evt) => treeUpdates.push(evt));

    watcher.suppressDelete("Docs", "folder");
    fs.rmSync(path.join(dir, "Docs"), { recursive: true, force: true });
    state.applyDeleted("Docs", "folder");
    await delay(250);

    expect(conflicts).toEqual([]);
    expect(treeUpdates).toEqual([]);
    expect(state.activeFile).toBeNull();
  });

  it("watches .excalidraw files for tree updates, reloads, and external conflicts while ignoring hidden/temp/outside board files", async () => {
    const dir = makeTempDir();
    const outsideDir = makeTempDir("saphren-outside-board-");
    const outsideBoard = path.join(outsideDir, "secret.excalidraw");
    const boardPath = path.join(dir, "diagram.excalidraw");
    const initialBoard = JSON.stringify({ type: "excalidraw", version: 2, elements: [] });

    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules/pkg"), { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.md"), "# Notes\n");
    fs.writeFileSync(boardPath, initialBoard);
    fs.writeFileSync(outsideBoard, initialBoard);
    if (process.platform !== "win32") {
      fs.symlinkSync(outsideBoard, path.join(dir, "escape.excalidraw"));
    }

    const state = WorkspaceState.open(dir);
    state.openFile("diagram.excalidraw");

    const watcher = createWatcher(state, 40);
    await watcher.start();

    const treeEvents: WorkspaceTreeUpdatedEvent[] = [];
    watcher.on("workspace:tree-updated", (event) => treeEvents.push(event));

    // Ignored board-like files must emit nothing.
    fs.writeFileSync(path.join(dir, "diagram.excalidraw.tmp"), "temp");
    fs.writeFileSync(path.join(dir, ".hidden.excalidraw"), initialBoard);
    fs.writeFileSync(path.join(dir, ".git/internal.excalidraw"), initialBoard);
    fs.writeFileSync(path.join(dir, "node_modules/pkg/dep.excalidraw"), initialBoard);
    fs.writeFileSync(outsideBoard, JSON.stringify({ type: "excalidraw", version: 2, elements: [1] }));

    await delay(220);
    expect(treeEvents).toEqual([]);

    // Adding an external .excalidraw file emits workspace:tree-updated with board fileNode kind.
    const addedPromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.writeFileSync(path.join(dir, "flow.excalidraw"), initialBoard);
    const addedEvent = await addedPromise;
    expect(addedEvent.files).toEqual(["diagram.excalidraw", "flow.excalidraw", "notes.md"]);
    expect(addedEvent.fileNodes).toEqual([
      { path: "diagram.excalidraw", kind: "board" },
      { path: "flow.excalidraw", kind: "board" },
      { path: "notes.md", kind: "markdown" },
    ]);

    // External edit to a clean open .excalidraw file reloads it.
    const reloadedPromise = waitForEvent(watcher, "file:reloaded");
    const updatedBoard = JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [{ id: "rect-1" }],
    });
    fs.writeFileSync(boardPath, updatedBoard);
    const reloaded = await reloadedPromise;
    expect(reloaded.path).toBe("diagram.excalidraw");
    expect(reloaded.content).toBe(updatedBoard);
    expect(reloaded.isDirty).toBe(false);

    // External edit to a dirty open .excalidraw file flags external conflict.
    const localBoard = JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [{ id: "local-edit" }],
    });
    state.updateBuffer("diagram.excalidraw", localBoard);
    const conflictPromise = waitForEvent(watcher, "file:external-conflict");
    fs.writeFileSync(
      boardPath,
      JSON.stringify({ type: "excalidraw", version: 2, elements: [{ id: "external-edit" }] }),
    );
    const conflicted = await conflictPromise;
    expect(conflicted.path).toBe("diagram.excalidraw");
    expect(conflicted.content).toBe(localBoard);
    expect(conflicted.hasExternalConflict).toBe(true);

    // Deleting an external .excalidraw file removes it from tree updates.
    const deletedPromise = waitForEvent(watcher, "workspace:tree-updated");
    fs.unlinkSync(path.join(dir, "flow.excalidraw"));
    const deletedEvent = await deletedPromise;
    expect(deletedEvent.fileNodes).toEqual([
      { path: "diagram.excalidraw", kind: "board" },
      { path: "notes.md", kind: "markdown" },
    ]);
  });
});
