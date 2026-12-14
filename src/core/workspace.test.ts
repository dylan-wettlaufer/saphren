import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CORE_VERSION, Workspace, WorkspaceError } from "./index";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "saphren-core-test-"));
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

describe("Workspace", () => {
  it("exposes a non-empty core version", () => {
    expect(CORE_VERSION.length).toBeGreaterThan(0);
  });

  it("canonicalizes the workspace root on open", () => {
    const dir = makeTempDir();
    const ws = Workspace.open(dir);
    expect(ws.root).toBe(fs.realpathSync(dir));
  });

  it("rejects missing and file roots", () => {
    const dir = makeTempDir();

    const missing = path.join(dir, "does-not-exist");
    expectErrorCode(() => Workspace.open(missing), "InvalidWorkspaceRoot");

    const file = path.join(dir, "notes.md");
    fs.writeFileSync(file, "# hi");
    expectErrorCode(() => Workspace.open(file), "InvalidWorkspaceRoot");
  });

  it("blocks path traversal escapes", () => {
    const parent = makeTempDir();
    const root = path.join(parent, "workspace");
    fs.mkdirSync(path.join(root, "nested"), { recursive: true });
    fs.writeFileSync(path.join(parent, "outside.md"), "secret");

    const ws = Workspace.open(root);

    for (const escape of [
      "../outside.md",
      "../nonexistent.md",
      "nested/../../outside.md",
      "nested/../../nonexistent.md",
    ]) {
      expectErrorCode(() => ws.readFile(escape), "PathOutsideRoot");
      expectErrorCode(() => ws.saveFile(escape, "pwned"), "PathOutsideRoot");
    }

    expectErrorCode(() => ws.listFiles(".."), "PathOutsideRoot");
    expectErrorCode(() => ws.listFiles("nested/../.."), "PathOutsideRoot");
    expect(fs.readFileSync(path.join(parent, "outside.md"), "utf8")).toBe("secret");
    expect(fs.existsSync(path.join(parent, "nonexistent.md"))).toBe(false);
  });

  it("blocks absolute paths", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "notes.md"), "hello");

    const ws = Workspace.open(dir);
    const insideAbs = path.join(ws.root, "notes.md");

    expectErrorCode(() => ws.readFile(insideAbs), "PathOutsideRoot");
    expectErrorCode(() => ws.saveFile(insideAbs, "overwrite"), "PathOutsideRoot");
    expectErrorCode(() => ws.listFiles(ws.root), "PathOutsideRoot");

    const outsideAbs = path.join(os.tmpdir(), "saphren-outside.md");
    expectErrorCode(() => ws.readFile(outsideAbs), "PathOutsideRoot");
  });

  it.skipIf(process.platform === "win32")(
    "blocks and omits symlinks pointing to outside files",
    () => {
      const outside = makeTempDir();
      const secret = path.join(outside, "secret.md");
      fs.writeFileSync(secret, "top-secret-token");

      const dir = makeTempDir();
      fs.writeFileSync(path.join(dir, "safe.md"), "safe content");
      fs.symlinkSync(secret, path.join(dir, "escape.md"));

      const ws = Workspace.open(dir);

      expectErrorCode(() => ws.readFile("escape.md"), "PathOutsideRoot");
      expectErrorCode(() => ws.saveFile("escape.md", "tampered"), "PathOutsideRoot");
      expect(fs.readFileSync(secret, "utf8")).toBe("top-secret-token");

      expect(ws.listFiles()).toEqual(["safe.md"]);
      expect(ws.searchFiles("top-secret-token")).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "blocks and omits symlinks pointing to outside directories",
    () => {
      const outside = makeTempDir();
      fs.writeFileSync(path.join(outside, "secret.md"), "outside-needle");

      const dir = makeTempDir();
      fs.writeFileSync(path.join(dir, "notes.md"), "inside");
      fs.symlinkSync(outside, path.join(dir, "escape_dir"));

      const ws = Workspace.open(dir);

      expectErrorCode(() => ws.listFiles("escape_dir"), "PathOutsideRoot");
      expectErrorCode(() => ws.readFile("escape_dir/secret.md"), "PathOutsideRoot");
      expectErrorCode(() => ws.readFile("escape_dir/missing.md"), "PathOutsideRoot");
      expectErrorCode(() => ws.saveFile("escape_dir/new.md", "boom"), "PathOutsideRoot");
      expect(fs.existsSync(path.join(outside, "new.md"))).toBe(false);

      expect(ws.listFiles()).toEqual(["notes.md"]);
      expect(ws.searchFiles("outside-needle")).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "blocks dangling symlinks pointing outside root",
    () => {
      const outside = makeTempDir();
      const target = path.join(outside, "created-outside.md");

      const dir = makeTempDir();
      fs.symlinkSync(target, path.join(dir, "dangling.md"));
      fs.symlinkSync(path.join(dir, "dangling.md"), path.join(dir, "hop.md"));

      const ws = Workspace.open(dir);

      for (const rel of ["dangling.md", "hop.md"]) {
        expectErrorCode(() => ws.readFile(rel), "PathOutsideRoot");
        expectErrorCode(() => ws.saveFile(rel, "should not escape"), "PathOutsideRoot");
      }
      expect(fs.existsSync(target)).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "supports internal symlinks and terminates on symlink cycles",
    () => {
      const dir = makeTempDir();
      fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
      fs.writeFileSync(path.join(dir, "sub/real.md"), "initial");
      fs.symlinkSync(path.join(dir, "sub/real.md"), path.join(dir, "alias.md"));
      fs.symlinkSync(dir, path.join(dir, "sub/loop_to_root"));

      const ws = Workspace.open(dir);

      expect(ws.readFile("alias.md")).toBe("initial");
      ws.saveFile("alias.md", "updated via alias");
      expect(ws.readFile("sub/real.md")).toBe("updated via alias");

      // Symlink cycle back to root must not infinite-loop.
      expect(ws.listFiles()).toEqual(["alias.md", "sub/real.md"]);
    },
  );

  it("lists only markdown files, skips dotfiles, and sorts deterministically", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs/nested"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });

    fs.writeFileSync(path.join(dir, "zeta.md"), "z");
    fs.writeFileSync(path.join(dir, "ALPHA.MD"), "a");
    fs.writeFileSync(path.join(dir, "docs/spec.md"), "spec");
    fs.writeFileSync(path.join(dir, "docs/nested/deep.md"), "deep");
    fs.writeFileSync(path.join(dir, "notes.txt"), "ignore");
    fs.writeFileSync(path.join(dir, "README"), "ignore");
    fs.writeFileSync(path.join(dir, ".hidden.md"), "ignore");
    fs.writeFileSync(path.join(dir, ".git/commit.md"), "ignore");

    const ws = Workspace.open(dir);

    expect(ws.listFiles()).toEqual([
      "ALPHA.MD",
      "docs/nested/deep.md",
      "docs/spec.md",
      "zeta.md",
    ]);
    expect(ws.listFiles("")).toEqual(ws.listFiles());
    expect(ws.listFiles(".")).toEqual(ws.listFiles());

    expect(ws.listFiles("docs")).toEqual(["docs/nested/deep.md", "docs/spec.md"]);

    expectErrorCode(() => ws.listFiles("missing"), "NotFound");
    expectErrorCode(() => ws.listFiles("zeta.md"), "NotADirectory");
  });

  it("performs case-insensitive deterministic search and skips non-UTF-8 files", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });

    fs.writeFileSync(
      path.join(dir, "a.md"),
      "Line one\r\nTODO: write specs\r\nAnother todo item\n",
    );
    fs.writeFileSync(path.join(dir, "sub/b.md"), "No match here\nToDo at line two");
    fs.writeFileSync(path.join(dir, "ignored.txt"), "TODO in txt file");
    fs.writeFileSync(path.join(dir, "binary.md"), Buffer.from([0xff, 0xfe, 0xfd]));

    const ws = Workspace.open(dir);

    expect(ws.searchFiles("tOdO")).toEqual([
      { path: "a.md", line: 2, snippet: "TODO: write specs" },
      { path: "a.md", line: 3, snippet: "Another todo item" },
      { path: "sub/b.md", line: 2, snippet: "ToDo at line two" },
    ]);

    expect(ws.searchFiles("")).toEqual([]);
    expect(ws.searchFiles("nonexistent-term")).toEqual([]);
  });

  it("reads and atomically saves markdown files while enforcing type checks", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "folder"), { recursive: true });
    fs.writeFileSync(path.join(dir, "plain.txt"), "not markdown");

    const ws = Workspace.open(dir);

    expectErrorCode(() => ws.readFile("missing.md"), "NotFound");
    expectErrorCode(() => ws.readFile("folder"), "NotAFile");
    expectErrorCode(() => ws.saveFile("folder", "nope"), "NotAFile");
    expectErrorCode(() => ws.readFile("plain.txt"), "UnsupportedFileType");
    expectErrorCode(() => ws.saveFile("new.txt", "nope"), "UnsupportedFileType");

    ws.saveFile("deep/nested/note.md", "# Title\nBody");
    expect(ws.readFile("deep/nested/note.md")).toBe("# Title\nBody");

    ws.saveFile("deep/nested/../nested/note.md", "# Updated");
    expect(ws.readFile("deep/nested/note.md")).toBe("# Updated");

    // Ensure no temporary atomic-write files remain on disk.
    expect(fs.readdirSync(path.join(dir, "deep/nested"))).toEqual(["note.md"]);
  });

  it("renames markdown files in place while enforcing collisions, case-only renames, and sandbox rules", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.mkdirSync(path.join(dir, "docs/existing-dir.md"), { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.md"), "# Notes\n");
    fs.writeFileSync(path.join(dir, "Other.md"), "# Other\n");
    fs.writeFileSync(path.join(dir, "docs/draft.md"), "# Draft\n");

    const ws = Workspace.open(dir);

    // Identical name is a no-op.
    const noop = ws.renameFile("notes.md", "notes.md");
    expect(noop.changed).toBe(false);
    expect(noop.oldPath).toBe("notes.md");
    expect(noop.newPath).toBe("notes.md");

    // Rename nested file in place.
    const nested = ws.renameFile("docs/draft.md", "spec-v0.2.md");
    expect(nested.changed).toBe(true);
    expect(nested.oldPath).toBe("docs/draft.md");
    expect(nested.newPath).toBe("docs/spec-v0.2.md");
    expect(fs.existsSync(path.join(dir, "docs/draft.md"))).toBe(false);
    expect(ws.readFile("docs/spec-v0.2.md")).toBe("# Draft\n");

    // Case-only rename of the same file succeeds and updates directory entry casing.
    const caseOnly = ws.renameFile("notes.md", "Notes.md");
    expect(caseOnly.changed).toBe(true);
    expect(caseOnly.newPath).toBe("Notes.md");
    expect(fs.readdirSync(dir)).toContain("Notes.md");
    expect(fs.readdirSync(dir)).not.toContain("notes.md");
    expect(ws.readFile("Notes.md")).toBe("# Notes\n");

    // Collisions with existing files, directories, and case-insensitive siblings on macOS/Windows fail.
    expectErrorCode(() => ws.renameFile("Notes.md", "Other.md"), "AlreadyExists");
    expectErrorCode(() => ws.renameFile("docs/spec-v0.2.md", "existing-dir.md"), "AlreadyExists");

    // On case-insensitive filesystems, renaming onto a different file differing only by case must fail.
    const isCaseInsensitiveFs = fs.existsSync(path.join(dir, "other.md"));
    if (isCaseInsensitiveFs) {
      expectErrorCode(() => ws.renameFile("Notes.md", "other.md"), "AlreadyExists");
      expect(ws.readFile("Other.md")).toBe("# Other\n");
    }

    // Invalid names & escapes are rejected.
    expectErrorCode(() => ws.renameFile("Notes.md", "../escape.md"), "InvalidFileName");
    expectErrorCode(() => ws.renameFile("Notes.md", "docs/moved.md"), "InvalidFileName");
    expectErrorCode(() => ws.renameFile("Notes.md", ".hidden.md"), "InvalidFileName");
    expectErrorCode(() => ws.renameFile("Notes.md", ""), "InvalidFileName");
    expectErrorCode(() => ws.renameFile("Notes.md", "notes.txt"), "UnsupportedFileType");
    expectErrorCode(() => ws.renameFile("missing.md", "renamed.md"), "NotFound");
  });

  it.skipIf(process.platform === "win32")(
    "renames an in-root symlink without moving its target and rejects colliding with a dangling symlink",
    () => {
      const dir = makeTempDir();
      fs.writeFileSync(path.join(dir, "real.md"), "# Real\n");
      fs.symlinkSync(path.join(dir, "real.md"), path.join(dir, "alias.md"));
      fs.symlinkSync(path.join(dir, "does-not-exist.md"), path.join(dir, "dangling.md"));

      const ws = Workspace.open(dir);

      expectErrorCode(() => ws.renameFile("alias.md", "dangling.md"), "AlreadyExists");

      const renamed = ws.renameFile("alias.md", "renamed-alias.md");
      expect(renamed.changed).toBe(true);
      expect(renamed.newPath).toBe("renamed-alias.md");
      expect(fs.existsSync(path.join(dir, "real.md"))).toBe(true);
      expect(fs.lstatSync(path.join(dir, "renamed-alias.md")).isSymbolicLink()).toBe(true);
      expect(ws.readFile("renamed-alias.md")).toBe("# Real\n");
    },
  );

  it("lists empty folders and .md/.excalidraw files with kinds via listTree while skipping hidden dirs, node_modules, and outside symlinks", () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    fs.mkdirSync(path.join(dir, "EmptyFolder"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Projects/SubEmpty"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".hidden-dir"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules/pkg"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Projects/readme.md"), "# Hi\n");
    fs.writeFileSync(path.join(dir, "Projects/diagram.excalidraw"), '{"type":"excalidraw"}');
    fs.writeFileSync(path.join(dir, "BOARD.EXCALIDRAW"), '{"type":"excalidraw"}');
    fs.writeFileSync(path.join(dir, ".hidden.excalidraw"), '{"type":"excalidraw"}');
    fs.writeFileSync(path.join(dir, "board.excalidraw.tmp"), "temp");
    fs.writeFileSync(path.join(dir, "node_modules/pkg/README.md"), "# Ignored\n");
    fs.writeFileSync(path.join(dir, "node_modules/pkg/dep.excalidraw"), '{"type":"excalidraw"}');
    if (process.platform !== "win32") {
      fs.symlinkSync(outside, path.join(dir, "escape_dir"));
      fs.symlinkSync(dir, path.join(dir, "Projects/loop_root"));
      fs.symlinkSync(
        path.join(dir, "Projects/diagram.excalidraw"),
        path.join(dir, "mismatched.md"),
      );
      fs.symlinkSync(
        path.join(dir, "Projects/readme.md"),
        path.join(dir, "mismatched.excalidraw"),
      );
    }

    const ws = Workspace.open(dir);
    expect(ws.listTree()).toEqual({
      files: ["BOARD.EXCALIDRAW", "Projects/diagram.excalidraw", "Projects/readme.md"],
      folders: ["EmptyFolder", "Projects", "Projects/SubEmpty"],
      fileNodes: [
        { path: "BOARD.EXCALIDRAW", kind: "board" },
        { path: "Projects/diagram.excalidraw", kind: "board" },
        { path: "Projects/readme.md", kind: "markdown" },
      ],
    });
    expect(ws.listTree("EmptyFolder")).toEqual({
      files: [],
      folders: [],
      fileNodes: [],
    });

    if (process.platform !== "win32") {
      expectErrorCode(() => ws.readFile("mismatched.md"), "UnsupportedFileType");
      expectErrorCode(() => ws.readFile("mismatched.excalidraw"), "UnsupportedFileType");
    }
  });

  it("supports reading, saving, renaming, moving, and skipping .excalidraw files in markdown text search", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "boards"), { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.md"), "TODO: draw diagram\n");
    const boardJson = JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [{ type: "text", text: "TODO: should not match markdown search" }],
    });
    fs.writeFileSync(path.join(dir, "sketch.excalidraw"), boardJson);

    const ws = Workspace.open(dir);

    expect(ws.readFile("sketch.excalidraw")).toBe(boardJson);
    expect(ws.searchFiles("todo")).toEqual([
      { path: "notes.md", line: 1, snippet: "TODO: draw diagram" },
    ]);

    const updatedJson = JSON.stringify({ type: "excalidraw", version: 2, elements: [] });
    ws.saveFile("sketch.excalidraw", updatedJson);
    expect(ws.readFile("sketch.excalidraw")).toBe(updatedJson);

    const renamed = ws.renameFile("sketch.excalidraw", "architecture.excalidraw");
    expect(renamed.changed).toBe(true);
    expect(renamed.newPath).toBe("architecture.excalidraw");

    const moved = ws.moveFile("architecture.excalidraw", "boards");
    expect(moved.changed).toBe(true);
    expect(moved.newPath).toBe("boards/architecture.excalidraw");
    expect(ws.listTree().fileNodes).toEqual([
      { path: "boards/architecture.excalidraw", kind: "board" },
      { path: "notes.md", kind: "markdown" },
    ]);
  });

  it("creates untitled files and folders with case-insensitive collision increments and sandbox checks", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Projects"), { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.md"), "# Existing\n");

    const ws = Workspace.open(dir);

    // Root untitled files increment cleanly: Untitled.md -> Untitled 1.md -> Untitled 2.md.
    const f0 = ws.createUntitledFile();
    expect(f0.path).toBe("Untitled.md");
    expect(ws.readFile("Untitled.md")).toBe("");

    const f1 = ws.createUntitledFile();
    expect(f1.path).toBe("Untitled 1.md");

    // Case-insensitive collision avoidance: pre-creating lowercase `untitled 2.md` skips to `Untitled 3.md`.
    fs.writeFileSync(path.join(dir, "untitled 2.md"), "existing lowercase");
    const f3 = ws.createUntitledFile();
    expect(f3.path).toBe("Untitled 3.md");
    expect(ws.readFile("untitled 2.md")).toBe("existing lowercase");

    // Nested parent directory creation.
    const nestedFile = ws.createUntitledFile("Projects");
    expect(nestedFile.path).toBe("Projects/Untitled.md");
    expect(ws.readFile("Projects/Untitled.md")).toBe("");

    // Board creation writes the minimal valid Excalidraw template and increments cleanly.
    const b0 = ws.createUntitledFile(undefined, "board");
    expect(b0.path).toBe("Untitled.excalidraw");
    expect(JSON.parse(ws.readFile("Untitled.excalidraw"))).toEqual({
      type: "excalidraw",
      version: 2,
      source: "saphren",
      elements: [],
      appState: {
        gridSize: null,
      },
      files: {},
    });

    const b1 = ws.createUntitledFile(undefined, "board");
    expect(b1.path).toBe("Untitled 1.excalidraw");

    fs.writeFileSync(path.join(dir, "untitled 2.excalidraw"), "{}");
    const b3 = ws.createUntitledFile(undefined, "board");
    expect(b3.path).toBe("Untitled 3.excalidraw");

    const nestedBoard = ws.createUntitledFile("Projects", "board");
    expect(nestedBoard.path).toBe("Projects/Untitled.excalidraw");
    expect(JSON.parse(ws.readFile("Projects/Untitled.excalidraw"))).toEqual({
      type: "excalidraw",
      version: 2,
      source: "saphren",
      elements: [],
      appState: {
        gridSize: null,
      },
      files: {},
    });

    // Root and nested untitled folders increment cleanly.
    const d0 = ws.createUntitledFolder();
    expect(d0.path).toBe("Untitled");
    expect(fs.statSync(path.join(dir, "Untitled")).isDirectory()).toBe(true);

    const d1 = ws.createUntitledFolder();
    expect(d1.path).toBe("Untitled 1");

    const nestedDir = ws.createUntitledFolder("Projects");
    expect(nestedDir.path).toBe("Projects/Untitled");
    expect(fs.statSync(path.join(dir, "Projects/Untitled")).isDirectory()).toBe(true);

    // Sandbox & validation checks.
    expectErrorCode(() => ws.createUntitledFile("../outside"), "PathOutsideRoot");
    expectErrorCode(() => ws.createUntitledFolder("../outside"), "PathOutsideRoot");
    expectErrorCode(() => ws.createUntitledFile("missing-dir"), "NotFound");
    expectErrorCode(() => ws.createUntitledFolder("missing-dir"), "NotFound");
    expectErrorCode(() => ws.createUntitledFile("notes.md"), "NotADirectory");
    expectErrorCode(() => ws.createUntitledFolder("notes.md"), "NotADirectory");
  });

  it("renames folders in place while enforcing collisions, case-only renames, and sandbox rules", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Untitled"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Other"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Projects/Draft"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Projects/Draft/spec.md"), "# Spec\n");

    const ws = Workspace.open(dir);

    // Identical name is a no-op.
    const noop = ws.renameFolder("Untitled", "Untitled");
    expect(noop.changed).toBe(false);
    expect(noop.newPath).toBe("Untitled");

    // Rename root folder.
    const renamedRoot = ws.renameFolder("Untitled", "Notes");
    expect(renamedRoot.changed).toBe(true);
    expect(renamedRoot.oldPath).toBe("Untitled");
    expect(renamedRoot.newPath).toBe("Notes");
    expect(fs.existsSync(path.join(dir, "Untitled"))).toBe(false);
    expect(fs.statSync(path.join(dir, "Notes")).isDirectory()).toBe(true);

    // Case-only rename succeeds and updates directory listing casing.
    const caseOnly = ws.renameFolder("Notes", "notes");
    expect(caseOnly.changed).toBe(true);
    expect(caseOnly.newPath).toBe("notes");
    expect(fs.readdirSync(dir)).toContain("notes");
    expect(fs.readdirSync(dir)).not.toContain("Notes");

    // Rename nested folder preserves files inside.
    const nested = ws.renameFolder("Projects/Draft", "Final");
    expect(nested.changed).toBe(true);
    expect(nested.newPath).toBe("Projects/Final");
    expect(ws.readFile("Projects/Final/spec.md")).toBe("# Spec\n");

    // Collisions & invalid names rejected.
    expectErrorCode(() => ws.renameFolder("notes", "Other"), "AlreadyExists");
    expectErrorCode(() => ws.renameFolder("", "Renamed"), "InvalidFileName");
    expectErrorCode(() => ws.renameFolder("notes", "../escape"), "InvalidFileName");
    expectErrorCode(() => ws.renameFolder("notes", "sub/nested"), "InvalidFileName");
    expectErrorCode(() => ws.renameFolder("notes", ".hidden"), "InvalidFileName");
    expectErrorCode(() => ws.renameFolder("Projects/Final/spec.md", "NotADir"), "NotADirectory");
    expectErrorCode(() => ws.renameFolder("missing", "Renamed"), "NotFound");
  });

  it("moves files across folders and back to workspace root while rejecting collisions and invalid targets", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Projects/Sub"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Archive"), { recursive: true });
    fs.writeFileSync(path.join(dir, "note.md"), "# Note\n");
    fs.writeFileSync(path.join(dir, "Archive/note.md"), "# Existing\n");
    fs.writeFileSync(path.join(dir, "plain.txt"), "not markdown\n");

    const ws = Workspace.open(dir);

    // Moving into same parent (root -> root) is a no-op.
    const rootNoop = ws.moveFile("note.md", "");
    expect(rootNoop.changed).toBe(false);
    expect(rootNoop.newPath).toBe("note.md");

    // Collision at destination is rejected without mutating disk.
    expectErrorCode(() => ws.moveFile("note.md", "Archive"), "AlreadyExists");
    expect(fs.existsSync(path.join(dir, "note.md"))).toBe(true);

    // Move root file into nested folder.
    const movedIn = ws.moveFile("note.md", "Projects/Sub");
    expect(movedIn.changed).toBe(true);
    expect(movedIn.oldPath).toBe("note.md");
    expect(movedIn.newPath).toBe("Projects/Sub/note.md");
    expect(ws.readFile("Projects/Sub/note.md")).toBe("# Note\n");
    expect(fs.existsSync(path.join(dir, "note.md"))).toBe(false);

    // Same-parent no-op in nested folder.
    const nestedNoop = ws.moveFile("Projects/Sub/note.md", "Projects/Sub");
    expect(nestedNoop.changed).toBe(false);

    // Move nested file back out to workspace root.
    const movedRoot = ws.moveFile("Projects/Sub/note.md", "");
    expect(movedRoot.changed).toBe(true);
    expect(movedRoot.newPath).toBe("note.md");
    expect(ws.readFile("note.md")).toBe("# Note\n");

    // Sandbox & type checks.
    expectErrorCode(() => ws.moveFile("plain.txt", "Projects"), "UnsupportedFileType");
    expectErrorCode(() => ws.moveFile("Projects", "Archive"), "NotAFile");
    expectErrorCode(() => ws.moveFile("note.md", "note.md"), "NotADirectory");
    expectErrorCode(() => ws.moveFile("../outside.md", "Projects"), "PathOutsideRoot");
    expectErrorCode(() => ws.moveFile("note.md", "../outside"), "PathOutsideRoot");
  });

  it("moves folders across parents and back to root while blocking self/descendant cycles and collisions", () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Parent/Child/Grandchild"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Dest"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Conflict/Child"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Parent/Child/doc.md"), "# Doc\n");

    const ws = Workspace.open(dir);

    // Block dropping a folder into itself or any descendant subfolder.
    expectErrorCode(() => ws.moveFolder("Parent", "Parent"), "InvalidMove");
    expectErrorCode(() => ws.moveFolder("Parent", "Parent/Child"), "InvalidMove");
    expectErrorCode(() => ws.moveFolder("Parent", "Parent/Child/Grandchild"), "InvalidMove");

    // Same-parent no-op.
    expect(ws.moveFolder("Parent/Child", "Parent").changed).toBe(false);
    expect(ws.moveFolder("Parent", "").changed).toBe(false);

    // Collision rejected.
    expectErrorCode(() => ws.moveFolder("Parent/Child", "Conflict"), "AlreadyExists");

    // Move nested folder to another folder.
    const movedToDest = ws.moveFolder("Parent/Child", "Dest");
    expect(movedToDest.changed).toBe(true);
    expect(movedToDest.oldPath).toBe("Parent/Child");
    expect(movedToDest.newPath).toBe("Dest/Child");
    expect(ws.readFile("Dest/Child/doc.md")).toBe("# Doc\n");

    // Move nested folder back out to workspace root.
    const movedToRoot = ws.moveFolder("Dest/Child", "");
    expect(movedToRoot.changed).toBe(true);
    expect(movedToRoot.newPath).toBe("Child");
    expect(ws.readFile("Child/doc.md")).toBe("# Doc\n");

    // Reject workspace root and path escapes.
    expectErrorCode(() => ws.moveFolder("", "Dest"), "InvalidMove");
    expectErrorCode(() => ws.moveFolder("Child", "../outside"), "PathOutsideRoot");
  });

  it("validates delete targets strictly inside the workspace sandbox", () => {
    const dir = makeTempDir();
    const outsideDir = makeTempDir();
    fs.mkdirSync(path.join(dir, "Folder"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Folder/note.md"), "# Note\n");
    fs.writeFileSync(path.join(dir, "data.txt"), "text\n");
    fs.writeFileSync(path.join(outsideDir, "secret.md"), "secret\n");

    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(outsideDir, "secret.md"), path.join(dir, "escape.md"));
    }

    const ws = Workspace.open(dir);

    const fileTarget = ws.resolveDeleteTarget("Folder/note.md", "file");
    expect(fileTarget.normalizedPath).toBe("Folder/note.md");
    expect(fileTarget.targetPath).toBe(fs.realpathSync(path.join(dir, "Folder/note.md")));

    const folderTarget = ws.resolveDeleteTarget("Folder", "folder");
    expect(folderTarget.normalizedPath).toBe("Folder");
    expect(folderTarget.targetPath).toBe(fs.realpathSync(path.join(dir, "Folder")));

    expectErrorCode(() => ws.resolveDeleteTarget("", "folder"), "InvalidFileName");
    expectErrorCode(() => ws.resolveDeleteTarget("Folder", "file"), "NotAFile");
    expectErrorCode(() => ws.resolveDeleteTarget("Folder/note.md", "folder"), "NotADirectory");
    expectErrorCode(() => ws.resolveDeleteTarget("data.txt", "file"), "UnsupportedFileType");
    expectErrorCode(() => ws.resolveDeleteTarget("missing.md", "file"), "NotFound");
    expectErrorCode(() => ws.resolveDeleteTarget("../outside.md", "file"), "PathOutsideRoot");
    if (process.platform !== "win32") {
      expectErrorCode(() => ws.resolveDeleteTarget("escape.md", "file"), "PathOutsideRoot");
    }
  });

  it("creates nested folders and inspects creation targets inside the sandbox", () => {
    const dir = makeTempDir();
    const outsideDir = makeTempDir();
    fs.writeFileSync(path.join(dir, "existing.md"), "# Existing\n");
    if (process.platform !== "win32") {
      fs.symlinkSync(outsideDir, path.join(dir, "escape-dir"));
    }

    const ws = Workspace.open(dir);

    expect(ws.inspectCreateTarget("projects/q4/specs").status).toBe("available");
    expect(ws.inspectCreateTarget("existing.md").status).toBe("exists_file");
    expect(ws.inspectCreateTarget("EXISTING.MD").status).toBe("exists_file");
    expect(ws.inspectCreateTarget("existing.md/child").status).toBe("ancestor_not_directory");

    const created = ws.createFolder("projects/q4/specs");
    expect(created.path).toBe("projects/q4/specs");
    expect(fs.statSync(path.join(dir, "projects/q4/specs")).isDirectory()).toBe(true);
    expect(ws.inspectCreateTarget("projects/q4/specs").status).toBe("exists_directory");
    expect(ws.inspectCreateTarget("projects/q4/SPECS").status).toBe("exists_directory");

    expectErrorCode(() => ws.createFolder("projects/q4/specs"), "AlreadyExists");
    expectErrorCode(() => ws.createFolder("existing.md"), "AlreadyExists");
    expectErrorCode(() => ws.createFolder("existing.md/sub"), "NotADirectory");
    expectErrorCode(() => ws.createFolder("../outside"), "PathOutsideRoot");
    expectErrorCode(() => ws.createFolder(".hidden"), "InvalidFileName");
    expectErrorCode(() => ws.createFolder("node_modules/sub"), "InvalidFileName");
    if (process.platform !== "win32") {
      expectErrorCode(() => ws.createFolder("escape-dir/nested"), "PathOutsideRoot");
    }
  });
});
