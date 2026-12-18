import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceError } from "./error";
import {
  DEFAULT_MAX_TRASH_ENTRIES,
  DEFAULT_TRASH_RETENTION_DAYS,
  TRASH_MANIFEST_SCHEMA_VERSION,
  TrashStore,
} from "./trash-store";
import { EMPTY_EXCALIDRAW_TEMPLATE, Workspace } from "./workspace";

function writeFile(root: string, relPath: string, content: string): string {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  return fullPath;
}

describe("TrashStore", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix = "saphren-trash-test-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it("stages, commits, lists newest-first, and restores markdown and board files including missing parents", () => {
    const trashDir = makeTempDir("saphren-trash-store-");
    const wsRoot = makeTempDir("saphren-ws-");
    const notePath = writeFile(wsRoot, "docs/specs/note.md", "# Spec\n\nBody text\n");
    const boardPath = writeFile(wsRoot, "diagram.excalidraw", EMPTY_EXCALIDRAW_TEMPLATE);

    let nowMs = Date.parse("2026-12-10T10:00:00.000Z");
    const store = new TrashStore({ trashDir, now: () => nowMs });
    const workspace = Workspace.open(wsRoot);

    const stagedNote = store.stageEntry(wsRoot, {
      originalPath: "docs/specs/note.md",
      kind: "file",
      canonicalPath: notePath,
    });
    fs.rmSync(path.join(wsRoot, "docs"), { recursive: true, force: true });
    const afterNote = store.commitStaged(stagedNote);
    expect(afterNote).toHaveLength(1);
    expect(afterNote[0]).toMatchObject({
      originalPath: "docs/specs/note.md",
      kind: "file",
      fileKind: "markdown",
    });

    nowMs += 60_000;
    const stagedBoard = store.stageEntry(wsRoot, {
      originalPath: "diagram.excalidraw",
      kind: "file",
      canonicalPath: boardPath,
    });
    fs.unlinkSync(boardPath);
    const afterBoard = store.commitStaged(stagedBoard);
    expect(afterBoard.map((item) => item.originalPath)).toEqual([
      "diagram.excalidraw",
      "docs/specs/note.md",
    ]);
    expect(afterBoard[0]?.fileKind).toBe("board");

    const rawManifest = JSON.parse(fs.readFileSync(store.getManifestPath(wsRoot), "utf8")) as {
      schemaVersion: number;
      items: unknown[];
    };
    expect(rawManifest.schemaVersion).toBe(TRASH_MANIFEST_SCHEMA_VERSION);
    expect(rawManifest.items).toHaveLength(2);

    // Restore nested note even though its parent directories were removed.
    const restoredNote = store.restore(workspace, stagedNote.entry.id);
    expect(restoredNote.status).toBe("restored");
    if (restoredNote.status === "restored") {
      expect(restoredNote.restoredPath).toBe("docs/specs/note.md");
      expect(restoredNote.items).toHaveLength(1);
    }
    expect(workspace.readFile("docs/specs/note.md")).toBe("# Spec\n\nBody text\n");
    expect(fs.existsSync(store.getPayloadPath(wsRoot, stagedNote.entry.id))).toBe(false);

    // Restore board file and verify trash directory cleans up when empty.
    const restoredBoard = store.restore(workspace, stagedBoard.entry.id);
    expect(restoredBoard.status).toBe("restored");
    expect(workspace.readFile("diagram.excalidraw")).toBe(EMPTY_EXCALIDRAW_TEMPLATE);
    expect(store.list(wsRoot)).toEqual([]);
    expect(fs.existsSync(store.getWorkspaceTrashDir(wsRoot))).toBe(false);
  });

  it("discards staged payload cleanly without touching manifest when deletion fails", () => {
    const trashDir = makeTempDir("saphren-trash-store-");
    const wsRoot = makeTempDir("saphren-ws-");
    const notePath = writeFile(wsRoot, "keep.md", "still here\n");
    const store = new TrashStore({ trashDir });

    const staged = store.stageEntry(wsRoot, {
      originalPath: "keep.md",
      kind: "file",
      canonicalPath: notePath,
    });
    expect(fs.existsSync(staged.payloadPath)).toBe(true);

    store.discardStaged(staged);
    expect(fs.existsSync(staged.payloadPath)).toBe(false);
    expect(store.list(wsRoot)).toEqual([]);
  });

  it("archives and restores folders recursively while skipping dotfiles, node_modules, and symlink escapes", () => {
    const trashDir = makeTempDir("saphren-trash-store-");
    const wsRoot = makeTempDir("saphren-ws-");
    const outsideRoot = makeTempDir("saphren-outside-");
    const secretPath = writeFile(outsideRoot, "secret.md", "top secret\n");

    writeFile(wsRoot, "Projects/alpha/readme.md", "# Alpha\n");
    writeFile(wsRoot, "Projects/alpha/board.excalidraw", EMPTY_EXCALIDRAW_TEMPLATE);
    fs.mkdirSync(path.join(wsRoot, "Projects/empty-sub"), { recursive: true });
    writeFile(wsRoot, "Projects/.hidden.md", "hidden\n");
    writeFile(wsRoot, "Projects/node_modules/pkg/index.md", "ignored\n");
    fs.symlinkSync(secretPath, path.join(wsRoot, "Projects/escape.md"));

    const store = new TrashStore({ trashDir });
    const workspace = Workspace.open(wsRoot);
    const folderAbs = path.join(wsRoot, "Projects");

    const staged = store.stageEntry(wsRoot, {
      originalPath: "Projects",
      kind: "folder",
      canonicalPath: folderAbs,
    });
    expect(staged.entry.kind).toBe("folder");
    expect(staged.entry.folderSummary).toEqual({ fileCount: 2, folderCount: 2 });

    fs.rmSync(folderAbs, { recursive: true, force: true });
    store.commitStaged(staged);

    const restored = store.restore(workspace, staged.entry.id);
    expect(restored.status).toBe("restored");
    expect(workspace.readFile("Projects/alpha/readme.md")).toBe("# Alpha\n");
    expect(workspace.readFile("Projects/alpha/board.excalidraw")).toBe(EMPTY_EXCALIDRAW_TEMPLATE);
    expect(fs.existsSync(path.join(wsRoot, "Projects/empty-sub"))).toBe(true);
    expect(fs.existsSync(path.join(wsRoot, "Projects/.hidden.md"))).toBe(false);
    expect(fs.existsSync(path.join(wsRoot, "Projects/node_modules"))).toBe(false);
    expect(fs.existsSync(path.join(wsRoot, "Projects/escape.md"))).toBe(false);
  });

  it("detects restore collisions and supports non-destructive rename restoration", () => {
    const trashDir = makeTempDir("saphren-trash-store-");
    const wsRoot = makeTempDir("saphren-ws-");
    const originalFile = writeFile(wsRoot, "notes.md", "old content\n");

    const store = new TrashStore({ trashDir });
    const workspace = Workspace.open(wsRoot);

    const staged = store.stageEntry(wsRoot, {
      originalPath: "notes.md",
      kind: "file",
      canonicalPath: originalFile,
    });
    fs.unlinkSync(originalFile);
    store.commitStaged(staged);

    // Create a replacement file and an existing first restored copy to test numbering.
    writeFile(wsRoot, "notes.md", "current content\n");
    writeFile(wsRoot, "notes (restored).md", "first copy\n");

    const conflict = store.restore(workspace, staged.entry.id);
    expect(conflict).toMatchObject({
      status: "conflict",
      reason: "already_exists",
      suggestedPath: "notes (restored 2).md",
    });
    // Existing file and trash entry remain intact on conflict.
    expect(workspace.readFile("notes.md")).toBe("current content\n");
    expect(store.list(wsRoot)).toHaveLength(1);

    const renamedRestore = store.restore(workspace, staged.entry.id, { onConflict: "rename" });
    expect(renamedRestore.status).toBe("restored");
    if (renamedRestore.status === "restored") {
      expect(renamedRestore.originalPath).toBe("notes.md");
      expect(renamedRestore.restoredPath).toBe("notes (restored 2).md");
    }
    expect(workspace.readFile("notes.md")).toBe("current content\n");
    expect(workspace.readFile("notes (restored 2).md")).toBe("old content\n");
    expect(store.list(wsRoot)).toEqual([]);
  });

  it("reports ancestor_not_directory conflict when an ancestor path is now a file", () => {
    const trashDir = makeTempDir("saphren-trash-store-");
    const wsRoot = makeTempDir("saphren-ws-");
    const nested = writeFile(wsRoot, "docs/plan.md", "plan\n");

    const store = new TrashStore({ trashDir });
    const workspace = Workspace.open(wsRoot);
    const staged = store.stageEntry(wsRoot, {
      originalPath: "docs/plan.md",
      kind: "file",
      canonicalPath: nested,
    });
    fs.rmSync(path.join(wsRoot, "docs"), { recursive: true, force: true });
    store.commitStaged(staged);

    // Replace `docs` directory with a regular file.
    writeFile(wsRoot, "docs", "blocking file\n");

    const conflict = store.restore(workspace, staged.entry.id);
    expect(conflict).toMatchObject({
      status: "conflict",
      reason: "ancestor_not_directory",
      suggestedPath: null,
    });
    expect(store.list(wsRoot)).toHaveLength(1);
  });

  it("prunes expired entries beyond retentionDays and enforces maxEntries cap", () => {
    const trashDir = makeTempDir("saphren-trash-store-");
    const wsRoot = makeTempDir("saphren-ws-");
    let nowMs = Date.parse("2026-11-01T00:00:00.000Z");

    const store = new TrashStore({
      trashDir,
      maxEntries: 2,
      retentionDays: DEFAULT_TRASH_RETENTION_DAYS,
      now: () => nowMs,
    });

    const stageAndCommit = (name: string) => {
      const filePath = writeFile(wsRoot, name, name);
      const staged = store.stageEntry(wsRoot, {
        originalPath: name,
        kind: "file",
        canonicalPath: filePath,
      });
      fs.unlinkSync(filePath);
      store.commitStaged(staged);
      return staged.entry.id;
    };

    const id1 = stageAndCommit("one.md");
    nowMs += 1_000;
    const id2 = stageAndCommit("two.md");
    nowMs += 1_000;
    const id3 = stageAndCommit("three.md");

    // maxEntries: 2 evicts oldest entry and deletes its payload.
    expect(store.list(wsRoot).map((item) => item.id)).toEqual([id3, id2]);
    expect(fs.existsSync(store.getPayloadPath(wsRoot, id1))).toBe(false);

    // Advance clock past 30-day retention window -> remaining items expire and clean up.
    nowMs += (DEFAULT_TRASH_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000;
    expect(store.list(wsRoot)).toEqual([]);
    expect(fs.existsSync(store.getPayloadPath(wsRoot, id2))).toBe(false);
    expect(fs.existsSync(store.getPayloadPath(wsRoot, id3))).toBe(false);
    expect(DEFAULT_MAX_TRASH_ENTRIES).toBe(200);
  });

  it("rejects sandbox escape attempts and supports permanent delete, empty, and corrupt manifest recovery", () => {
    const trashDir = makeTempDir("saphren-trash-store-");
    const wsRoot = makeTempDir("saphren-ws-");
    const outsideRoot = makeTempDir("saphren-outside-");
    const outsideFile = writeFile(outsideRoot, "escape.md", "nope");
    const fileA = writeFile(wsRoot, "a.md", "A");
    const fileB = writeFile(wsRoot, "b.md", "B");

    const store = new TrashStore({ trashDir });

    expect(() =>
      store.stageEntry(wsRoot, {
        originalPath: "../escape.md",
        kind: "file",
        canonicalPath: outsideFile,
      }),
    ).toThrow(WorkspaceError);

    expect(() =>
      store.stageEntry(wsRoot, {
        originalPath: "a.md",
        kind: "file",
        canonicalPath: outsideFile,
      }),
    ).toThrow(WorkspaceError);

    const stagedA = store.stageEntry(wsRoot, {
      originalPath: "a.md",
      kind: "file",
      canonicalPath: fileA,
    });
    fs.unlinkSync(fileA);
    store.commitStaged(stagedA);

    const stagedB = store.stageEntry(wsRoot, {
      originalPath: "b.md",
      kind: "file",
      canonicalPath: fileB,
    });
    fs.unlinkSync(fileB);
    store.commitStaged(stagedB);

    const afterPermDelete = store.deletePermanently(wsRoot, stagedA.entry.id);
    expect(afterPermDelete.map((item) => item.id)).toEqual([stagedB.entry.id]);
    expect(fs.existsSync(store.getPayloadPath(wsRoot, stagedA.entry.id))).toBe(false);

    store.empty(wsRoot);
    expect(store.list(wsRoot)).toEqual([]);
    expect(fs.existsSync(store.getWorkspaceTrashDir(wsRoot))).toBe(false);

    // Corrupt manifest recovers cleanly as empty.
    fs.mkdirSync(store.getWorkspaceTrashDir(wsRoot), { recursive: true });
    fs.writeFileSync(store.getManifestPath(wsRoot), "{not valid json", "utf8");
    expect(store.list(wsRoot)).toEqual([]);
  });
});
