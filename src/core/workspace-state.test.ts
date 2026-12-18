import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashContent, Workspace, WorkspaceError, WorkspaceState } from "./index";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "saphren-state-test-"));
  tempDirs.push(dir);
  return dir;
}

function expectErrorCode(fn: () => unknown, code: WorkspaceError["code"]): void {
  try {
    fn();
    expect.fail(`Expected WorkspaceError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(WorkspaceError);
    expect((err as WorkspaceError).code).toBe(code);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("WorkspaceState", () => {
  it("opens a note cleanly, tracks hash-derived dirty state, and clears dirty on undo", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "notes.md"), "# Initial\n");

    const state = WorkspaceState.open(dir);
    expect(state.activeFile).toBeNull();
    expect(state.root).toBe(fs.realpathSync(dir));

    const opened = state.openFile("./notes.md");
    const initialHash = hashContent("# Initial\n");
    expect(opened).toEqual({
      path: "notes.md",
      kind: "markdown",
      content: "# Initial\n",
      contentHash: initialHash,
      diskHash: initialHash,
      isDirty: false,
      hasExternalConflict: false,
    });

    // Edit makes buffer dirty without writing to disk.
    const edited = state.updateBuffer("notes.md", "# Initial\nUnsaved line\n");
    expect(edited.isDirty).toBe(true);
    expect(edited.contentHash).toBe(hashContent("# Initial\nUnsaved line\n"));
    expect(edited.diskHash).toBe(initialHash);
    expect(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).toBe("# Initial\n");

    // Reverting/undoing back to the exact disk text returns isDirty to false.
    const reverted = state.updateBuffer("notes.md", "# Initial\n");
    expect(reverted.isDirty).toBe(false);
    expect(reverted.contentHash).toBe(initialHash);
    expect(reverted.diskHash).toBe(initialHash);
  });

  it("guards against switching or closing a dirty buffer unless discardDirty is true", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "a.md"), "A");
    fs.writeFileSync(path.join(dir, "b.md"), "B");

    const state = WorkspaceState.open(dir);
    state.openFile("a.md");
    state.updateBuffer("a.md", "A edited");

    // Re-opening the same active file returns the live buffer untouched.
    const same = state.openFile("./a.md");
    expect(same.content).toBe("A edited");
    expect(same.isDirty).toBe(true);

    // Switching away or closing while dirty throws UnsavedChanges.
    expectErrorCode(() => state.openFile("b.md"), "UnsavedChanges");
    expectErrorCode(() => state.closeActiveFile(), "UnsavedChanges");
    expect(state.activeFile?.path).toBe("a.md");

    // Explicit discardDirty switches cleanly.
    const switched = state.openFile("b.md", { discardDirty: true });
    expect(switched.path).toBe("b.md");
    expect(switched.content).toBe("B");
    expect(switched.isDirty).toBe(false);

    // Closing a clean buffer succeeds; closing with nothing open is a no-op.
    state.closeActiveFile();
    expect(state.activeFile).toBeNull();
    state.closeActiveFile();

    // Closing a dirty buffer with discardDirty succeeds.
    state.openFile("b.md");
    state.updateBuffer("b.md", "B edited");
    state.closeActiveFile({ discardDirty: true });
    expect(state.activeFile).toBeNull();
  });

  it("validates active file state and sandbox paths on buffer updates and opens", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/a.md"), "A");
    fs.writeFileSync(path.join(dir, "docs/b.md"), "B");

    const state = WorkspaceState.open(dir);

    expectErrorCode(() => state.updateBuffer("docs/a.md", "nope"), "NoOpenFile");
    expectErrorCode(() => state.saveActiveFile(), "NoOpenFile");
    expectErrorCode(() => state.reloadActiveFile(), "NoOpenFile");

    state.openFile("docs/a.md");
    expectErrorCode(() => state.updateBuffer("docs/b.md", "wrong"), "ActiveFileMismatch");
    expectErrorCode(() => state.updateBuffer("../escape.md", "escape"), "PathOutsideRoot");
    expectErrorCode(() => state.openFile("../escape.md"), "PathOutsideRoot");

    // Failing to open a nonexistent file preserves the currently open buffer.
    expectErrorCode(() => state.openFile("docs/missing.md"), "NotFound");
    expect(state.activeFile?.path).toBe("docs/a.md");

    // Normalized relative path segments targeting the same file work.
    const updated = state.updateBuffer("docs/../docs/a.md", "A2");
    expect(updated.content).toBe("A2");
  });

  it("saves atomically, updates diskHash, and treats post-save sync as unchanged", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "notes.md"), "v1");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "v2");

    const result = state.saveActiveFile();
    expect(result.status).toBe("saved");
    if (result.status === "saved") {
      expect(result.buffer.content).toBe("v2");
      expect(result.buffer.isDirty).toBe(false);
      expect(result.buffer.hasExternalConflict).toBe(false);
      expect(result.buffer.diskHash).toBe(hashContent("v2"));
    }
    expect(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).toBe("v2");

    // Watcher echo after our own atomic save is treated as unchanged.
    const sync = state.syncActiveFileWithDisk();
    expect(sync.status).toBe("unchanged");
  });

  it("detects external disk divergence on saveActiveFile and resolves via force or reload", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "notes.md");
    fs.writeFileSync(filePath, "base");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "local edit");

    // External tool edits disk before user saves.
    fs.writeFileSync(filePath, "external edit");

    const conflictSave = state.saveActiveFile();
    expect(conflictSave.status).toBe("conflict");
    if (conflictSave.status === "conflict") {
      expect(conflictSave.diskHash).toBe(hashContent("external edit"));
      expect(conflictSave.buffer.hasExternalConflict).toBe(true);
      expect(conflictSave.buffer.isDirty).toBe(true);
      expect(conflictSave.buffer.content).toBe("local edit");
    }
    // Disk was NOT overwritten.
    expect(fs.readFileSync(filePath, "utf8")).toBe("external edit");

    // Even if the user undoes back to "base" while conflicted, buffer stays dirty & conflicted
    // because disk holds "external edit".
    const undone = state.updateBuffer("notes.md", "base");
    expect(undone.hasExternalConflict).toBe(true);
    expect(undone.isDirty).toBe(true);

    // Force save (Keep Local) writes local content and clears conflict.
    state.updateBuffer("notes.md", "kept local");
    const forced = state.saveActiveFile({ force: true });
    expect(forced.status).toBe("saved");
    if (forced.status === "saved") {
      expect(forced.buffer.isDirty).toBe(false);
      expect(forced.buffer.hasExternalConflict).toBe(false);
      expect(forced.buffer.diskHash).toBe(hashContent("kept local"));
    }
    expect(fs.readFileSync(filePath, "utf8")).toBe("kept local");

    // Now test Reload path on another conflict.
    state.updateBuffer("notes.md", "another local edit");
    fs.writeFileSync(filePath, "fresh external");
    const conflict2 = state.saveActiveFile();
    expect(conflict2.status).toBe("conflict");

    const reloaded = state.reloadActiveFile();
    expect(reloaded).toEqual({
      path: "notes.md",
      kind: "markdown",
      content: "fresh external",
      contentHash: hashContent("fresh external"),
      diskHash: hashContent("fresh external"),
      isDirty: false,
      hasExternalConflict: false,
    });
  });

  it("silently reloads clean buffers on external disk edit and flags conflicts on dirty buffers", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "notes.md");
    fs.writeFileSync(filePath, "v1");

    const state = WorkspaceState.open(dir);
    expect(state.syncActiveFileWithDisk()).toEqual({ status: "no_open_file" });

    state.openFile("notes.md");
    expect(state.syncActiveFileWithDisk().status).toBe("unchanged");

    // Clean + external edit => silently reloaded.
    fs.writeFileSync(filePath, "v2 external");
    const reloaded = state.syncActiveFileWithDisk();
    expect(reloaded.status).toBe("reloaded");
    if (reloaded.status === "reloaded") {
      expect(reloaded.buffer.content).toBe("v2 external");
      expect(reloaded.buffer.diskHash).toBe(hashContent("v2 external"));
      expect(reloaded.buffer.isDirty).toBe(false);
      expect(reloaded.buffer.hasExternalConflict).toBe(false);
    }

    // Dirty + external edit => conflict.
    state.updateBuffer("notes.md", "v3 local");
    fs.writeFileSync(filePath, "v3 external");
    const conflict = state.syncActiveFileWithDisk();
    expect(conflict.status).toBe("conflict");
    if (conflict.status === "conflict") {
      expect(conflict.diskHash).toBe(hashContent("v3 external"));
      expect(conflict.buffer.content).toBe("v3 local");
      expect(conflict.buffer.hasExternalConflict).toBe(true);
      expect(conflict.buffer.isDirty).toBe(true);
    }
  });

  it("handles external deletion: closes when clean, conflicts when dirty, and preserves buffer on reload NotFound", () => {
    const dir = makeTempDir();
    const cleanFile = path.join(dir, "clean.md");
    const dirtyFile = path.join(dir, "dirty.md");
    fs.writeFileSync(cleanFile, "clean content");
    fs.writeFileSync(dirtyFile, "dirty base");

    const state = WorkspaceState.open(dir);

    // Clean file deleted externally => closed cleanly.
    state.openFile("clean.md");
    fs.unlinkSync(cleanFile);
    expect(state.syncActiveFileWithDisk()).toEqual({ status: "deleted", path: "clean.md" });
    expect(state.activeFile).toBeNull();

    // Dirty file deleted externally => stays open in ExternalConflict with diskHash: null.
    state.openFile("dirty.md");
    state.updateBuffer("dirty.md", "important unsaved draft");
    fs.unlinkSync(dirtyFile);

    const syncConflict = state.syncActiveFileWithDisk();
    expect(syncConflict.status).toBe("conflict");
    if (syncConflict.status === "conflict") {
      expect(syncConflict.diskHash).toBeNull();
      expect(syncConflict.buffer.hasExternalConflict).toBe(true);
      expect(syncConflict.buffer.content).toBe("important unsaved draft");
    }

    // Non-forced save also reports conflict with diskHash: null without silently recreating.
    const saveConflict = state.saveActiveFile();
    expect(saveConflict.status).toBe("conflict");
    if (saveConflict.status === "conflict") {
      expect(saveConflict.diskHash).toBeNull();
    }
    expect(fs.existsSync(dirtyFile)).toBe(false);

    // reloadActiveFile() throws NotFound and preserves the dirty in-memory buffer intact.
    expectErrorCode(() => state.reloadActiveFile(), "NotFound");
    expect(state.activeFile).not.toBeNull();
    expect(state.activeFile?.content).toBe("important unsaved draft");
    expect(state.activeFile?.hasExternalConflict).toBe(true);

    // Live reads and searches still reflect the in-memory draft while open.
    expect(state.readFile("dirty.md")).toEqual({
      path: "dirty.md",
      content: "important unsaved draft",
      contentHash: hashContent("important unsaved draft"),
      isDirty: true,
    });
    expect(state.searchFiles("unsaved draft")).toEqual([
      { path: "dirty.md", line: 1, snippet: "important unsaved draft" },
    ]);

    // Keep Local via force save re-creates the file on disk and clears conflict.
    const saved = state.saveActiveFile({ force: true });
    expect(saved.status).toBe("saved");
    expect(fs.readFileSync(dirtyFile, "utf8")).toBe("important unsaved draft");
    expect(state.activeFile?.isDirty).toBe(false);
    expect(state.activeFile?.hasExternalConflict).toBe(false);
  });

  it("serves live unsaved buffer content in readFile, hashFile, and searchFiles", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "a.md"), "alpha disk line\nshared keyword");
    fs.writeFileSync(path.join(dir, "b.md"), "beta disk line\nshared keyword");

    const ws = Workspace.open(dir);
    const state = new WorkspaceState(ws);

    // Before opening, readFile reads from disk with isDirty: false.
    expect(state.readFile("a.md")).toEqual({
      path: "a.md",
      content: "alpha disk line\nshared keyword",
      contentHash: hashContent("alpha disk line\nshared keyword"),
      isDirty: false,
    });

    state.openFile("a.md");
    state.updateBuffer("a.md", "alpha LIVE buffer\nonly in memory");

    // readFile returns live buffer for active file, disk for others.
    expect(state.readFile("a.md")).toEqual({
      path: "a.md",
      content: "alpha LIVE buffer\nonly in memory",
      contentHash: hashContent("alpha LIVE buffer\nonly in memory"),
      isDirty: true,
    });
    expect(state.readFile("b.md")).toEqual({
      path: "b.md",
      content: "beta disk line\nshared keyword",
      contentHash: hashContent("beta disk line\nshared keyword"),
      isDirty: false,
    });

    // searchFiles finds text added only in memory and omits text removed from the live buffer.
    expect(state.searchFiles("live buffer")).toEqual([
      { path: "a.md", line: 1, snippet: "alpha LIVE buffer" },
    ]);
    expect(state.searchFiles("alpha disk line")).toEqual([]);
    expect(state.searchFiles("shared keyword")).toEqual([
      { path: "b.md", line: 2, snippet: "shared keyword" },
    ]);

    // Non-file and unsupported paths keep standard WorkspaceError semantics.
    fs.mkdirSync(path.join(dir, "folder"));
    fs.writeFileSync(path.join(dir, "plain.txt"), "text");
    expectErrorCode(() => state.readFile("folder"), "NotAFile");
    expectErrorCode(() => state.readFile("plain.txt"), "UnsupportedFileType");
    expectErrorCode(() => state.readFile("missing.md"), "NotFound");
  });

  it.skipIf(process.platform === "win32")(
    "matches internal symlink aliases to the active buffer and blocks escaping symlinks",
    () => {
      const outside = makeTempDir();
      fs.writeFileSync(path.join(outside, "secret.md"), "secret");

      const dir = makeTempDir();
      fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
      fs.writeFileSync(path.join(dir, "sub/real.md"), "original");
      fs.symlinkSync(path.join(dir, "sub/real.md"), path.join(dir, "alias.md"));
      fs.symlinkSync(path.join(outside, "secret.md"), path.join(dir, "escape.md"));

      const state = WorkspaceState.open(dir);

      expectErrorCode(() => state.openFile("escape.md"), "PathOutsideRoot");
      expectErrorCode(() => state.readFile("escape.md"), "PathOutsideRoot");

      state.openFile("sub/real.md");
      state.updateBuffer("alias.md", "edited via alias");

      // Both canonical path and alias reflect the live unsaved buffer.
      expect(state.readFile("sub/real.md").content).toBe("edited via alias");
      expect(state.readFile("alias.md")).toEqual({
        path: "alias.md",
        content: "edited via alias",
        contentHash: hashContent("edited via alias"),
        isDirty: true,
      });
      expect(state.openFile("alias.md").content).toBe("edited via alias");

      // Search reflects live buffer content under both listed paths.
      expect(state.searchFiles("edited via alias")).toEqual([
        { path: "alias.md", line: 1, snippet: "edited via alias" },
        { path: "sub/real.md", line: 1, snippet: "edited via alias" },
      ]);
    },
  );

  it("renames a clean or dirty active file without losing unsaved edits or writing them to disk", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/notes.md"), "disk v1\n");

    const state = WorkspaceState.open(dir);
    expectErrorCode(() => state.renameActiveFile("other.md"), "NoOpenFile");

    state.openFile("docs/notes.md");

    const cleanRename = state.renameActiveFile("plan.md");
    expect(cleanRename.changed).toBe(true);
    expect(cleanRename.oldPath).toBe("docs/notes.md");
    expect(cleanRename.newPath).toBe("docs/plan.md");
    expect(cleanRename.buffer.path).toBe("docs/plan.md");
    expect(cleanRename.buffer.isDirty).toBe(false);

    state.updateBuffer("docs/plan.md", "unsaved local draft\n");
    const dirtyRename = state.renameActiveFile("Plan.md");
    expect(dirtyRename.changed).toBe(true);
    expect(dirtyRename.oldPath).toBe("docs/plan.md");
    expect(dirtyRename.newPath).toBe("docs/Plan.md");
    expect(dirtyRename.buffer.path).toBe("docs/Plan.md");
    expect(dirtyRename.buffer.content).toBe("unsaved local draft\n");
    expect(dirtyRename.buffer.contentHash).toBe(hashContent("unsaved local draft\n"));
    expect(dirtyRename.buffer.diskHash).toBe(hashContent("disk v1\n"));
    expect(dirtyRename.buffer.isDirty).toBe(true);
    expect(fs.readFileSync(path.join(dir, "docs/Plan.md"), "utf8")).toBe("disk v1\n");

    expect(state.readFile("docs/Plan.md")).toEqual({
      path: "docs/Plan.md",
      content: "unsaved local draft\n",
      contentHash: hashContent("unsaved local draft\n"),
      isDirty: true,
    });
    expect(state.searchFiles("unsaved local")).toEqual([
      { path: "docs/Plan.md", line: 1, snippet: "unsaved local draft" },
    ]);

    const saved = state.saveActiveFile();
    expect(saved.status).toBe("saved");
    expect(saved.buffer.path).toBe("docs/Plan.md");
    expect(saved.buffer.isDirty).toBe(false);
    expect(fs.readFileSync(path.join(dir, "docs/Plan.md"), "utf8")).toBe("unsaved local draft\n");

    const noop = state.renameActiveFile("Plan.md");
    expect(noop.changed).toBe(false);
  });

  it("preserves external conflict state on rename and keeps dirty buffer if file was deleted externally", () => {
    const dir = makeTempDir();
    const notePath = path.join(dir, "notes.md");
    fs.writeFileSync(notePath, "v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "local dirty\n");

    fs.writeFileSync(notePath, "external v2\n");
    expect(state.syncActiveFileWithDisk().status).toBe("conflict");

    const renamed = state.renameActiveFile("renamed.md");
    expect(renamed.buffer.path).toBe("renamed.md");
    expect(renamed.buffer.hasExternalConflict).toBe(true);
    expect(renamed.buffer.isDirty).toBe(true);

    fs.unlinkSync(path.join(dir, "renamed.md"));
    expectErrorCode(() => state.renameActiveFile("still-missing.md"), "NotFound");
    expect(state.activeFile?.path).toBe("renamed.md");
    expect(state.activeFile?.content).toBe("local dirty\n");
  });

  it("creates untitled files and folders while respecting the dirty-buffer guard", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "existing.md"), "# Existing\n");

    const state = WorkspaceState.open(dir);
    state.openFile("existing.md");
    state.updateBuffer("existing.md", "# Dirty unsaved edit\n");

    const folder = state.createUntitledFolder();
    expect(folder.path).toBe("Untitled");
    expect(state.activeFile?.path).toBe("existing.md");
    expect(state.activeFile?.isDirty).toBe(true);

    expectErrorCode(() => state.createUntitledFile("Untitled"), "UnsavedChanges");
    expect(fs.readdirSync(path.join(dir, "Untitled"))).toEqual([]);

    const created = state.createUntitledFile("Untitled", { discardDirty: true });
    expect(created.path).toBe("Untitled/Untitled.md");
    expect(created.buffer.path).toBe("Untitled/Untitled.md");
    expect(created.buffer.content).toBe("");
    expect(created.buffer.isDirty).toBe(false);
    expect(state.activeFile).toEqual(created.buffer);
  });

  it("renames and moves files and folders while preserving dirty active buffers", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Drafts/Nested"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Target"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Drafts/Nested/spec.md"), "spec v1\n");
    fs.writeFileSync(path.join(dir, "other.md"), "other v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Drafts/Nested/spec.md");
    state.updateBuffer("Drafts/Nested/spec.md", "spec dirty\n");

    // Rename inactive file without disturbing dirty active file.
    const renamedInactive = state.renameFile("other.md", "renamed.md");
    expect(renamedInactive.changed).toBe(true);
    expect(renamedInactive.newPath).toBe("renamed.md");
    expect(renamedInactive.activeFile?.path).toBe("Drafts/Nested/spec.md");
    expect(renamedInactive.activeFile?.isDirty).toBe(true);

    // Rename folder remaps active buffer.
    const renamedFolder = state.renameFolder("Drafts", "Projects");
    expect(renamedFolder.changed).toBe(true);
    expect(renamedFolder.activeFile?.path).toBe("Projects/Nested/spec.md");
    expect(renamedFolder.activeFile?.content).toBe("spec dirty\n");
    expect(renamedFolder.activeFile?.isDirty).toBe(true);

    // Move folder into Target and back to root.
    const movedFolder = state.moveFolder("Projects", "Target");
    expect(movedFolder.changed).toBe(true);
    expect(movedFolder.newPath).toBe("Target/Projects");
    expect(movedFolder.activeFile?.path).toBe("Target/Projects/Nested/spec.md");

    const movedFile = state.moveFile("Target/Projects/Nested/spec.md", "");
    expect(movedFile.changed).toBe(true);
    expect(movedFile.newPath).toBe("spec.md");
    expect(movedFile.activeFile?.path).toBe("spec.md");
    expect(movedFile.activeFile?.content).toBe("spec dirty\n");
    expect(movedFile.activeFile?.isDirty).toBe(true);
  });

  it("inspects delete impact and clears active buffer on applyDeleted", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Docs/Sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Docs/Sub/active.md"), "v1\n");
    fs.writeFileSync(path.join(dir, "keep.md"), "keep v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Docs/Sub/active.md");
    state.updateBuffer("Docs/Sub/active.md", "dirty edit\n");

    const keepImpact = state.inspectDelete("keep.md", "file");
    expect(keepImpact.affectsActiveFile).toBe(false);
    expect(keepImpact.hasUnsavedChanges).toBe(false);

    const folderImpact = state.inspectDelete("Docs", "folder");
    expect(folderImpact.affectsActiveFile).toBe(true);
    expect(folderImpact.activeFilePath).toBe("Docs/Sub/active.md");
    expect(folderImpact.hasUnsavedChanges).toBe(true);

    fs.rmSync(path.join(dir, "Docs"), { recursive: true, force: true });
    const applied = state.applyDeleted("Docs", "folder", folderImpact.canonicalPath);
    expect(applied.closedActiveFile).toBe(true);
    expect(state.activeFile).toBeNull();
  });

  it("creates an untitled board with the Excalidraw template while enforcing the dirty-buffer guard", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Boards"), { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.md"), "# Notes\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "# Unsaved edit\n");

    // Must reject before touching disk when active file has unsaved changes.
    expectErrorCode(
      () => state.createUntitledFile("Boards", { kind: "board" }),
      "UnsavedChanges",
    );
    expect(fs.existsSync(path.join(dir, "Boards/Untitled.excalidraw"))).toBe(false);

    // Discarding dirty edits creates and opens the board cleanly with matching hashes.
    const created = state.createUntitledFile("Boards", { kind: "board", discardDirty: true });
    expect(created.path).toBe("Boards/Untitled.excalidraw");
    expect(created.buffer.path).toBe("Boards/Untitled.excalidraw");
    expect(created.buffer.kind).toBe("board");
    expect(state.activeFile?.kind).toBe("board");
    expect(created.buffer.isDirty).toBe(false);
    expect(created.buffer.hasExternalConflict).toBe(false);
    expect(created.buffer.contentHash).toBe(created.buffer.diskHash);
    expect(JSON.parse(created.buffer.content)).toEqual({
      type: "excalidraw",
      version: 2,
      source: "saphren",
      elements: [],
      appState: {
        gridSize: null,
      },
      files: {},
    });
    expect(state.syncActiveFileWithDisk().status).toBe("unchanged");

    const renamed = state.renameActiveFile("Architecture.excalidraw");
    expect(renamed.newPath).toBe("Boards/Architecture.excalidraw");
    expect(renamed.buffer.kind).toBe("board");
    expect(state.openFile("Boards/Architecture.excalidraw").kind).toBe("board");
  });

  it("searchWorkspace returns per-line ranges, supports case sensitivity, live unsaved buffers, and truncation", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, "alpha.md"), "Alpha and alpha on line 1\nSecond line\n");
    fs.writeFileSync(path.join(dir, "docs/beta.md"), "beta Alpha BETA\nalpha again\n");
    fs.writeFileSync(path.join(dir, "gamma.md"), Buffer.from([0xff, 0xfe, 0x00, 0x61]));
    fs.writeFileSync(
      path.join(dir, "board.excalidraw"),
      JSON.stringify({ type: "excalidraw", elements: [{ text: "alpha inside board json" }] }),
    );

    const state = WorkspaceState.open(dir);

    expect(state.searchWorkspace("")).toEqual({
      matches: [],
      truncated: false,
      totalFilesMatched: 0,
    });

    const insensitive = state.searchWorkspace("alpha");
    expect(insensitive).toEqual({
      matches: [
        {
          path: "alpha.md",
          line: 1,
          snippet: "Alpha and alpha on line 1",
          ranges: [
            { start: 0, end: 5 },
            { start: 10, end: 15 },
          ],
        },
        {
          path: "docs/beta.md",
          line: 1,
          snippet: "beta Alpha BETA",
          ranges: [{ start: 5, end: 10 }],
        },
        {
          path: "docs/beta.md",
          line: 2,
          snippet: "alpha again",
          ranges: [{ start: 0, end: 5 }],
        },
      ],
      truncated: false,
      totalFilesMatched: 2,
    });

    const sensitive = state.searchWorkspace("Alpha", { caseSensitive: true });
    expect(sensitive).toEqual({
      matches: [
        {
          path: "alpha.md",
          line: 1,
          snippet: "Alpha and alpha on line 1",
          ranges: [{ start: 0, end: 5 }],
        },
        {
          path: "docs/beta.md",
          line: 1,
          snippet: "beta Alpha BETA",
          ranges: [{ start: 5, end: 10 }],
        },
      ],
      truncated: false,
      totalFilesMatched: 2,
    });

    state.openFile("alpha.md");
    state.updateBuffer("alpha.md", "unsaved alpha line\nalpha two\n");
    fs.rmSync(path.join(dir, "alpha.md"));

    const liveResult = state.searchWorkspace("alpha");
    expect(liveResult.matches.map((m) => `${m.path}:${m.line}`)).toEqual([
      "alpha.md:1",
      "alpha.md:2",
      "docs/beta.md:1",
      "docs/beta.md:2",
    ]);
    expect(liveResult.totalFilesMatched).toBe(2);
    expect(liveResult.truncated).toBe(false);

    const capped = state.searchWorkspace("alpha", { maxMatches: 2 });
    expect(capped.matches).toHaveLength(2);
    expect(capped.truncated).toBe(true);
    expect(capped.totalFilesMatched).toBe(1);

    const exactCap = state.searchWorkspace("alpha", { maxMatches: 4 });
    expect(exactCap.matches).toHaveLength(4);
    expect(exactCap.truncated).toBe(false);
  });
});

describe("WorkspaceState direct agent writes and revert", () => {
  it("applies agent edits directly to disk, syncs active buffer, enforces expectedBaseHash, and records history", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    const filePath = path.join(dir, "docs/notes.md");
    fs.writeFileSync(filePath, "# Title\nOriginal line\n");
    fs.writeFileSync(path.join(dir, "plain.txt"), "not markdown");

    const state = WorkspaceState.open(dir);
    state.openFile("docs/notes.md");
    state.updateBuffer("docs/notes.md", "# Title\nUnsaved user edit\n");

    const liveHash = hashContent("# Title\nUnsaved user edit\n");
    const staleHash = hashContent("# Title\nOriginal line\n");

    // Stale expectedBaseHash rejects without modifying disk or active buffer.
    expectErrorCode(
      () =>
        state.applyAgentEdit("docs/notes.md", "# Clobbered\n", "Bad edit", {
          expectedBaseHash: staleHash,
        }),
      "StaleBaseHash",
    );
    expect(fs.readFileSync(filePath, "utf8")).toBe("# Title\nOriginal line\n");
    expect(state.activeFile?.content).toBe("# Title\nUnsaved user edit\n");
    expect(state.activeFile?.isDirty).toBe(true);

    // Matching expectedBaseHash writes directly to disk, syncs buffer, and returns history record.
    const applied = state.applyAgentEdit("docs/notes.md", "# Title\nRefined line\n", "Tighten copy", {
      expectedBaseHash: liveHash,
      origin: { source: "mcp", actor: { name: "claude-code", version: "1.2.3" } },
    });

    expect(applied.path).toBe("docs/notes.md");
    expect(applied.baseHash).toBe(liveHash);
    expect(applied.resultHash).toBe(hashContent("# Title\nRefined line\n"));
    expect(fs.readFileSync(filePath, "utf8")).toBe("# Title\nRefined line\n");
    expect(applied.openFile).toEqual({
      path: "docs/notes.md",
      kind: "markdown",
      content: "# Title\nRefined line\n",
      contentHash: applied.resultHash,
      diskHash: applied.resultHash,
      isDirty: false,
      hasExternalConflict: false,
    });
    expect(state.activeFile).toEqual(applied.openFile);
    expect(applied.historyRecord).toMatchObject({
      kind: "edit",
      path: "docs/notes.md",
      entryKind: "file",
      source: "mcp",
      actor: { name: "claude-code", version: "1.2.3" },
      reason: "Tighten copy",
      baseHash: liveHash,
      resultHash: applied.resultHash,
      beforeContent: "# Title\nUnsaved user edit\n",
      afterContent: "# Title\nRefined line\n",
      addedLines: 1,
      removedLines: 1,
      forceOverwritten: false,
    });

    // Sandbox and type validations still apply.
    expectErrorCode(() => state.applyAgentEdit("../escape.md", "x", "bad"), "PathOutsideRoot");
    expectErrorCode(() => state.applyAgentEdit("plain.txt", "x", "bad"), "UnsupportedFileType");
    expectErrorCode(() => state.applyAgentEdit("docs/missing.md", "x", "bad"), "NotFound");
    expectErrorCode(() => state.applyAgentEdit("docs", "x", "bad"), "UnsupportedFileType");
  });

  it("creates files and folders directly on disk with missing parent creation and sandbox guards", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "existing.md"), "# Existing\n");

    const state = WorkspaceState.open(dir);

    const createdFile = state.applyAgentCreateFile(
      "projects/q4/plan.md",
      "# Q4 Plan\nLine 2\n",
      "Draft Q4 plan",
      { origin: { source: "cli", actor: { name: "cursor" } } },
    );
    expect(createdFile.path).toBe("projects/q4/plan.md");
    expect(createdFile.resultHash).toBe(hashContent("# Q4 Plan\nLine 2\n"));
    expect(fs.readFileSync(path.join(dir, "projects/q4/plan.md"), "utf8")).toBe(
      "# Q4 Plan\nLine 2\n",
    );
    expect(createdFile.historyRecord).toMatchObject({
      kind: "create_file",
      path: "projects/q4/plan.md",
      source: "cli",
      beforeContent: null,
      afterContent: "# Q4 Plan\nLine 2\n",
      addedLines: 2,
      removedLines: 0,
      actor: { name: "cursor" },
    });

    const createdFolder = state.applyAgentCreateFolder("archive/2026/notes", "Create archive");
    expect(createdFolder.path).toBe("archive/2026/notes");
    expect(fs.statSync(path.join(dir, "archive/2026/notes")).isDirectory()).toBe(true);
    expect(createdFolder.historyRecord).toMatchObject({
      kind: "create_folder",
      path: "archive/2026/notes",
      beforeContent: null,
      afterContent: null,
      baseHash: null,
      resultHash: null,
    });

    expectErrorCode(
      () => state.applyAgentCreateFile("existing.md", "x", "dup"),
      "AlreadyExists",
    );
    expectErrorCode(
      () => state.applyAgentCreateFile("existing.md/child.md", "x", "under file"),
      "NotADirectory",
    );
    expectErrorCode(
      () => state.applyAgentCreateFile("../outside.md", "x", "escape"),
      "PathOutsideRoot",
    );
    expectErrorCode(
      () => state.applyAgentCreateFolder("archive/2026/notes", "dup dir"),
      "AlreadyExists",
    );
    expectErrorCode(
      () => state.applyAgentCreateFolder("existing.md/sub", "under file"),
      "NotADirectory",
    );
  });

  it("moves files and folders directly on disk, remaps active buffer, enforces hash and safety checks", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "drafts/nested"), { recursive: true });
    fs.writeFileSync(path.join(dir, "drafts/nested/plan.md"), "# Plan\n");
    fs.writeFileSync(path.join(dir, "other.md"), "# Other\n");

    const state = WorkspaceState.open(dir);
    state.openFile("drafts/nested/plan.md");

    // Stale expectedBaseHash rejects file move without moving on disk.
    expectErrorCode(
      () =>
        state.applyAgentMove("drafts/nested/plan.md", "moved.md", "Move", {
          expectedBaseHash: hashContent("wrong"),
        }),
      "StaleBaseHash",
    );
    expect(fs.existsSync(path.join(dir, "drafts/nested/plan.md"))).toBe(true);

    // Folder move creates missing parent folders and remaps open active file.
    const movedFolder = state.applyAgentMove("drafts", "archive/2026/drafts", "Archive drafts");
    expect(movedFolder).toMatchObject({
      from: "drafts",
      to: "archive/2026/drafts",
      entryKind: "folder",
    });
    expect(movedFolder.openFile?.path).toBe("archive/2026/drafts/nested/plan.md");
    expect(state.activeFile?.path).toBe("archive/2026/drafts/nested/plan.md");
    expect(movedFolder.historyRecord).toMatchObject({
      kind: "move",
      path: "archive/2026/drafts",
      previousPath: "drafts",
      entryKind: "folder",
    });

    // Guard rails: same path, folder into subfolder, non-.md file target, collision, escape.
    expectErrorCode(() => state.applyAgentMove("other.md", "other.md", "same"), "InvalidMove");
    expectErrorCode(
      () => state.applyAgentMove("archive", "archive/sub/archive", "cycle"),
      "InvalidMove",
    );
    expectErrorCode(
      () => state.applyAgentMove("other.md", "other.txt", "bad ext"),
      "UnsupportedFileType",
    );
    expectErrorCode(
      () => state.applyAgentMove("other.md", "archive/2026/drafts/nested/plan.md", "exists"),
      "AlreadyExists",
    );
    expectErrorCode(
      () => state.applyAgentMove("other.md", "../outside.md", "escape"),
      "PathOutsideRoot",
    );
  });

  it("prepares and completes agent deletes with hash checks, content capture, and folder counts", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "old-dir/sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "old-dir/a.md"), "A\n");
    fs.writeFileSync(path.join(dir, "old-dir/sub/b.md"), "B\n");
    fs.writeFileSync(path.join(dir, "trash.md"), "# Trash me\nLine 2\n");

    const state = WorkspaceState.open(dir);
    state.openFile("trash.md");

    // Stale hash blocks prepareAgentDelete.
    expectErrorCode(
      () => state.prepareAgentDelete("trash.md", { expectedBaseHash: hashContent("stale") }),
      "StaleBaseHash",
    );

    const preparedFile = state.prepareAgentDelete("trash.md", {
      expectedBaseHash: hashContent("# Trash me\nLine 2\n"),
    });
    expect(preparedFile.beforeContent).toBe("# Trash me\nLine 2\n");
    expect(preparedFile.impact.affectsActiveFile).toBe(true);

    fs.rmSync(path.join(dir, "trash.md"));
    const deletedFile = state.completeAgentDelete(preparedFile, "Remove obsolete note");
    expect(deletedFile.closedActiveFile).toBe(true);
    expect(state.activeFile).toBeNull();
    expect(deletedFile.historyRecord).toMatchObject({
      kind: "delete",
      path: "trash.md",
      entryKind: "file",
      beforeContent: "# Trash me\nLine 2\n",
      afterContent: null,
      removedLines: 2,
    });

    const preparedDir = state.prepareAgentDelete("old-dir");
    expect(preparedDir.beforeContent).toBeNull();
    expect(preparedDir.deleteSummary).toEqual({ fileCount: 2, folderCount: 1 });
    fs.rmSync(path.join(dir, "old-dir"), { recursive: true, force: true });
    const deletedDir = state.completeAgentDelete(preparedDir, "Clean up old dir");
    expect(deletedDir.deleteSummary).toEqual({ fileCount: 2, folderCount: 1 });
    expect(deletedDir.historyRecord).toMatchObject({
      kind: "delete",
      path: "old-dir",
      entryKind: "folder",
      beforeContent: null,
    });
  });

  it("reverts direct edit, move, and delete history records with conflict guards", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs/sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.md"), "v1\n");
    fs.writeFileSync(path.join(dir, "docs/sub/guide.md"), "# Guide\n");
    fs.writeFileSync(path.join(dir, "trash.md"), "# Trashed\n");

    const state = WorkspaceState.open(dir);

    // 1. Edit revert: updates disk and active buffer, detects hash_mismatch & already_reverted.
    state.openFile("notes.md");
    const { historyRecord: editRecord } = state.applyAgentEdit("notes.md", "v2\n", "Update notes");
    expect(state.activeFile?.content).toBe("v2\n");

    state.updateBuffer("notes.md", "user edited v3\n");
    const editConflict = state.revertHistoryRecord(editRecord);
    expect(editConflict).toMatchObject({
      status: "conflict",
      conflictReason: "hash_mismatch",
      canForceRevert: true,
    });

    state.updateBuffer("notes.md", "v2\n");
    const revertedEdit = state.revertHistoryRecord(editRecord);
    expect(revertedEdit.status).toBe("reverted");
    if (revertedEdit.status === "reverted") {
      expect(revertedEdit.openFile?.content).toBe("v1\n");
      expect(revertedEdit.openFile?.isDirty).toBe(false);
    }
    expect(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).toBe("v1\n");

    const alreadyReverted = state.revertHistoryRecord({
      ...editRecord,
      revertedAt: "2026-12-10T22:00:00.000Z",
    });
    expect(alreadyReverted).toMatchObject({
      status: "conflict",
      conflictReason: "already_reverted",
      canForceRevert: false,
    });

    // Deleted file can still be force-reverted back to beforeContent.
    state.closeActiveFile();
    fs.rmSync(path.join(dir, "notes.md"));
    const deletedRevertConflict = state.revertHistoryRecord(editRecord);
    expect(deletedRevertConflict).toMatchObject({
      status: "conflict",
      conflictReason: "hash_mismatch",
      currentHash: null,
      canForceRevert: true,
    });
    const forcedRestore = state.revertHistoryRecord(editRecord, { force: true });
    expect(forcedRestore.status).toBe("reverted");
    expect(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).toBe("v1\n");

    // 2. Move revert for folder moves back to previousPath and remaps active buffer.
    state.openFile("docs/sub/guide.md");
    const { historyRecord: moveRecord } = state.applyAgentMove(
      "docs",
      "archive/docs",
      "Archive docs",
    );
    expect(moveRecord.entryKind).toBe("folder");
    expect(moveRecord.previousPath).toBe("docs");

    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    expect(state.revertHistoryRecord(moveRecord)).toMatchObject({
      status: "conflict",
      conflictReason: "already_exists",
      canForceRevert: false,
    });
    fs.rmSync(path.join(dir, "docs"), { recursive: true, force: true });

    const revertedMove = state.revertHistoryRecord(moveRecord);
    expect(revertedMove).toMatchObject({
      status: "reverted",
      kind: "move",
      path: "archive/docs",
      restoredPath: "docs",
      entryKind: "folder",
    });
    expect(state.activeFile?.path).toBe("docs/sub/guide.md");
    expect(fs.existsSync(path.join(dir, "archive/docs"))).toBe(false);

    // 3. Delete revert restores file content and detects already_exists unless forced.
    const preparedDel = state.prepareAgentDelete("trash.md");
    fs.rmSync(path.join(dir, "trash.md"));
    const { historyRecord: delRecord } = state.completeAgentDelete(preparedDel, "Remove");
    expect(delRecord.entryKind).toBe("file");
    expect(delRecord.beforeContent).toBe("# Trashed\n");

    const restoredDel = state.revertHistoryRecord(delRecord);
    expect(restoredDel.status).toBe("reverted");
    expect(fs.readFileSync(path.join(dir, "trash.md"), "utf8")).toBe("# Trashed\n");

    fs.writeFileSync(path.join(dir, "trash.md"), "# User replacement\n");
    expect(state.revertHistoryRecord(delRecord)).toMatchObject({
      status: "conflict",
      conflictReason: "already_exists",
      canForceRevert: true,
    });
    expect(state.revertHistoryRecord(delRecord, { force: true }).status).toBe("reverted");
    expect(fs.readFileSync(path.join(dir, "trash.md"), "utf8")).toBe("# Trashed\n");

    // 4. Deleted folder record (beforeContent === null) returns unsupported.
    expect(
      state.revertHistoryRecord({
        id: "del-folder-hist",
        proposalId: "p-del-dir",
        kind: "delete",
        path: "old-dir",
        entryKind: "folder",
        source: "mcp",
        actor: { name: "claude-code" },
        reason: "Remove dir",
        proposedAt: "2026-12-10T21:00:00.000Z",
        acceptedAt: "2026-12-10T21:01:00.000Z",
        forceOverwritten: false,
        baseHash: null,
        resultHash: null,
        addedLines: 0,
        removedLines: 0,
        beforeContent: null,
        afterContent: null,
      }),
    ).toMatchObject({
      status: "conflict",
      conflictReason: "unsupported",
      canForceRevert: false,
    });
  });

  it("validates prepareTrashRevert for created files and folders across clean, modified, non-empty, and missing cases", () => {
    const dir = makeTempDir();
    const state = WorkspaceState.open(dir);

    const { historyRecord: fileRecord } = state.applyAgentCreateFile(
      "created.md",
      "# Created\n",
      "Create note",
    );
    expect(fileRecord.beforeContent).toBeNull();

    expect(state.prepareTrashRevert(fileRecord).status).toBe("ready");

    state.openFile("created.md");
    state.updateBuffer("created.md", "# Modified\n");
    expect(state.prepareTrashRevert(fileRecord)).toMatchObject({
      status: "conflict",
      conflict: { conflictReason: "hash_mismatch", canForceRevert: true },
    });
    expect(state.prepareTrashRevert(fileRecord, { force: true }).status).toBe("ready");

    fs.writeFileSync(path.join(dir, "created.md"), "# Disk changed\n");
    state.syncActiveFileWithDisk();
    expect(state.prepareTrashRevert(fileRecord, { force: true })).toMatchObject({
      status: "conflict",
      conflict: { conflictReason: "external_conflict", canForceRevert: false },
    });

    const { historyRecord: folderRecord } = state.applyAgentCreateFolder("new-dir", "Create dir");
    expect(state.prepareTrashRevert(folderRecord).status).toBe("ready");

    fs.writeFileSync(path.join(dir, "new-dir/added.md"), "# Added\n");
    expect(state.prepareTrashRevert(folderRecord)).toMatchObject({
      status: "conflict",
      conflict: {
        conflictReason: "folder_not_empty",
        canForceRevert: true,
        folderSummary: { fileCount: 1, folderCount: 0 },
      },
    });
    expect(state.prepareTrashRevert(folderRecord, { force: true }).status).toBe("ready");

    fs.rmSync(path.join(dir, "new-dir"), { recursive: true, force: true });
    expect(state.prepareTrashRevert(folderRecord)).toMatchObject({
      status: "conflict",
      conflict: { conflictReason: "source_missing", canForceRevert: false },
    });
  });
});
