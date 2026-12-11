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
});

describe("WorkspaceState proposals", () => {
  it("never modifies disk on proposeEdit and replaces an existing proposal for the same file", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    const filePath = path.join(dir, "docs/notes.md");
    fs.writeFileSync(filePath, "# Title\nOriginal line\n");

    const state = WorkspaceState.open(dir);
    expect(state.proposals.size).toBe(0);

    const first = state.proposeEdit(
      "./docs/notes.md",
      "# Title\nFirst draft\n",
      "Initial rewrite",
    );

    expect(first.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(first.path).toBe("docs/notes.md");
    expect(first.baseHash).toBe(hashContent("# Title\nOriginal line\n"));
    expect(first.proposedContent).toBe("# Title\nFirst draft\n");
    expect(first.reason).toBe("Initial rewrite");
    expect(first.diffLines).toEqual([
      { type: "context", value: "# Title" },
      { type: "removed", value: "Original line" },
      { type: "added", value: "First draft" },
    ]);
    expect(Number.isNaN(Date.parse(first.createdAt))).toBe(false);
    expect(state.proposals.size).toBe(1);
    expect(state.getProposal(first.id)).toEqual(first);
    expect(state.getProposalForPath("docs/notes.md")).toEqual(first);

    // Disk must remain completely untouched.
    expect(fs.readFileSync(filePath, "utf8")).toBe("# Title\nOriginal line\n");

    // A second proposal targeting the same file (even via a non-canonical relative path)
    // replaces the previous proposal.
    const second = state.proposeEdit(
      "docs/../docs/notes.md",
      "# Title\nSecond draft\n",
      "Refined rewrite",
    );

    expect(second.id).not.toBe(first.id);
    expect(second.path).toBe("docs/notes.md");
    expect(second.reason).toBe("Refined rewrite");
    expect(state.proposals.size).toBe(1);
    expect(state.getProposal(first.id)).toBeNull();
    expect(state.getProposal(second.id)).toEqual(second);
    expect(state.getProposalForPath("docs/notes.md")).toEqual(second);
    expect(fs.readFileSync(filePath, "utf8")).toBe("# Title\nOriginal line\n");

    // Sandbox and file-type validation still apply.
    fs.writeFileSync(path.join(dir, "plain.txt"), "hello");
    expectErrorCode(() => state.proposeEdit("../escape.md", "x", "bad"), "PathOutsideRoot");
    expectErrorCode(() => state.proposeEdit("plain.txt", "x", "bad"), "UnsupportedFileType");
    expectErrorCode(() => state.proposeEdit("docs/missing.md", "x", "bad"), "NotFound");
    expectErrorCode(() => state.proposeEdit("docs", "x", "bad"), "UnsupportedFileType");
  });

  it("computes baseHash and diffLines against the live unsaved buffer on a dirty open file", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "notes.md");
    fs.writeFileSync(filePath, "# Notes\nDisk line\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "# Notes\nLive unsaved line\n");

    const proposal = state.proposeEdit(
      "notes.md",
      "# Notes\nLive unsaved line\nAdded by agent\n",
      "Append agent summary",
    );

    expect(proposal.baseHash).toBe(hashContent("# Notes\nLive unsaved line\n"));
    expect(proposal.baseHash).not.toBe(hashContent("# Notes\nDisk line\n"));
    expect(proposal.diffLines).toEqual([
      { type: "context", value: "# Notes" },
      { type: "context", value: "Live unsaved line" },
      { type: "added", value: "Added by agent" },
    ]);
    // Disk still holds the original saved text and open buffer stays dirty.
    expect(fs.readFileSync(filePath, "utf8")).toBe("# Notes\nDisk line\n");
    expect(state.activeFile?.isDirty).toBe(true);
  });

  it("accepts a matching proposal, writes to disk, updates openFile, and clears isDirty", () => {
    const dir = makeTempDir();
    const openPath = path.join(dir, "open.md");
    const closedPath = path.join(dir, "closed.md");
    fs.writeFileSync(openPath, "disk v1\n");
    fs.writeFileSync(closedPath, "closed v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("open.md");
    state.updateBuffer("open.md", "unsaved v2\n");

    const openProposal = state.proposeEdit("open.md", "proposed v3\n", "Apply v3");
    const closedProposal = state.proposeEdit("closed.md", "closed v2\n", "Update closed");

    // Accepting a proposal for a non-open file writes disk and leaves the active file intact.
    const closedResult = state.acceptProposal(closedProposal.id);
    expect(closedResult).toEqual({
      status: "accepted",
      id: closedProposal.id,
      kind: "edit",
      path: "closed.md",
      openFile: null,
    });
    expect(fs.readFileSync(closedPath, "utf8")).toBe("closed v2\n");
    expect(state.getProposal(closedProposal.id)).toBeNull();
    expect(state.activeFile?.path).toBe("open.md");
    expect(state.activeFile?.isDirty).toBe(true);

    // Accepting the open file's proposal writes to disk, updates openFile, and clears isDirty.
    const openResult = state.acceptProposal(openProposal.id);
    const expectedHash = hashContent("proposed v3\n");
    expect(openResult).toEqual({
      status: "accepted",
      id: openProposal.id,
      kind: "edit",
      path: "open.md",
      openFile: {
        path: "open.md",
        content: "proposed v3\n",
        contentHash: expectedHash,
        diskHash: expectedHash,
        isDirty: false,
        hasExternalConflict: false,
      },
    });
    expect(fs.readFileSync(openPath, "utf8")).toBe("proposed v3\n");
    expect(state.activeFile).toEqual(openResult.status === "accepted" ? openResult.openFile : null);
    expect(state.proposals.size).toBe(0);
  });

  it("returns conflict when edited afterward and succeeds when accepted with force: true", () => {
    const dir = makeTempDir();
    const openPath = path.join(dir, "notes.md");
    const closedPath = path.join(dir, "other.md");
    fs.writeFileSync(openPath, "initial\n");
    fs.writeFileSync(closedPath, "other v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    const proposal = state.proposeEdit("notes.md", "agent version\n", "Rewrite note");

    // User edits the open file after the proposal arrived.
    state.updateBuffer("notes.md", "user newer edit\n");

    const conflict = state.acceptProposal(proposal.id);
    expect(conflict).toEqual({
      status: "conflict",
      proposal,
      currentHash: hashContent("user newer edit\n"),
      conflictReason: "hash_mismatch",
      canForceOverwrite: true,
    });
    // Proposal stays in the queue; disk and live buffer are untouched.
    expect(state.proposals.size).toBe(1);
    expect(state.getProposal(proposal.id)).toEqual(proposal);
    expect(fs.readFileSync(openPath, "utf8")).toBe("initial\n");
    expect(state.activeFile?.content).toBe("user newer edit\n");
    expect(state.activeFile?.isDirty).toBe(true);

    // Accepting with force: true overwrites disk, updates openFile cleanly, and removes proposal.
    const forced = state.acceptProposal(proposal.id, { force: true });
    const agentHash = hashContent("agent version\n");
    expect(forced).toEqual({
      status: "accepted",
      id: proposal.id,
      kind: "edit",
      path: "notes.md",
      openFile: {
        path: "notes.md",
        content: "agent version\n",
        contentHash: agentHash,
        diskHash: agentHash,
        isDirty: false,
        hasExternalConflict: false,
      },
    });
    expect(fs.readFileSync(openPath, "utf8")).toBe("agent version\n");
    expect(state.proposals.size).toBe(0);

    // External deletion of a closed file also triggers conflict with currentHash: null.
    const deletedProposal = state.proposeEdit("other.md", "recreated\n", "Update other");
    fs.unlinkSync(closedPath);
    const deletedConflict = state.acceptProposal(deletedProposal.id);
    expect(deletedConflict).toEqual({
      status: "conflict",
      proposal: deletedProposal,
      currentHash: null,
      conflictReason: "hash_mismatch",
      canForceOverwrite: true,
    });
    expect(state.getProposal(deletedProposal.id)).toEqual(deletedProposal);

    // Force-accepting recreates the file cleanly.
    const recreated = state.acceptProposal(deletedProposal.id, { force: true });
    expect(recreated.status).toBe("accepted");
    expect(fs.readFileSync(closedPath, "utf8")).toBe("recreated\n");
  });

  it("rejects a proposal without touching disk or openFile and errors on unknown IDs", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "notes.md");
    fs.writeFileSync(filePath, "saved\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "unsaved draft\n");

    const proposal = state.proposeEdit("notes.md", "agent edit\n", "Polish");
    const rejected = state.rejectProposal(proposal.id);

    expect(rejected).toEqual(proposal);
    expect(state.proposals.size).toBe(0);
    expect(state.getProposalForPath("notes.md")).toBeNull();
    expect(fs.readFileSync(filePath, "utf8")).toBe("saved\n");
    expect(state.activeFile?.content).toBe("unsaved draft\n");
    expect(state.activeFile?.isDirty).toBe(true);

    expectErrorCode(() => state.rejectProposal(proposal.id), "ProposalNotFound");
    expectErrorCode(() => state.acceptProposal("missing-id"), "ProposalNotFound");
  });

  it("applies clean proposals and keeps conflicted proposals queued in acceptAllProposals", () => {
    const dir = makeTempDir();
    const aPath = path.join(dir, "a.md");
    const bPath = path.join(dir, "b.md");
    const cPath = path.join(dir, "c.md");
    fs.writeFileSync(aPath, "A v1\n");
    fs.writeFileSync(bPath, "B v1\n");
    fs.writeFileSync(cPath, "C v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("a.md");

    const propA = state.proposeEdit("a.md", "A v2\n", "Update A");
    const propB = state.proposeEdit("b.md", "B v2\n", "Update B");
    const propC = state.proposeEdit("c.md", "C v2\n", "Update C");

    // Introduce a conflict only on b.md (on disk).
    fs.writeFileSync(bPath, "B edited externally\n");

    const batch = state.acceptAllProposals();

    expect(batch.accepted).toHaveLength(2);
    expect(batch.accepted.map((item) => item.path)).toEqual(["a.md", "c.md"]);
    expect(batch.accepted[0]?.id).toBe(propA.id);
    expect(batch.accepted[0]?.openFile?.content).toBe("A v2\n");
    expect(batch.accepted[0]?.openFile?.isDirty).toBe(false);
    expect(batch.accepted[1]?.id).toBe(propC.id);
    expect(batch.accepted[1]?.openFile).toBeNull();

    expect(batch.conflicted).toEqual([
      {
        status: "conflict",
        proposal: propB,
        currentHash: hashContent("B edited externally\n"),
        conflictReason: "hash_mismatch",
        canForceOverwrite: true,
      },
    ]);

    // Clean proposals were written to disk; conflicted file was NOT overwritten and stays queued.
    expect(fs.readFileSync(aPath, "utf8")).toBe("A v2\n");
    expect(fs.readFileSync(bPath, "utf8")).toBe("B edited externally\n");
    expect(fs.readFileSync(cPath, "utf8")).toBe("C v2\n");
    expect(state.activeFile?.content).toBe("A v2\n");
    expect(state.activeFile?.isDirty).toBe(false);

    expect(state.proposals.size).toBe(1);
    expect(state.listProposals()).toEqual([propB]);
  });

  it.skipIf(process.platform === "win32")(
    "enforces one proposal per canonical file across internal symlink aliases",
    () => {
      const dir = makeTempDir();
      fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
      fs.writeFileSync(path.join(dir, "sub/real.md"), "base\n");
      fs.symlinkSync(path.join(dir, "sub/real.md"), path.join(dir, "alias.md"));

      const state = WorkspaceState.open(dir);
      const p1 = state.proposeEdit("sub/real.md", "v1\n", "First");
      const p2 = state.proposeEdit("alias.md", "v2\n", "Second via alias");

      expect(state.proposals.size).toBe(1);
      expect(state.getProposal(p1.id)).toBeNull();
      expect(state.getProposal(p2.id)).toEqual(p2);
      expect(state.getProposalForPath("sub/real.md")).toEqual(p2);
    },
  );

  it("renames a clean or dirty active file without losing unsaved edits or writing them to disk", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/notes.md"), "disk v1\n");

    const state = WorkspaceState.open(dir);
    expectErrorCode(() => state.renameActiveFile("other.md"), "NoOpenFile");

    state.openFile("docs/notes.md");

    // Clean rename keeps isDirty false.
    const cleanRename = state.renameActiveFile("plan.md");
    expect(cleanRename.changed).toBe(true);
    expect(cleanRename.oldPath).toBe("docs/notes.md");
    expect(cleanRename.newPath).toBe("docs/plan.md");
    expect(cleanRename.buffer.path).toBe("docs/plan.md");
    expect(cleanRename.buffer.isDirty).toBe(false);
    expect(cleanRename.migratedProposal).toBeNull();

    // Dirty rename preserves unsaved buffer and does NOT flush unsaved edits to disk.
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

    // Live readFile and searchFiles immediately use the renamed path and unsaved content.
    expect(state.readFile("docs/Plan.md")).toEqual({
      path: "docs/Plan.md",
      content: "unsaved local draft\n",
      contentHash: hashContent("unsaved local draft\n"),
      isDirty: true,
    });
    expect(state.searchFiles("unsaved local")).toEqual([
      { path: "docs/Plan.md", line: 1, snippet: "unsaved local draft" },
    ]);

    // Saving afterwards writes to the renamed path cleanly with no conflict.
    const saved = state.saveActiveFile();
    expect(saved.status).toBe("saved");
    expect(saved.buffer.path).toBe("docs/Plan.md");
    expect(saved.buffer.isDirty).toBe(false);
    expect(fs.readFileSync(path.join(dir, "docs/Plan.md"), "utf8")).toBe("unsaved local draft\n");

    // Same-name rename is a no-op.
    const noop = state.renameActiveFile("Plan.md");
    expect(noop.changed).toBe(false);
  });

  it("migrates a pending proposal across rename and supports accept, replace, and reject on the new path", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "draft.md"), "line 1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("draft.md");

    const proposal = state.proposeEdit("draft.md", "line 1\nline 2\n", "Expand draft");

    const renamed = state.renameActiveFile("final.md");
    expect(renamed.changed).toBe(true);
    expect(renamed.migratedProposal).toEqual({
      ...proposal,
      path: "final.md",
    });

    expect(state.proposals.size).toBe(1);
    expect(state.getProposal(proposal.id)?.path).toBe("final.md");
    expect(state.getProposalForPath("final.md")?.id).toBe(proposal.id);
    expect(state.getProposalForPath("draft.md")).toBeNull();

    // A subsequent propose_edit on the new path replaces the migrated proposal (1 per file).
    const replacement = state.proposeEdit("final.md", "line 1\nline 2 revised\n", "Revise");
    expect(state.proposals.size).toBe(1);
    expect(state.getProposal(proposal.id)).toBeNull();
    expect(state.getProposalForPath("final.md")?.id).toBe(replacement.id);

    // Accepting the proposal writes to the renamed file and updates the active buffer.
    const accepted = state.acceptProposal(replacement.id);
    expect(accepted.status).toBe("accepted");
    if (accepted.status === "accepted") {
      expect(accepted.path).toBe("final.md");
      expect(accepted.openFile?.path).toBe("final.md");
      expect(accepted.openFile?.content).toBe("line 1\nline 2 revised\n");
    }
    expect(fs.readFileSync(path.join(dir, "final.md"), "utf8")).toBe("line 1\nline 2 revised\n");
    expect(fs.existsSync(path.join(dir, "draft.md"))).toBe(false);
  });

  it("preserves external conflict state on rename and keeps dirty buffer if file was deleted externally", () => {
    const dir = makeTempDir();
    const notePath = path.join(dir, "notes.md");
    fs.writeFileSync(notePath, "v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "local dirty\n");

    // External modification sets hasExternalConflict.
    fs.writeFileSync(notePath, "external v2\n");
    expect(state.syncActiveFileWithDisk().status).toBe("conflict");

    const renamed = state.renameActiveFile("renamed.md");
    expect(renamed.buffer.path).toBe("renamed.md");
    expect(renamed.buffer.hasExternalConflict).toBe(true);
    expect(renamed.buffer.isDirty).toBe(true);

    // If externally deleted on disk, rename fails with NotFound without losing the dirty buffer.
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

    // Creating a folder must not disturb the dirty active buffer.
    const folder = state.createUntitledFolder();
    expect(folder.path).toBe("Untitled");
    expect(state.activeFile?.path).toBe("existing.md");
    expect(state.activeFile?.isDirty).toBe(true);

    // Creating a file while active buffer is dirty throws UnsavedChanges without leaving an orphan file.
    expectErrorCode(() => state.createUntitledFile("Untitled"), "UnsavedChanges");
    expect(fs.readdirSync(path.join(dir, "Untitled"))).toEqual([]);

    // Passing discardDirty: true creates and opens the new clean empty file.
    const created = state.createUntitledFile("Untitled", { discardDirty: true });
    expect(created.path).toBe("Untitled/Untitled.md");
    expect(created.buffer.path).toBe("Untitled/Untitled.md");
    expect(created.buffer.content).toBe("");
    expect(created.buffer.isDirty).toBe(false);
    expect(state.activeFile).toEqual(created.buffer);
  });

  it("renames a folder, updating an open dirty active file and migrating pending proposals inside it", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Drafts/Nested"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Drafts/Nested/spec.md"), "v1\n");
    fs.writeFileSync(path.join(dir, "Drafts/other.md"), "other v1\n");
    fs.writeFileSync(path.join(dir, "root.md"), "root v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Drafts/Nested/spec.md");
    state.updateBuffer("Drafts/Nested/spec.md", "v1\nlocal edit\n");

    const pNested = state.proposeEdit("Drafts/Nested/spec.md", "v1\nlocal edit\nagent\n", "Edit 1");
    const pOther = state.proposeEdit("Drafts/other.md", "other v2\n", "Edit 2");
    const pRoot = state.proposeEdit("root.md", "root v2\n", "Edit 3");

    const renamed = state.renameFolder("Drafts", "Projects");
    expect(renamed.changed).toBe(true);
    expect(renamed.oldPath).toBe("Drafts");
    expect(renamed.newPath).toBe("Projects");
    expect(renamed.activeFile?.path).toBe("Projects/Nested/spec.md");
    expect(renamed.activeFile?.content).toBe("v1\nlocal edit\n");
    expect(renamed.activeFile?.isDirty).toBe(true);
    expect(renamed.migratedProposals.map((p) => p.path).sort()).toEqual([
      "Projects/Nested/spec.md",
      "Projects/other.md",
    ]);

    expect(state.getProposal(pNested.id)?.path).toBe("Projects/Nested/spec.md");
    expect(state.getProposal(pOther.id)?.path).toBe("Projects/other.md");
    expect(state.getProposal(pRoot.id)?.path).toBe("root.md");
    expect(state.getProposalForPath("Projects/Nested/spec.md")?.id).toBe(pNested.id);
    expect(state.getProposalForPath("Projects/other.md")?.id).toBe(pOther.id);

    // Accepting a migrated proposal writes cleanly to the renamed path.
    const accepted = state.acceptProposal(pOther.id);
    expect(accepted.status).toBe("accepted");
    expect(fs.readFileSync(path.join(dir, "Projects/other.md"), "utf8")).toBe("other v2\n");
  });

  it("moves active dirty files and inactive files while preserving dirty buffers and migrating proposals", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Inbox"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Archive"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Inbox/active.md"), "disk v1\n");
    fs.writeFileSync(path.join(dir, "Inbox/inactive.md"), "inactive v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Inbox/active.md");
    state.updateBuffer("Inbox/active.md", "unsaved active edit\n");

    const pActive = state.proposeEdit("Inbox/active.md", "unsaved active edit\n+agent\n", "Edit active");
    const pInactive = state.proposeEdit("Inbox/inactive.md", "inactive v2\n", "Edit inactive");

    // Move dirty active file into Archive: buffer stays dirty (disk still v1) and proposal migrates.
    const movedActive = state.moveFile("Inbox/active.md", "Archive");
    expect(movedActive.changed).toBe(true);
    expect(movedActive.oldPath).toBe("Inbox/active.md");
    expect(movedActive.newPath).toBe("Archive/active.md");
    expect(movedActive.activeFile?.path).toBe("Archive/active.md");
    expect(movedActive.activeFile?.content).toBe("unsaved active edit\n");
    expect(movedActive.activeFile?.isDirty).toBe(true);
    expect(fs.readFileSync(path.join(dir, "Archive/active.md"), "utf8")).toBe("disk v1\n");
    expect(movedActive.migratedProposal?.id).toBe(pActive.id);
    expect(movedActive.migratedProposal?.path).toBe("Archive/active.md");
    expect(state.getProposalForPath("Archive/active.md")?.id).toBe(pActive.id);

    // Move inactive file back to workspace root: active buffer untouched, inactive proposal migrates.
    const movedInactive = state.moveFile("Inbox/inactive.md", "");
    expect(movedInactive.changed).toBe(true);
    expect(movedInactive.newPath).toBe("inactive.md");
    expect(movedInactive.activeFile?.path).toBe("Archive/active.md");
    expect(movedInactive.migratedProposal?.id).toBe(pInactive.id);
    expect(movedInactive.migratedProposal?.path).toBe("inactive.md");
    expect(state.getProposalForPath("inactive.md")?.id).toBe(pInactive.id);

    // Accepting the migrated inactive proposal writes cleanly to root.
    const accepted = state.acceptProposal(pInactive.id);
    expect(accepted.status).toBe("accepted");
    expect(fs.readFileSync(path.join(dir, "inactive.md"), "utf8")).toBe("inactive v2\n");
  });

  it("moves a folder, remapping nested dirty active buffers and all pending proposals under it", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Drafts/Nested"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Target"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Drafts/Nested/spec.md"), "spec v1\n");
    fs.writeFileSync(path.join(dir, "Drafts/notes.md"), "notes v1\n");
    fs.writeFileSync(path.join(dir, "outside.md"), "outside v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Drafts/Nested/spec.md");
    state.updateBuffer("Drafts/Nested/spec.md", "spec dirty\n");

    const pSpec = state.proposeEdit("Drafts/Nested/spec.md", "spec dirty\n+ai\n", "Edit spec");
    const pNotes = state.proposeEdit("Drafts/notes.md", "notes v2\n", "Edit notes");
    const pOutside = state.proposeEdit("outside.md", "outside v2\n", "Edit outside");

    const moved = state.moveFolder("Drafts", "Target");
    expect(moved.changed).toBe(true);
    expect(moved.oldPath).toBe("Drafts");
    expect(moved.newPath).toBe("Target/Drafts");
    expect(moved.activeFile?.path).toBe("Target/Drafts/Nested/spec.md");
    expect(moved.activeFile?.content).toBe("spec dirty\n");
    expect(moved.activeFile?.isDirty).toBe(true);
    expect(moved.migratedProposals.map((p) => p.path).sort()).toEqual([
      "Target/Drafts/Nested/spec.md",
      "Target/Drafts/notes.md",
    ]);

    expect(state.getProposal(pSpec.id)?.path).toBe("Target/Drafts/Nested/spec.md");
    expect(state.getProposal(pNotes.id)?.path).toBe("Target/Drafts/notes.md");
    expect(state.getProposal(pOutside.id)?.path).toBe("outside.md");

    // Moving folder back out to workspace root remaps everything back cleanly.
    const movedBack = state.moveFolder("Target/Drafts", "");
    expect(movedBack.changed).toBe(true);
    expect(movedBack.newPath).toBe("Drafts");
    expect(state.activeFile?.path).toBe("Drafts/Nested/spec.md");
    expect(state.getProposal(pNotes.id)?.path).toBe("Drafts/notes.md");
  });

  it("inspects delete impact and clears active buffer & affected proposals on applyDeleted", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Docs/Sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Docs/Sub/active.md"), "v1\n");
    fs.writeFileSync(path.join(dir, "Docs/other.md"), "other v1\n");
    fs.writeFileSync(path.join(dir, "keep.md"), "keep v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("Docs/Sub/active.md");
    state.updateBuffer("Docs/Sub/active.md", "dirty edit\n");

    const pActive = state.proposeEdit("Docs/Sub/active.md", "dirty edit\n+1\n", "Edit active");
    const pOther = state.proposeEdit("Docs/other.md", "other v2\n", "Edit other");
    const pKeep = state.proposeEdit("keep.md", "keep v2\n", "Edit keep");

    // Inspecting a clean unrelated file reports no dirty buffer and only its own proposal.
    const keepImpact = state.inspectDelete("keep.md", "file");
    expect(keepImpact.affectsActiveFile).toBe(false);
    expect(keepImpact.hasUnsavedChanges).toBe(false);
    expect(keepImpact.affectedProposals.map((p) => p.id)).toEqual([pKeep.id]);

    // Inspecting the parent folder detects both the dirty active file and both nested proposals.
    const folderImpact = state.inspectDelete("Docs", "folder");
    expect(folderImpact.affectsActiveFile).toBe(true);
    expect(folderImpact.activeFilePath).toBe("Docs/Sub/active.md");
    expect(folderImpact.hasUnsavedChanges).toBe(true);
    expect(folderImpact.affectedProposals.map((p) => p.id).sort()).toEqual(
      [pActive.id, pOther.id].sort(),
    );

    // Simulate OS trash removing Docs from disk, then reconcile in-memory state.
    fs.rmSync(path.join(dir, "Docs"), { recursive: true, force: true });
    const applied = state.applyDeleted("Docs", "folder", folderImpact.canonicalPath);
    expect(applied.closedActiveFile).toBe(true);
    expect([...applied.droppedProposalIds].sort()).toEqual([pActive.id, pOther.id].sort());
    expect(state.activeFile).toBeNull();
    expect(state.listProposals().map((p) => p.id)).toEqual([pKeep.id]);
  });

  it("renames an inactive file by path and migrates its proposal without disturbing a dirty active file", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "active.md"), "active v1\n");
    fs.writeFileSync(path.join(dir, "other.md"), "other v1\n");

    const state = WorkspaceState.open(dir);
    state.openFile("active.md");
    state.updateBuffer("active.md", "unsaved active\n");
    const pOther = state.proposeEdit("other.md", "other v2\n", "Update other");

    const renamed = state.renameFile("other.md", "renamed.md");
    expect(renamed.changed).toBe(true);
    expect(renamed.oldPath).toBe("other.md");
    expect(renamed.newPath).toBe("renamed.md");
    expect(renamed.activeFile?.path).toBe("active.md");
    expect(renamed.activeFile?.isDirty).toBe(true);
    expect(renamed.migratedProposal?.id).toBe(pOther.id);
    expect(renamed.migratedProposal?.path).toBe("renamed.md");
    expect(state.getProposalForPath("renamed.md")?.id).toBe(pOther.id);
  });

  it("stages file and folder creation proposals without touching disk and creates nested parents on accept", () => {
    const dir = makeTempDir();
    const state = WorkspaceState.open(dir);

    const fileProp = state.proposeCreateFile(
      "projects/q4/plan.md",
      "# Q4 Plan\nLine 2\n",
      "Draft Q4 plan",
    );
    expect(fileProp.kind).toBe("create_file");
    expect(fileProp.path).toBe("projects/q4/plan.md");
    expect(fileProp.baseHash).toBeNull();
    expect(fileProp.diffLines).toEqual([
      { type: "added", value: "# Q4 Plan" },
      { type: "added", value: "Line 2" },
    ]);

    const folderProp = state.proposeCreateFolder("archive/2026", "Archive folder");
    expect(folderProp.kind).toBe("create_folder");
    expect(folderProp.path).toBe("archive/2026");
    expect(folderProp.baseHash).toBeNull();
    expect(folderProp.proposedContent).toBe("");
    expect(folderProp.diffLines).toEqual([]);

    // Staging MUST NOT create files or parent directories on disk.
    expect(fs.existsSync(path.join(dir, "projects"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "archive"))).toBe(false);

    // Re-proposing the same path replaces the prior creation proposal.
    const replaced = state.proposeCreateFile(
      "projects/q4/plan.md",
      "# Q4 Plan v2\n",
      "Revised draft",
    );
    expect(replaced.id).not.toBe(fileProp.id);
    expect(state.getProposal(fileProp.id)).toBeNull();
    expect(state.getProposal(replaced.id)?.proposedContent).toBe("# Q4 Plan v2\n");

    // Accepting creates missing parents and materializes file and folder on disk.
    const acceptedFile = state.acceptProposal(replaced.id);
    expect(acceptedFile).toEqual({
      status: "accepted",
      id: replaced.id,
      kind: "create_file",
      path: "projects/q4/plan.md",
      openFile: null,
    });
    expect(fs.readFileSync(path.join(dir, "projects/q4/plan.md"), "utf8")).toBe("# Q4 Plan v2\n");

    const acceptedFolder = state.acceptProposal(folderProp.id);
    expect(acceptedFolder).toEqual({
      status: "accepted",
      id: folderProp.id,
      kind: "create_folder",
      path: "archive/2026",
      openFile: null,
    });
    expect(fs.statSync(path.join(dir, "archive/2026")).isDirectory()).toBe(true);
    expect(state.listProposals()).toEqual([]);
  });

  it("blocks incompatible pending proposals including pending ancestor-file collisions", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "existing.md"), "# Existing\n");
    const state = WorkspaceState.open(dir);

    // Existing disk collisions and ancestor-file blocks.
    expectErrorCode(
      () => state.proposeCreateFile("existing.md", "dup", "Duplicate"),
      "AlreadyExists",
    );
    expectErrorCode(
      () => state.proposeCreateFile("existing.md/child.md", "bad", "Under disk file"),
      "NotADirectory",
    );
    expectErrorCode(
      () => state.proposeCreateFolder("existing.md/sub", "Under disk file"),
      "NotADirectory",
    );

    // Pending create_file at `foo.md` blocks nested proposals under `foo.md/...` and a folder at `foo.md`.
    const fooFile = state.proposeCreateFile("foo.md", "# Foo\n", "Create foo");
    expectErrorCode(
      () => state.proposeCreateFile("foo.md/bar.md", "# Bar\n", "Nested under pending file"),
      "NotADirectory",
    );
    expectErrorCode(
      () => state.proposeCreateFolder("foo.md/sub", "Folder under pending file"),
      "NotADirectory",
    );
    expectErrorCode(
      () => state.proposeCreateFolder("foo.md", "Folder colliding with pending file"),
      "AlreadyExists",
    );

    // Pending nested proposal at `bar.md/child.md` blocks a create_file at `bar.md`.
    state.proposeCreateFile("bar.md/child.md", "# Child\n", "Nested child");
    expectErrorCode(
      () => state.proposeCreateFile("bar.md", "# Bar\n", "File colliding with pending parent"),
      "AlreadyExists",
    );

    // Compatible parent folder + nested file proposals are both allowed.
    const docsFolder = state.proposeCreateFolder("docs", "Docs dir");
    const docsGuide = state.proposeCreateFile("docs/guide.md", "# Guide\n", "Docs guide");
    expect(docsFolder.kind).toBe("create_folder");
    expect(docsGuide.kind).toBe("create_file");

    // Rejecting fooFile leaves disk untouched and unblocks creating a folder at foo.md.
    state.rejectProposal(fooFile.id);
    expect(fs.existsSync(path.join(dir, "foo.md"))).toBe(false);
    expect(state.proposeCreateFolder("foo.md", "Now allowed").kind).toBe("create_folder");
  });

  it("handles accept-time collisions: forceable file conflict, idempotent folder accept, and non-forceable type mismatches", () => {
    const dir = makeTempDir();
    const state = WorkspaceState.open(dir);

    // 1. File appears on disk after staging create_file -> conflict (canForceOverwrite: true).
    const fileProp = state.proposeCreateFile("race.md", "# Agent\n", "Create race");
    fs.writeFileSync(path.join(dir, "race.md"), "# User\n");

    const fileConflict = state.acceptProposal(fileProp.id);
    expect(fileConflict).toEqual({
      status: "conflict",
      proposal: fileProp,
      currentHash: hashContent("# User\n"),
      conflictReason: "already_exists",
      canForceOverwrite: true,
    });
    expect(fs.readFileSync(path.join(dir, "race.md"), "utf8")).toBe("# User\n");

    // Force-accepting overwrites the file and updates the open buffer if open.
    state.openFile("race.md");
    const forcedFile = state.acceptProposal(fileProp.id, { force: true });
    expect(forcedFile.status).toBe("accepted");
    if (forcedFile.status === "accepted") {
      expect(forcedFile.kind).toBe("create_file");
      expect(forcedFile.openFile?.content).toBe("# Agent\n");
      expect(forcedFile.openFile?.isDirty).toBe(false);
    }
    expect(fs.readFileSync(path.join(dir, "race.md"), "utf8")).toBe("# Agent\n");

    // 2. Directory appears at create_file path -> non-forceable type_mismatch even with force: true.
    const fileVsDir = state.proposeCreateFile("clash.md", "# Clash\n", "File vs dir");
    fs.mkdirSync(path.join(dir, "clash.md"));
    const dirClash = state.acceptProposal(fileVsDir.id, { force: true });
    expect(dirClash).toEqual({
      status: "conflict",
      proposal: fileVsDir,
      currentHash: null,
      conflictReason: "type_mismatch",
      canForceOverwrite: false,
    });
    expect(fs.statSync(path.join(dir, "clash.md")).isDirectory()).toBe(true);

    // 3. Directory appears at create_folder path -> idempotent accept.
    const folderProp = state.proposeCreateFolder("ready-dir", "Create folder");
    fs.mkdirSync(path.join(dir, "ready-dir"));
    const idempotent = state.acceptProposal(folderProp.id);
    expect(idempotent).toEqual({
      status: "accepted",
      id: folderProp.id,
      kind: "create_folder",
      path: "ready-dir",
      openFile: null,
    });
    expect(state.getProposal(folderProp.id)).toBeNull();

    // 4. File appears at create_folder path -> non-forceable type_mismatch even with force: true.
    const folderVsFile = state.proposeCreateFolder("file-here", "Folder vs file");
    fs.writeFileSync(path.join(dir, "file-here"), "data");
    const fileClash = state.acceptProposal(folderVsFile.id, { force: true });
    expect(fileClash).toEqual({
      status: "conflict",
      proposal: folderVsFile,
      currentHash: null,
      conflictReason: "type_mismatch",
      canForceOverwrite: false,
    });
    expect(fs.statSync(path.join(dir, "file-here")).isFile()).toBe(true);
  });

  it("applies mixed edit, create_file, and create_folder proposals cleanly in acceptAllProposals", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "existing.md"), "v1\n");
    const state = WorkspaceState.open(dir);

    // Queue nested file BEFORE its parent folder proposal to confirm order independence.
    state.proposeCreateFile("guides/intro.md", "# Intro\n", "Create intro");
    state.proposeCreateFolder("guides", "Create guides folder");
    state.proposeEdit("existing.md", "v2\n", "Update existing");
    const conflicted = state.proposeCreateFile("taken.md", "# Taken\n", "Will collide");
    fs.writeFileSync(path.join(dir, "taken.md"), "# Already on disk\n");

    const batch = state.acceptAllProposals();
    expect(batch.accepted.map((item) => `${item.kind}:${item.path}`)).toEqual([
      "create_file:guides/intro.md",
      "create_folder:guides",
      "edit:existing.md",
    ]);
    expect(batch.conflicted).toHaveLength(1);
    expect(batch.conflicted[0]?.proposal.id).toBe(conflicted.id);
    expect(batch.conflicted[0]?.conflictReason).toBe("already_exists");
    expect(fs.readFileSync(path.join(dir, "guides/intro.md"), "utf8")).toBe("# Intro\n");
    expect(fs.statSync(path.join(dir, "guides")).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(dir, "existing.md"), "utf8")).toBe("v2\n");
    expect(fs.readFileSync(path.join(dir, "taken.md"), "utf8")).toBe("# Already on disk\n");
  });

  it("searchWorkspace returns per-line ranges, supports case sensitivity, live unsaved buffers, and truncation", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, "alpha.md"), "Alpha and alpha on line 1\nSecond line\n");
    fs.writeFileSync(path.join(dir, "docs/beta.md"), "beta Alpha BETA\nalpha again\n");
    fs.writeFileSync(path.join(dir, "gamma.md"), Buffer.from([0xff, 0xfe, 0x00, 0x61]));

    const state = WorkspaceState.open(dir);

    expect(state.searchWorkspace("")).toEqual({
      matches: [],
      truncated: false,
      totalFilesMatched: 0,
    });

    // Case-insensitive search returns all non-overlapping ranges on each line and skips invalid UTF-8.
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

    // Case-sensitive search only matches exact casing.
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

    // Live unsaved buffer replaces disk content (and stays searchable even if deleted externally).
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

    // Truncation caps returned matches and flags `truncated: true`.
    const capped = state.searchWorkspace("alpha", { maxMatches: 2 });
    expect(capped.matches).toHaveLength(2);
    expect(capped.matches.map((m) => `${m.path}:${m.line}`)).toEqual([
      "alpha.md:1",
      "alpha.md:2",
    ]);
    expect(capped.truncated).toBe(true);
    expect(capped.totalFilesMatched).toBe(1);

    // Exact match count equal to maxMatches is not marked truncated.
    const exactCap = state.searchWorkspace("alpha", { maxMatches: 4 });
    expect(exactCap.matches).toHaveLength(4);
    expect(exactCap.truncated).toBe(false);
    expect(exactCap.totalFilesMatched).toBe(2);
  });

  it("records proposal origin and accurate history snapshots across clean, forced, batch, and rejected proposals", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "notes.md"), "line 1\nline 2\n", "utf8");
    fs.writeFileSync(path.join(dir, "other.md"), "alpha\n", "utf8");

    const state = WorkspaceState.open(dir);

    // Default origin falls back to mcp / unknown.
    const defaultProp = state.proposeEdit("other.md", "alpha\nbeta\n", "Add beta");
    expect(defaultProp.source).toBe("mcp");
    expect(defaultProp.actor).toEqual({ name: "unknown" });

    // Rejected proposals are removed without producing history.
    state.rejectProposal(defaultProp.id);
    expect(state.getProposal(defaultProp.id)).toBeNull();

    // Explicit origin (including ACP) is preserved on PendingChange and history record.
    const acpProp = state.proposeEdit("notes.md", "line 1\nline 2 edited\n", "Refine line 2", {
      source: "acp",
      actor: { name: "saphren-chat", version: "0.2.0" },
    });
    expect(acpProp.source).toBe("acp");
    expect(acpProp.actor).toEqual({ name: "saphren-chat", version: "0.2.0" });

    // Modify the active buffer before force-accepting so history captures the *actual* overwritten content.
    state.openFile("notes.md");
    state.updateBuffer("notes.md", "local line A\nlocal line B\nlocal line C\n");

    const conflictAttempt = state.acceptProposalWithRecord(acpProp.id);
    expect(conflictAttempt.result.status).toBe("conflict");
    expect(conflictAttempt.historyRecord).toBeNull();

    const forced = state.acceptProposalWithRecord(acpProp.id, { force: true });
    expect(forced.result.status).toBe("accepted");
    expect(forced.historyRecord).not.toBeNull();
    expect(forced.historyRecord).toMatchObject({
      proposalId: acpProp.id,
      kind: "edit",
      path: "notes.md",
      source: "acp",
      actor: { name: "saphren-chat", version: "0.2.0" },
      reason: "Refine line 2",
      forceOverwritten: true,
      baseHash: acpProp.baseHash,
      resultHash: hashContent("line 1\nline 2 edited\n"),
      beforeContent: "local line A\nlocal line B\nlocal line C\n",
      afterContent: "line 1\nline 2 edited\n",
      addedLines: 2,
      removedLines: 3,
    });

    // Forced create_file overwrite captures existing disk content and marks forceOverwritten.
    const createProp = state.proposeCreateFile("created.md", "# Agent Draft\n", "Create draft", {
      source: "mcp",
      actor: { name: "claude-code", version: "1.5.0" },
    });
    fs.writeFileSync(path.join(dir, "created.md"), "# User Draft\n", "utf8");
    const forcedCreate = state.acceptProposalWithRecord(createProp.id, { force: true });
    expect(forcedCreate.result.status).toBe("accepted");
    expect(forcedCreate.historyRecord).toMatchObject({
      kind: "create_file",
      path: "created.md",
      source: "mcp",
      actor: { name: "claude-code", version: "1.5.0" },
      forceOverwritten: true,
      beforeContent: "# User Draft\n",
      afterContent: "# Agent Draft\n",
      addedLines: 1,
      removedLines: 1,
    });

    // acceptAllProposalsWithRecords attaches a shared batchId across multi-item accepts and skips conflicts.
    const p1 = state.proposeEdit("other.md", "alpha\ngamma\n", "Add gamma", {
      source: "mcp",
      actor: { name: "cursor" },
    });
    const p2 = state.proposeCreateFolder("docs/specs", "Create specs dir", {
      source: "mcp",
      actor: { name: "cursor" },
    });
    const pConflict = state.proposeEdit("notes.md", "stale\n", "Stale edit");
    state.updateBuffer("notes.md", "dirty local change\n");

    const batch = state.acceptAllProposalsWithRecords();
    expect(batch.result.accepted.map((a) => a.id)).toEqual([p1.id, p2.id]);
    expect(batch.result.conflicted.map((c) => c.proposal.id)).toEqual([pConflict.id]);
    expect(batch.historyRecords).toHaveLength(2);
    expect(batch.historyRecords[0]?.batchId).toBeTruthy();
    expect(batch.historyRecords[0]?.batchId).toBe(batch.historyRecords[1]?.batchId);
    expect(batch.historyRecords[0]?.forceOverwritten).toBe(false);
    expect(batch.historyRecords[1]).toMatchObject({
      kind: "create_folder",
      path: "docs/specs",
      beforeContent: null,
      afterContent: null,
      resultHash: null,
      addedLines: 0,
      removedLines: 0,
    });
  });

  it("stages and applies move/rename proposals for files and folders with missing parents and active/proposal migration", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "drafts/nested"), { recursive: true });
    fs.writeFileSync(path.join(dir, "a.md"), "# Note A\n");
    fs.writeFileSync(path.join(dir, "drafts/nested/plan.md"), "# Plan\n");

    const state = WorkspaceState.open(dir);

    // Propose moving a file into missing nested parents; disk stays untouched.
    const fileMove = state.proposeMove("a.md", "projects/2026/b.md", "Organize under projects");
    expect(fileMove.kind).toBe("move");
    expect(fileMove.entryKind).toBe("file");
    expect(fileMove.path).toBe("a.md");
    expect(fileMove.targetPath).toBe("projects/2026/b.md");
    expect(fileMove.missingParents).toEqual(["projects", "projects/2026"]);
    expect(fs.existsSync(path.join(dir, "a.md"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "projects"))).toBe(false);

    // Accepting creates missing parents and moves the file.
    const acceptedFile = state.acceptProposal(fileMove.id);
    expect(acceptedFile).toEqual({
      status: "accepted",
      id: fileMove.id,
      kind: "move",
      path: "a.md",
      targetPath: "projects/2026/b.md",
      entryKind: "file",
      openFile: null,
    });
    expect(fs.existsSync(path.join(dir, "a.md"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "projects/2026/b.md"), "utf8")).toBe("# Note A\n");

    // Open a file inside `drafts` and stage an edit proposal on it before proposing a folder move.
    state.openFile("drafts/nested/plan.md");
    const childEdit = state.proposeEdit("drafts/nested/plan.md", "# Plan v2\n", "Expand plan");
    const folderMove = state.proposeMove("drafts", "archive/drafts", "Archive drafts folder");
    expect(folderMove.kind).toBe("move");
    expect(folderMove.entryKind).toBe("folder");
    expect(folderMove.missingParents).toEqual(["archive"]);
    expect(fs.existsSync(path.join(dir, "archive"))).toBe(false);

    // Accepting moves the folder, remaps activeFile.path, and migrates child proposals.
    const acceptedFolder = state.acceptProposal(folderMove.id);
    expect(acceptedFolder.status).toBe("accepted");
    if (acceptedFolder.status === "accepted") {
      expect(acceptedFolder.path).toBe("drafts");
      expect(acceptedFolder.targetPath).toBe("archive/drafts");
      expect(acceptedFolder.entryKind).toBe("folder");
      expect(acceptedFolder.openFile?.path).toBe("archive/drafts/nested/plan.md");
    }
    expect(state.activeFile?.path).toBe("archive/drafts/nested/plan.md");
    expect(state.getProposal(childEdit.id)?.path).toBe("archive/drafts/nested/plan.md");
    expect(fs.existsSync(path.join(dir, "drafts"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "archive/drafts/nested/plan.md"), "utf8")).toBe(
      "# Plan\n",
    );
  });

  it("enforces .md extension, sandbox containment, and collision/cycle rules on proposeMove", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "folder/sub"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(dir, "note.md"), "# Note\n");
    fs.writeFileSync(path.join(dir, "other.md"), "# Other\n");
    fs.writeFileSync(path.join(dir, "plain.txt"), "not markdown");

    const state = WorkspaceState.open(dir);

    // Non-.md destination extensions are rejected.
    expectErrorCode(
      () => state.proposeMove("note.md", "note.txt", "Change ext"),
      "UnsupportedFileType",
    );
    expectErrorCode(
      () => state.proposeMove("note.md", "script.sh", "Change ext"),
      "UnsupportedFileType",
    );
    // Non-.md source is rejected.
    expectErrorCode(
      () => state.proposeMove("plain.txt", "plain.md", "Convert"),
      "UnsupportedFileType",
    );
    // Path traversal & hidden/reserved folders are rejected.
    expectErrorCode(
      () => state.proposeMove("note.md", "../outside.md", "Escape"),
      "PathOutsideRoot",
    );
    expectErrorCode(
      () => state.proposeMove(".git", "git-backup", "Hidden"),
      "InvalidFileName",
    );
    expectErrorCode(
      () => state.proposeMove("note.md", ".hidden/note.md", "Hidden dest"),
      "InvalidFileName",
    );
    // Identical path & moving folder into itself/subfolder are rejected.
    expectErrorCode(() => state.proposeMove("note.md", "note.md", "No-op"), "InvalidMove");
    expectErrorCode(
      () => state.proposeMove("folder", "folder/sub/moved", "Cycle"),
      "InvalidMove",
    );
    // Existing destination & pending proposal target collisions are rejected.
    expectErrorCode(() => state.proposeMove("note.md", "other.md", "Collide"), "AlreadyExists");
    state.proposeCreateFile("claimed.md", "# Claimed\n", "Create");
    expectErrorCode(
      () => state.proposeMove("note.md", "claimed.md", "Collide with create"),
      "AlreadyExists",
    );

    // Case-only leaf rename is allowed.
    const caseRename = state.proposeMove("note.md", "Note.md", "Capitalize");
    expect(caseRename.targetPath).toBe("Note.md");
    const acceptedCase = state.acceptProposal(caseRename.id);
    expect(acceptedCase.status).toBe("accepted");
    expect(fs.readdirSync(dir)).toContain("Note.md");
  });

  it("stages delete proposals with live preview and exact folder item counts, enforces stale conflicts, and skips deletes in acceptAllProposals", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs/sub/deep"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(dir, "note.md"), "disk text\n");
    fs.writeFileSync(path.join(dir, "keep.md"), "v1\n");
    fs.writeFileSync(path.join(dir, "docs/a.md"), "# A\n");
    fs.writeFileSync(path.join(dir, "docs/sub/b.md"), "# B\n");
    fs.writeFileSync(path.join(dir, "docs/sub/deep/image.png"), "png");
    fs.writeFileSync(path.join(dir, "docs/.DS_Store"), "hidden");

    const state = WorkspaceState.open(dir);

    // Rejects hidden folders and workspace root.
    expectErrorCode(() => state.proposeDelete(".git", "No hidden"), "InvalidFileName");
    expectErrorCode(() => state.proposeDelete(".", "No root"), "InvalidFileName");

    // File delete captures live unsaved buffer content in preview without modifying disk.
    state.openFile("note.md");
    state.updateBuffer("note.md", "unsaved live preview\n");
    const fileDel = state.proposeDelete("note.md", "Obsolete note");
    expect(fileDel.kind).toBe("delete");
    expect(fileDel.entryKind).toBe("file");
    expect(fileDel.deletePreviewContent).toBe("unsaved live preview\n");
    expect(fs.existsSync(path.join(dir, "note.md"))).toBe(true);

    // Folder delete counts visible nested files (3) and subfolders (2), ignoring dotfiles.
    const folderDel = state.proposeDelete("docs", "Clean up old docs");
    expect(folderDel.kind).toBe("delete");
    expect(folderDel.entryKind).toBe("folder");
    expect(folderDel.deleteSummary).toEqual({ fileCount: 3, folderCount: 2 });
    expect(fs.existsSync(path.join(dir, "docs"))).toBe(true);

    // Stale conflict on move when source disappears or destination appears before accept.
    const moveGone = state.proposeMove("keep.md", "moved-keep.md", "Rename");
    fs.writeFileSync(path.join(dir, "moved-keep.md"), "appeared\n");
    const destConflict = state.acceptProposal(moveGone.id, { force: true });
    expect(destConflict).toMatchObject({
      status: "conflict",
      conflictReason: "already_exists",
      canForceOverwrite: false,
    });
    expect(fs.readFileSync(path.join(dir, "moved-keep.md"), "utf8")).toBe("appeared\n");
    state.rejectProposal(moveGone.id);

    // Stale source_missing on delete when source vanishes before accept.
    const goneFile = state.proposeMove("moved-keep.md", "final-keep.md", "Move");
    fs.rmSync(path.join(dir, "moved-keep.md"));
    const missingMove = state.acceptProposal(goneFile.id);
    expect(missingMove).toMatchObject({
      status: "conflict",
      conflictReason: "source_missing",
      canForceOverwrite: false,
    });
    state.rejectProposal(goneFile.id);

    // acceptAllProposals applies edits/creates/moves but SKIPS delete proposals.
    const editKeep = state.proposeEdit("keep.md", "v2\n", "Edit keep");
    const batch = state.acceptAllProposals();
    expect(batch.accepted.map((a) => a.id)).toEqual([editKeep.id]);
    expect(batch.skippedDeletes?.map((d) => d.id)).toEqual([fileDel.id, folderDel.id]);
    expect(state.getProposal(fileDel.id)).not.toBeNull();
    expect(state.getProposal(folderDel.id)).not.toBeNull();
    expect(fs.existsSync(path.join(dir, "note.md"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "docs"))).toBe(true);

    // External conflict on active file blocks prepareDeleteProposal cleanly.
    fs.writeFileSync(path.join(dir, "note.md"), "external disk edit\n");
    state.syncActiveFileWithDisk();
    const extConflict = state.prepareDeleteProposal(fileDel.id);
    expect(extConflict.status).toBe("conflict");
    if (extConflict.status === "conflict") {
      expect(extConflict.conflict.conflictReason).toBe("external_conflict");
      expect(extConflict.conflict.canForceOverwrite).toBe(false);
    }
  });

  it("reverts edit, force-overwritten create_file, move, and delete history records with conflict guards", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs/sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.md"), "v1\n");
    fs.writeFileSync(path.join(dir, "docs/sub/guide.md"), "# Guide\n");
    fs.writeFileSync(path.join(dir, "trash.md"), "# Trashed\n");

    const state = WorkspaceState.open(dir);

    // 1. Edit revert: updates disk and active buffer, detects hash_mismatch & external_conflict,
    // supports force restore after deletion, and blocks already_reverted.
    state.openFile("notes.md");
    const editProp = state.proposeEdit("notes.md", "v2\n", "Update notes");
    const { historyRecord: editRecord } = state.acceptProposalWithRecord(editProp.id);
    expect(editRecord).not.toBeNull();
    expect(state.activeFile?.content).toBe("v2\n");

    // Diverging buffer triggers hash_mismatch with canForceRevert: true.
    state.updateBuffer("notes.md", "user edited v3\n");
    const editConflict = state.revertHistoryRecord(editRecord!);
    expect(editConflict).toMatchObject({
      status: "conflict",
      conflictReason: "hash_mismatch",
      canForceRevert: true,
    });

    // Reverting cleanly after restoring matching content updates disk and active buffer.
    state.updateBuffer("notes.md", "v2\n");
    const revertedEdit = state.revertHistoryRecord(editRecord!);
    expect(revertedEdit.status).toBe("reverted");
    if (revertedEdit.status === "reverted") {
      expect(revertedEdit.openFile?.content).toBe("v1\n");
      expect(revertedEdit.openFile?.isDirty).toBe(false);
    }
    expect(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).toBe("v1\n");

    // Already reverted record cannot be reverted twice.
    const alreadyReverted = state.revertHistoryRecord({
      ...editRecord!,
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
    const deletedRevertConflict = state.revertHistoryRecord(editRecord!);
    expect(deletedRevertConflict).toMatchObject({
      status: "conflict",
      conflictReason: "hash_mismatch",
      currentHash: null,
      canForceRevert: true,
    });
    const forcedRestore = state.revertHistoryRecord(editRecord!, { force: true });
    expect(forcedRestore.status).toBe("reverted");
    expect(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).toBe("v1\n");

    // 2. Force-overwritten create_file (beforeContent !== null) restores prior file content.
    const createOver = state.proposeCreateFile("overwrite.md", "replaced\n", "Replace");
    fs.writeFileSync(path.join(dir, "overwrite.md"), "existing\n");
    const { historyRecord: overRecord } = state.acceptProposalWithRecord(createOver.id, {
      force: true,
    });
    expect(overRecord?.beforeContent).toBe("existing\n");
    const revertedOver = state.revertHistoryRecord(overRecord!);
    expect(revertedOver.status).toBe("reverted");
    expect(fs.readFileSync(path.join(dir, "overwrite.md"), "utf8")).toBe("existing\n");

    // 3. Move revert for folder moves back to previousPath, remaps active buffer and pending proposals.
    state.openFile("docs/sub/guide.md");
    const folderMove = state.proposeMove("docs", "archive/docs", "Archive docs");
    const { historyRecord: moveRecord } = state.acceptProposalWithRecord(folderMove.id);
    expect(moveRecord?.entryKind).toBe("folder");
    expect(moveRecord?.previousPath).toBe("docs");
    const childEdit = state.proposeEdit("archive/docs/sub/guide.md", "# Guide v2\n", "Edit child");

    // Occupied original path blocks move revert with already_exists.
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    expect(state.revertHistoryRecord(moveRecord!)).toMatchObject({
      status: "conflict",
      conflictReason: "already_exists",
      canForceRevert: false,
    });
    fs.rmSync(path.join(dir, "docs"), { recursive: true, force: true });

    const revertedMove = state.revertHistoryRecord(moveRecord!);
    expect(revertedMove).toMatchObject({
      status: "reverted",
      kind: "move",
      path: "archive/docs",
      restoredPath: "docs",
      entryKind: "folder",
    });
    expect(state.activeFile?.path).toBe("docs/sub/guide.md");
    expect(state.getProposal(childEdit.id)?.path).toBe("docs/sub/guide.md");
    expect(fs.existsSync(path.join(dir, "archive/docs"))).toBe(false);

    // 4. Delete revert restores file content and detects already_exists unless forced.
    const delProp = state.proposeDelete("trash.md", "Remove");
    const preparedDel = state.prepareDeleteProposal(delProp.id);
    expect(preparedDel.status).toBe("ready");
    if (preparedDel.status === "ready") {
      fs.rmSync(path.join(dir, "trash.md"));
      const { historyRecord: delRecord } = state.completeDeleteProposalWithRecord(
        delProp.id,
        preparedDel.impact,
        preparedDel.beforeContent,
      );
      expect(delRecord?.entryKind).toBe("file");
      expect(delRecord?.beforeContent).toBe("# Trashed\n");

      const restoredDel = state.revertHistoryRecord(delRecord!);
      expect(restoredDel.status).toBe("reverted");
      expect(fs.readFileSync(path.join(dir, "trash.md"), "utf8")).toBe("# Trashed\n");

      // Re-reverting a copy (without revertedAt) hits already_exists and supports force: true.
      fs.writeFileSync(path.join(dir, "trash.md"), "# User replacement\n");
      expect(state.revertHistoryRecord(delRecord!)).toMatchObject({
        status: "conflict",
        conflictReason: "already_exists",
        canForceRevert: true,
      });
      expect(state.revertHistoryRecord(delRecord!, { force: true }).status).toBe("reverted");
      expect(fs.readFileSync(path.join(dir, "trash.md"), "utf8")).toBe("# Trashed\n");
    }

    // Deleted folder record (beforeContent === null) returns unsupported.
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

    const createFileProp = state.proposeCreateFile("created.md", "# Created\n", "Create note");
    const { historyRecord: fileRecord } = state.acceptProposalWithRecord(createFileProp.id);
    expect(fileRecord?.beforeContent).toBeNull();

    // Clean created file is ready for trash.
    const cleanFile = state.prepareTrashRevert(fileRecord!);
    expect(cleanFile.status).toBe("ready");

    // Modified created file hits hash_mismatch until forced.
    state.openFile("created.md");
    state.updateBuffer("created.md", "# Modified\n");
    const modConflict = state.prepareTrashRevert(fileRecord!);
    expect(modConflict).toMatchObject({
      status: "conflict",
      conflict: { conflictReason: "hash_mismatch", canForceRevert: true },
    });
    expect(state.prepareTrashRevert(fileRecord!, { force: true }).status).toBe("ready");

    // External conflict on active file blocks prepareTrashRevert.
    fs.writeFileSync(path.join(dir, "created.md"), "# Disk changed\n");
    state.syncActiveFileWithDisk();
    expect(state.prepareTrashRevert(fileRecord!, { force: true })).toMatchObject({
      status: "conflict",
      conflict: { conflictReason: "external_conflict", canForceRevert: false },
    });

    // Created folder: empty is ready, non-empty yields folder_not_empty with counts and allows force.
    const createFolderProp = state.proposeCreateFolder("new-dir", "Create dir");
    const { historyRecord: folderRecord } = state.acceptProposalWithRecord(createFolderProp.id);
    expect(state.prepareTrashRevert(folderRecord!).status).toBe("ready");

    fs.writeFileSync(path.join(dir, "new-dir/added.md"), "# Added\n");
    const nonEmpty = state.prepareTrashRevert(folderRecord!);
    expect(nonEmpty).toMatchObject({
      status: "conflict",
      conflict: {
        conflictReason: "folder_not_empty",
        canForceRevert: true,
        folderSummary: { fileCount: 1, folderCount: 0 },
      },
    });
    expect(state.prepareTrashRevert(folderRecord!, { force: true }).status).toBe("ready");

    // Missing target yields source_missing.
    fs.rmSync(path.join(dir, "new-dir"), { recursive: true, force: true });
    expect(state.prepareTrashRevert(folderRecord!)).toMatchObject({
      status: "conflict",
      conflict: { conflictReason: "source_missing", canForceRevert: false },
    });
  });
});
