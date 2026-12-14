import * as fs from "node:fs";
import * as path from "node:path";
import type {
  DeleteEntryKind,
  FolderContentSummary,
  WorkspaceFileKind,
  WorkspaceFileNode,
  WorkspaceSearchMatch,
  WorkspaceSearchMatchRange,
} from "@shared/workspace-types";
import { writeFileAtomically } from "./atomic-file";
import { splitLines } from "./diff";
import { getErrnoCode } from "./errno";
import { WorkspaceError } from "./error";
import * as sandbox from "./sandbox";

let tempFileCounter = 0;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const IGNORED_DIR_NAMES = new Set(["node_modules"]);
const UNTITLED_BASE_NAME = "Untitled";

/** Default maximum number of matching lines returned by a workspace text search. */
export const DEFAULT_MAX_SEARCH_MATCHES = 500;

/** Minimal valid empty Excalidraw document template written when creating a new board. */
export const EMPTY_EXCALIDRAW_TEMPLATE =
  JSON.stringify(
    {
      type: "excalidraw",
      version: 2,
      source: "saphren",
      elements: [],
      appState: {
        gridSize: null,
      },
      files: {},
    },
    null,
    2,
  ) + "\n";

/** A single line match returned by a case-insensitive workspace search. */
export interface SearchMatch {
  /** Forward-slash path relative to the workspace root. */
  path: string;
  /** 1-based line number of the matching line. */
  line: number;
  /** Contents of the matching line without trailing line endings. */
  snippet: string;
}

/** Sorted workspace-relative files (`.md` and `.excalidraw`) and directories (including empty directories). */
export interface WorkspaceTree {
  readonly files: string[];
  readonly folders: string[];
  readonly fileNodes: WorkspaceFileNode[];
}

/** Result returned by `Workspace.createUntitledFile`. */
export interface CreateWorkspaceFileResult {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** Canonical OS path of the created file inside the workspace root. */
  readonly canonicalPath: string;
}

/** Result returned by `Workspace.createUntitledFolder`. */
export interface CreateWorkspaceFolderResult {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** Canonical OS path of the created folder inside the workspace root. */
  readonly canonicalPath: string;
}

/** Result returned by `Workspace.renameFile`. */
export interface RenameWorkspaceFileResult {
  /** Previous forward-slash path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash path relative to the workspace root. */
  readonly newPath: string;
  /** Canonical OS path of the renamed file inside the workspace root. */
  readonly canonicalPath: string;
  /** Whether a rename was actually performed on disk (`false` for identical-name no-ops). */
  readonly changed: boolean;
}

/** Result returned by `Workspace.renameFolder`. */
export interface RenameWorkspaceFolderResult {
  /** Previous forward-slash path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash path relative to the workspace root. */
  readonly newPath: string;
  /** Canonical OS path of the renamed folder inside the workspace root. */
  readonly canonicalPath: string;
  /** Whether a rename was actually performed on disk (`false` for identical-name no-ops). */
  readonly changed: boolean;
}

/** Result returned by `Workspace.moveFile`. */
export interface MoveWorkspaceFileResult {
  /** Previous forward-slash path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash path relative to the workspace root. */
  readonly newPath: string;
  /** Canonical OS path of the moved file inside the workspace root. */
  readonly canonicalPath: string;
  /** Whether a move was actually performed on disk (`false` for same-parent no-ops). */
  readonly changed: boolean;
}

/** Result returned by `Workspace.moveFolder`. */
export interface MoveWorkspaceFolderResult {
  /** Previous forward-slash directory path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash directory path relative to the workspace root. */
  readonly newPath: string;
  /** Canonical OS path of the moved folder inside the workspace root. */
  readonly canonicalPath: string;
  /** Whether a move was actually performed on disk (`false` for same-parent no-ops). */
  readonly changed: boolean;
}

/** Pre-flight disk inspection result for a proposed file or folder creation path. */
export type CreateTargetInspection =
  | {
      readonly status: "available";
      readonly normalizedPath: string;
      readonly resolvedPath: string;
    }
  | {
      readonly status: "exists_file";
      readonly normalizedPath: string;
      readonly resolvedPath: string;
    }
  | {
      readonly status: "exists_directory";
      readonly normalizedPath: string;
      readonly resolvedPath: string;
    }
  | {
      readonly status: "ancestor_not_directory";
      readonly normalizedPath: string;
    };
/** Result returned by `Workspace.moveEntry`. */
export interface MoveWorkspaceEntryResult {
  /** Previous forward-slash path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash path relative to the workspace root. */
  readonly newPath: string;
  /** Canonical OS path of the moved entry inside the workspace root. */
  readonly canonicalPath: string;
  /** Whether the moved entry was a file or folder. */
  readonly kind: DeleteEntryKind;
  /** Whether a move/rename was actually performed on disk. */
  readonly changed: boolean;
}

/** Inspected existing workspace entry metadata. */
export interface ExistingEntryInfo {
  /** Forward-slash path relative to the workspace root. */
  readonly normalizedPath: string;
  /** Canonical OS path inside the workspace root. */
  readonly canonicalPath: string;
  /** Whether the entry is a regular `.md` file or a directory. */
  readonly kind: DeleteEntryKind;
}

/** Validated, sandboxed filesystem target ready to be sent to the OS trash. */
export interface ResolvedDeleteTarget {
  /** Forward-slash path relative to the workspace root. */
  readonly normalizedPath: string;
  /** Canonical OS path of the resolved file or directory inside the workspace root. */
  readonly canonicalPath: string;
  /** In-workspace OS entry path (preserves symlink entries rather than trashing their targets). */
  readonly targetPath: string;
}

function findLineMatchRanges(
  line: string,
  query: string,
  needleLower: string,
  caseSensitive: boolean,
): WorkspaceSearchMatchRange[] {
  if (query.length === 0) {
    return [];
  }

  const ranges: WorkspaceSearchMatchRange[] = [];

  if (caseSensitive) {
    let from = 0;
    while (from <= line.length - query.length) {
      const idx = line.indexOf(query, from);
      if (idx === -1) {
        break;
      }
      ranges.push({ start: idx, end: idx + query.length });
      from = idx + query.length;
    }
    return ranges;
  }

  const lowerLine = line.toLowerCase();
  if (lowerLine.length === line.length) {
    let from = 0;
    while (from <= lowerLine.length - needleLower.length) {
      const idx = lowerLine.indexOf(needleLower, from);
      if (idx === -1) {
        break;
      }
      ranges.push({ start: idx, end: idx + needleLower.length });
      from = idx + needleLower.length;
    }
    return ranges;
  }

  // Fallback when Unicode case folding changes UTF-16 length (e.g. U+0130).
  const lowerToOrig: number[] = [];
  let builtLower = "";
  for (let i = 0; i < line.length; i += 1) {
    const piece = line[i]!.toLowerCase();
    for (let j = 0; j < piece.length; j += 1) {
      lowerToOrig.push(i);
    }
    builtLower += piece;
  }
  lowerToOrig.push(line.length);

  let from = 0;
  while (from <= builtLower.length - needleLower.length) {
    const idx = builtLower.indexOf(needleLower, from);
    if (idx === -1) {
      break;
    }
    const start = lowerToOrig[idx]!;
    const endIdx = idx + needleLower.length;
    const end = endIdx < lowerToOrig.length ? lowerToOrig[endIdx]! : line.length;
    ranges.push({ start, end: Math.max(end, start + 1) });
    from = idx + needleLower.length;
  }
  return ranges;
}

/**
 * Scans `content` line-by-line for matches of `query`, appending up to `maxMatches`
 * total entries into `matches`. Returns `true` if a match was found past `maxMatches`.
 */
export function matchContentLinesWithRanges(
  relPath: string,
  content: string,
  query: string,
  needleLower: string,
  caseSensitive: boolean,
  maxMatches: number,
  matches: WorkspaceSearchMatch[],
): boolean {
  const lines = splitLines(content);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    const ranges = findLineMatchRanges(line, query, needleLower, caseSensitive);
    if (ranges.length === 0) {
      continue;
    }
    if (matches.length >= maxMatches) {
      return true;
    }
    matches.push({
      path: relPath,
      line: idx + 1,
      snippet: line,
      ranges,
    });
  }
  return false;
}

export function matchContentLines(
  relPath: string,
  content: string,
  needleLower: string,
  matches: SearchMatch[],
): void {
  const lines = splitLines(content);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    if (line.toLowerCase().includes(needleLower)) {
      matches.push({
        path: relPath,
        line: idx + 1,
        snippet: line,
      });
    }
  }
}

/** A sandboxed local Markdown workspace rooted at a canonical directory. */
export class Workspace {
  readonly root: string;

  private constructor(root: string) {
    this.root = root;
  }

  /** Opens a workspace at `rootPath`, canonicalizing it and verifying it is a directory. */
  static open(rootPath: string): Workspace {
    let canonical: string;
    try {
      canonical = fs.realpathSync(rootPath);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw WorkspaceError.invalidWorkspaceRoot(rootPath, reason);
    }

    try {
      if (!fs.statSync(canonical).isDirectory()) {
        throw WorkspaceError.invalidWorkspaceRoot(rootPath, "path is not a directory");
      }
    } catch (err) {
      if (err instanceof WorkspaceError) {
        throw err;
      }
      const reason = err instanceof Error ? err.message : String(err);
      throw WorkspaceError.invalidWorkspaceRoot(rootPath, reason);
    }

    return new Workspace(canonical);
  }

  /**
   * Lists all `.md` files and subdirectories (including empty directories) under
   * the workspace (or an optional `subpath`), returning sorted forward-slash
   * paths relative to `root`.
   */
  listTree(subpath?: string): WorkspaceTree {
    let startDir: string;
    if (!subpath || subpath === ".") {
      startDir = this.root;
    } else {
      const resolved = sandbox.resolveExisting(this.root, subpath);
      if (!fs.statSync(resolved).isDirectory()) {
        throw WorkspaceError.notADirectory(subpath);
      }
      startDir = resolved;
    }

    const visitedDirs = new Set<string>([startDir]);
    const files = new Set<string>();
    const folders = new Set<string>();
    this.walkTree(startDir, visitedDirs, files, folders);

    const sortedFiles = Array.from(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const sortedFolders = Array.from(folders).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const fileNodes: WorkspaceFileNode[] = sortedFiles.map((filePath) => ({
      path: filePath,
      kind: sandbox.getFileKind(filePath) ?? "markdown",
    }));

    return {
      files: sortedFiles,
      folders: sortedFolders,
      fileNodes,
    };
  }

  /**
   * Lists all `.md` files under the workspace (or an optional `subpath`),
   * returning sorted, forward-slash paths relative to `root`.
   */
  listFiles(subpath?: string): string[] {
    return this.listTree(subpath).files;
  }

  /** Performs a case-insensitive substring search across all `.md` files in the workspace. */
  searchFiles(query: string): SearchMatch[] {
    if (query.length === 0) {
      return [];
    }

    const needle = query.toLowerCase();
    const matches: SearchMatch[] = [];

    for (const relPath of this.listFiles()) {
      if (!sandbox.isMarkdownPath(relPath)) {
        continue;
      }
      let resolved: string;
      try {
        resolved = sandbox.resolveExisting(this.root, relPath);
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "NotFound") {
          continue;
        }
        throw err;
      }

      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(resolved);
      } catch (err) {
        if (getErrnoCode(err) === "ENOENT") {
          continue;
        }
        throw WorkspaceError.io(resolved, err);
      }

      // Skip non-UTF-8 files rather than aborting a workspace-wide search.
      let content: string;
      try {
        content = utf8Decoder.decode(bytes);
      } catch {
        continue;
      }

      matchContentLines(relPath, content, needle, matches);
    }

    return matches;
  }

  /** Reads a supported workspace file (`.md` or `.excalidraw`) from disk inside the workspace sandbox. */
  readFile(relPath: string): string {
    const canonical = sandbox.resolveExisting(this.root, relPath);
    if (!fs.statSync(canonical).isFile()) {
      throw WorkspaceError.notAFile(relPath);
    }
    sandbox.ensureMatchingSupportedFilePaths(relPath, canonical, relPath);

    try {
      return fs.readFileSync(canonical, "utf8");
    } catch (err) {
      throw WorkspaceError.io(canonical, err);
    }
  }

  /**
   * Atomically writes a supported workspace file (`.md` or `.excalidraw`) inside the
   * workspace sandbox, creating missing parent directories within the workspace if needed.
   *
   * Intended for user-initiated saves and approved proposals only; MCP tools
   * must never call this directly.
   */
  saveFile(relPath: string, content: string): void {
    const target = sandbox.resolveForWrite(this.root, relPath);
    try {
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        throw WorkspaceError.notAFile(relPath);
      }
    } catch (err) {
      if (err instanceof WorkspaceError) {
        throw err;
      }
      throw WorkspaceError.io(target, err);
    }

    sandbox.ensureMatchingSupportedFilePaths(relPath, target, relPath);

    const parent = path.dirname(target);
    if (!parent || parent === target) {
      throw WorkspaceError.pathOutsideRoot(relPath);
    }

    if (!fs.existsSync(parent)) {
      try {
        fs.mkdirSync(parent, { recursive: true });
      } catch (err) {
        throw WorkspaceError.io(parent, err);
      }
    }

    let canonicalParent: string;
    try {
      canonicalParent = fs.realpathSync(parent);
    } catch (err) {
      throw WorkspaceError.io(parent, err);
    }
    if (!sandbox.isInsideRoot(this.root, canonicalParent)) {
      throw WorkspaceError.pathOutsideRoot(relPath);
    }

    const fileName = path.basename(target);
    if (!fileName) {
      throw WorkspaceError.notAFile(relPath);
    }
    const finalPath = path.join(canonicalParent, fileName);

    writeFileAtomically(finalPath, content, {
      parentDir: canonicalParent,
      createParentDir: false,
      // Leading dot keeps temporary files invisible to `.md` listing and watchers.
      tempPrefix: ".saphren-tmp",
      mapError: WorkspaceError.io,
    });
  }

  /**
   * Renames an existing `.md` file in place within its current directory inside
   * the workspace sandbox.
   *
   * Rejects invalid filenames, cross-directory paths, non-`.md` extensions, and
   * collisions with other existing entries (including case-insensitive collisions),
   * while supporting case-only renames of the same file on case-insensitive filesystems.
   */
  renameFile(oldRelPath: string, newFileName: string): RenameWorkspaceFileResult {
    const normalizedOld = sandbox.normalizeRelative(oldRelPath).split(path.sep).join("/");
    const canonicalSource = sandbox.resolveExisting(this.root, oldRelPath);
    if (!fs.statSync(canonicalSource).isFile()) {
      throw WorkspaceError.notAFile(oldRelPath);
    }
    sandbox.ensureMatchingSupportedFilePaths(oldRelPath, canonicalSource, oldRelPath);

    const validatedName = sandbox.validateRenameFileName(newFileName);
    const slashIndex = normalizedOld.lastIndexOf("/");
    const oldDirRel = slashIndex === -1 ? "" : normalizedOld.slice(0, slashIndex);
    const oldFileName = slashIndex === -1 ? normalizedOld : normalizedOld.slice(slashIndex + 1);
    const newRelPath = oldDirRel ? `${oldDirRel}/${validatedName}` : validatedName;

    if (oldFileName === validatedName) {
      return {
        oldPath: normalizedOld,
        newPath: normalizedOld,
        canonicalPath: canonicalSource,
        changed: false,
      };
    }

    const canonicalParent = oldDirRel
      ? sandbox.resolveExisting(this.root, oldDirRel)
      : this.root;
    const sourcePath = path.join(canonicalParent, oldFileName);
    const destPath = path.join(canonicalParent, validatedName);

    let sourceStat: fs.Stats;
    try {
      sourceStat = fs.lstatSync(sourcePath);
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        throw WorkspaceError.notFound(oldRelPath);
      }
      throw WorkspaceError.io(sourcePath, err);
    }

    let entries: string[];
    try {
      entries = fs.readdirSync(canonicalParent);
    } catch (err) {
      throw WorkspaceError.io(canonicalParent, err);
    }

    if (entries.includes(validatedName)) {
      throw WorkspaceError.alreadyExists(newRelPath);
    }

    const isCaseOnlyNameChange = oldFileName.toLowerCase() === validatedName.toLowerCase();

    let destStat: fs.Stats | null = null;
    try {
      destStat = fs.lstatSync(destPath);
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") {
        throw WorkspaceError.io(destPath, err);
      }
    }

    if (destStat !== null) {
      const sameFileOnCaseInsensitiveFs =
        isCaseOnlyNameChange &&
        destStat.dev === sourceStat.dev &&
        destStat.ino === sourceStat.ino;
      if (!sameFileOnCaseInsensitiveFs) {
        throw WorkspaceError.alreadyExists(newRelPath);
      }
    }

    try {
      fs.renameSync(sourcePath, destPath);
    } catch (err) {
      throw WorkspaceError.io(destPath, err);
    }

    // Some case-insensitive filesystems treat a direct case-only rename as a no-op;
    // verify the directory listing and fall back to a two-step rename via a hidden sibling.
    if (isCaseOnlyNameChange) {
      let updatedEntries: string[];
      try {
        updatedEntries = fs.readdirSync(canonicalParent);
      } catch (err) {
        throw WorkspaceError.io(canonicalParent, err);
      }

      if (!updatedEntries.includes(validatedName)) {
        const tmpPath = reserveTempSiblingPath(canonicalParent, ".saphren-rename-");
        try {
          fs.renameSync(sourcePath, tmpPath);
        } catch (err) {
          throw WorkspaceError.io(tmpPath, err);
        }
        try {
          fs.renameSync(tmpPath, destPath);
        } catch (err) {
          try {
            fs.renameSync(tmpPath, sourcePath);
          } catch {
            // Best-effort rollback if second rename fails.
          }
          throw WorkspaceError.io(destPath, err);
        }
      }
    }

    const canonicalDest = sandbox.resolveExisting(this.root, newRelPath);
    return {
      oldPath: normalizedOld,
      newPath: newRelPath,
      canonicalPath: canonicalDest,
      changed: true,
    };
  }

  /**
   * Immediately creates a new untitled file inside `parentDir` (defaults to workspace root):
   * - `kind === "markdown"` (default): empty `Untitled.md` (or `Untitled 1.md`, ...)
   * - `kind === "board"`: valid empty Excalidraw JSON in `Untitled.excalidraw` (or `Untitled 1.excalidraw`, ...)
   *
   * Enforces workspace sandbox boundaries and uses exclusive creation (`wx`) so an
   * existing file is never overwritten.
   */
  createUntitledFile(
    parentDir?: string,
    kind: WorkspaceFileKind = "markdown",
  ): CreateWorkspaceFileResult {
    const { parentRel, canonicalParent } = this.resolveParentDirectory(parentDir);
    const ext = kind === "board" ? ".excalidraw" : ".md";
    const initialContent = kind === "board" ? EMPTY_EXCALIDRAW_TEMPLATE : "";

    let entries: string[];
    try {
      entries = fs.readdirSync(canonicalParent);
    } catch (err) {
      throw WorkspaceError.io(canonicalParent, err);
    }
    const existingLower = new Set(entries.map((entry) => entry.toLowerCase()));

    for (let suffix = 0; ; suffix += 1) {
      const fileName =
        suffix === 0 ? `${UNTITLED_BASE_NAME}${ext}` : `${UNTITLED_BASE_NAME} ${suffix}${ext}`;
      if (existingLower.has(fileName.toLowerCase())) {
        continue;
      }

      const candidatePath = path.join(canonicalParent, fileName);
      let fd: number;
      try {
        fd = fs.openSync(candidatePath, "wx");
      } catch (err) {
        if (getErrnoCode(err) === "EEXIST") {
          existingLower.add(fileName.toLowerCase());
          continue;
        }
        throw WorkspaceError.io(candidatePath, err);
      }

      let writeSucceeded = false;
      try {
        if (initialContent.length > 0) {
          fs.writeFileSync(fd, initialContent, "utf8");
        }
        writeSucceeded = true;
      } catch (err) {
        throw WorkspaceError.io(candidatePath, err);
      } finally {
        try {
          fs.closeSync(fd);
        } catch (closeErr) {
          if (writeSucceeded) {
            throw WorkspaceError.io(candidatePath, closeErr);
          }
        }
        if (!writeSucceeded) {
          try {
            fs.unlinkSync(candidatePath);
          } catch {
            // Best-effort cleanup if writing initial board template fails.
          }
        }
      }

      const relPath = parentRel ? `${parentRel}/${fileName}` : fileName;
      const canonicalPath = sandbox.resolveExisting(this.root, relPath);
      return { path: relPath, canonicalPath };
    }
  }

  /**
   * Immediately creates an empty directory named `Untitled` (or `Untitled 1`,
   * `Untitled 2`, ... on collision) inside `parentDir` (defaults to workspace root).
   */
  createUntitledFolder(parentDir?: string): CreateWorkspaceFolderResult {
    const { parentRel, canonicalParent } = this.resolveParentDirectory(parentDir);

    let entries: string[];
    try {
      entries = fs.readdirSync(canonicalParent);
    } catch (err) {
      throw WorkspaceError.io(canonicalParent, err);
    }
    const existingLower = new Set(entries.map((entry) => entry.toLowerCase()));

    for (let suffix = 0; ; suffix += 1) {
      const folderName = suffix === 0 ? UNTITLED_BASE_NAME : `${UNTITLED_BASE_NAME} ${suffix}`;
      if (existingLower.has(folderName.toLowerCase())) {
        continue;
      }

      const candidatePath = path.join(canonicalParent, folderName);
      try {
        fs.mkdirSync(candidatePath);
      } catch (err) {
        if (getErrnoCode(err) === "EEXIST") {
          existingLower.add(folderName.toLowerCase());
          continue;
        }
        throw WorkspaceError.io(candidatePath, err);
      }

      const relPath = parentRel ? `${parentRel}/${folderName}` : folderName;
      const canonicalPath = sandbox.resolveExisting(this.root, relPath);
      return { path: relPath, canonicalPath };
    }
  }

  /**
   * Inspects the filesystem state of a workspace-relative creation target without
   * mutating disk, enforcing sandbox boundaries and case-insensitive sibling checks.
   */
  inspectCreateTarget(relPath: string): CreateTargetInspection {
    const normalizedPath = sandbox.normalizeRelative(relPath).split(path.sep).join("/");
    let resolvedPath: string;
    try {
      resolvedPath = sandbox.resolveForWrite(this.root, normalizedPath);
    } catch (err) {
      if (err instanceof WorkspaceError && err.code === "NotADirectory") {
        return { status: "ancestor_not_directory", normalizedPath };
      }
      throw err;
    }

    let lstat: fs.Stats | null = null;
    try {
      lstat = fs.lstatSync(resolvedPath);
    } catch (err) {
      const code = getErrnoCode(err);
      if (code === "ENOTDIR") {
        return { status: "ancestor_not_directory", normalizedPath };
      }
      if (code !== "ENOENT") {
        throw WorkspaceError.io(resolvedPath, err);
      }
    }

    if (lstat !== null) {
      let stat = lstat;
      if (lstat.isSymbolicLink()) {
        try {
          stat = fs.statSync(resolvedPath);
        } catch (err) {
          if (getErrnoCode(err) === "ENOENT") {
            return { status: "exists_file", normalizedPath, resolvedPath };
          }
          throw WorkspaceError.io(resolvedPath, err);
        }
      }
      return stat.isDirectory()
        ? { status: "exists_directory", normalizedPath, resolvedPath }
        : { status: "exists_file", normalizedPath, resolvedPath };
    }

    // Check for case-insensitive collisions along the existing parent chain so
    // behavior stays consistent between case-sensitive and case-insensitive filesystems.
    const parentDir = path.dirname(resolvedPath);
    const leafName = path.basename(resolvedPath);
    if (parentDir && parentDir !== resolvedPath) {
      try {
        const parentStat = fs.statSync(parentDir);
        if (parentStat.isDirectory()) {
          const sibling = fs
            .readdirSync(parentDir)
            .find((entry) => entry.toLowerCase() === leafName.toLowerCase());
          if (sibling !== undefined) {
            const siblingPath = path.join(parentDir, sibling);
            const siblingStat = fs.statSync(siblingPath);
            return siblingStat.isDirectory()
              ? { status: "exists_directory", normalizedPath, resolvedPath }
              : { status: "exists_file", normalizedPath, resolvedPath };
          }
        }
      } catch (err) {
        const code = getErrnoCode(err);
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          throw WorkspaceError.io(parentDir, err);
        }
      }
    }

    return { status: "available", normalizedPath, resolvedPath };
  }

  /**
   * Creates a directory (and any missing parent directories) inside the workspace
   * sandbox. Intended for user-initiated or user-approved operations only.
   */
  createFolder(relPath: string): CreateWorkspaceFolderResult {
    const normalized = sandbox.validateNewFolderPath(relPath);
    const inspection = this.inspectCreateTarget(normalized);
    if (inspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(normalized);
    }
    if (inspection.status === "exists_file" || inspection.status === "exists_directory") {
      throw WorkspaceError.alreadyExists(normalized);
    }

    try {
      fs.mkdirSync(inspection.resolvedPath, { recursive: true });
    } catch (err) {
      throw WorkspaceError.io(inspection.resolvedPath, err);
    }

    const canonicalPath = sandbox.resolveExisting(this.root, normalized);
    if (!fs.statSync(canonicalPath).isDirectory()) {
      throw WorkspaceError.notADirectory(normalized);
    }

    return { path: normalized, canonicalPath };
  }

  /**
   * Renames an existing directory in place within its parent directory inside
   * the workspace sandbox.
   *
   * Rejects workspace root, invalid names, cross-directory paths, and collisions
   * with other existing entries while supporting case-only renames on
   * case-insensitive filesystems.
   */
  renameFolder(oldRelDir: string, newFolderName: string): RenameWorkspaceFolderResult {
    const normalizedOld = sandbox.normalizeRelative(oldRelDir).split(path.sep).join("/");
    if (normalizedOld.length === 0) {
      throw WorkspaceError.invalidFileName(oldRelDir, "cannot rename workspace root");
    }

    const canonicalSource = sandbox.resolveExisting(this.root, oldRelDir);
    if (!fs.statSync(canonicalSource).isDirectory()) {
      throw WorkspaceError.notADirectory(oldRelDir);
    }

    const validatedName = sandbox.validateFolderName(newFolderName);
    const slashIndex = normalizedOld.lastIndexOf("/");
    const oldDirRel = slashIndex === -1 ? "" : normalizedOld.slice(0, slashIndex);
    const oldFolderName = slashIndex === -1 ? normalizedOld : normalizedOld.slice(slashIndex + 1);
    const newRelPath = oldDirRel ? `${oldDirRel}/${validatedName}` : validatedName;

    if (oldFolderName === validatedName) {
      return {
        oldPath: normalizedOld,
        newPath: normalizedOld,
        canonicalPath: canonicalSource,
        changed: false,
      };
    }

    const canonicalParent = oldDirRel
      ? sandbox.resolveExisting(this.root, oldDirRel)
      : this.root;
    const sourcePath = path.join(canonicalParent, oldFolderName);
    const destPath = path.join(canonicalParent, validatedName);

    let sourceStat: fs.Stats;
    try {
      sourceStat = fs.lstatSync(sourcePath);
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        throw WorkspaceError.notFound(oldRelDir);
      }
      throw WorkspaceError.io(sourcePath, err);
    }

    let entries: string[];
    try {
      entries = fs.readdirSync(canonicalParent);
    } catch (err) {
      throw WorkspaceError.io(canonicalParent, err);
    }

    if (entries.includes(validatedName)) {
      throw WorkspaceError.alreadyExists(newRelPath);
    }

    const isCaseOnlyNameChange = oldFolderName.toLowerCase() === validatedName.toLowerCase();

    let destStat: fs.Stats | null = null;
    try {
      destStat = fs.lstatSync(destPath);
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") {
        throw WorkspaceError.io(destPath, err);
      }
    }

    if (destStat !== null) {
      const sameDirOnCaseInsensitiveFs =
        isCaseOnlyNameChange &&
        destStat.dev === sourceStat.dev &&
        destStat.ino === sourceStat.ino;
      if (!sameDirOnCaseInsensitiveFs) {
        throw WorkspaceError.alreadyExists(newRelPath);
      }
    }

    try {
      fs.renameSync(sourcePath, destPath);
    } catch (err) {
      throw WorkspaceError.io(destPath, err);
    }

    // Some case-insensitive filesystems treat a direct case-only rename as a no-op;
    // verify the directory listing and fall back to a two-step rename via a hidden sibling.
    if (isCaseOnlyNameChange) {
      let updatedEntries: string[];
      try {
        updatedEntries = fs.readdirSync(canonicalParent);
      } catch (err) {
        throw WorkspaceError.io(canonicalParent, err);
      }

      if (!updatedEntries.includes(validatedName)) {
        const tmpPath = reserveTempSiblingPath(canonicalParent, ".saphren-rename-");
        try {
          fs.renameSync(sourcePath, tmpPath);
        } catch (err) {
          throw WorkspaceError.io(tmpPath, err);
        }
        try {
          fs.renameSync(tmpPath, destPath);
        } catch (err) {
          try {
            fs.renameSync(tmpPath, sourcePath);
          } catch {
            // Best-effort rollback if second rename fails.
          }
          throw WorkspaceError.io(destPath, err);
        }
      }
    }

    const canonicalDest = sandbox.resolveExisting(this.root, newRelPath);
    return {
      oldPath: normalizedOld,
      newPath: newRelPath,
      canonicalPath: canonicalDest,
      changed: true,
    };
  }

  /**
   * Moves an existing `.md` file into `destParentDir` (`""` or `"."` for workspace root)
   * inside the workspace sandbox.
   *
   * No-ops cleanly if the file is already in `destParentDir`, and rejects collisions
   * with existing entries at the destination.
   */
  moveFile(oldRelPath: string, destParentDir = ""): MoveWorkspaceFileResult {
    const normalizedOld = sandbox.normalizeRelative(oldRelPath).split(path.sep).join("/");
    if (normalizedOld.length === 0) {
      throw WorkspaceError.invalidMove(oldRelPath, "cannot move workspace root");
    }

    const canonicalSource = sandbox.resolveExisting(this.root, oldRelPath);
    if (!fs.statSync(canonicalSource).isFile()) {
      throw WorkspaceError.notAFile(oldRelPath);
    }
    sandbox.ensureMatchingSupportedFilePaths(oldRelPath, canonicalSource, oldRelPath);

    const { parentRel: destDirRel, canonicalParent: canonicalDestParent } =
      this.resolveParentDirectory(destParentDir);

    const slashIndex = normalizedOld.lastIndexOf("/");
    const oldDirRel = slashIndex === -1 ? "" : normalizedOld.slice(0, slashIndex);
    const fileName = slashIndex === -1 ? normalizedOld : normalizedOld.slice(slashIndex + 1);

    const canonicalOldParent = oldDirRel
      ? sandbox.resolveExisting(this.root, oldDirRel)
      : this.root;

    if (oldDirRel === destDirRel || canonicalOldParent === canonicalDestParent) {
      return {
        oldPath: normalizedOld,
        newPath: normalizedOld,
        canonicalPath: canonicalSource,
        changed: false,
      };
    }

    const newRelPath = destDirRel ? `${destDirRel}/${fileName}` : fileName;
    const sourcePath = path.join(canonicalOldParent, fileName);
    const destPath = path.join(canonicalDestParent, fileName);

    this.assertEntryExistsAndDestAvailable(
      oldRelPath,
      newRelPath,
      sourcePath,
      canonicalDestParent,
      destPath,
      fileName,
    );

    try {
      fs.renameSync(sourcePath, destPath);
    } catch (err) {
      throw WorkspaceError.io(destPath, err);
    }

    const canonicalDest = sandbox.resolveExisting(this.root, newRelPath);
    return {
      oldPath: normalizedOld,
      newPath: newRelPath,
      canonicalPath: canonicalDest,
      changed: true,
    };
  }

  /**
   * Moves an existing directory into `destParentDir` (`""` or `"."` for workspace root)
   * inside the workspace sandbox.
   *
   * Blocks moving workspace root, moving a folder into itself or any of its subfolders,
   * and collisions at the destination. No-ops cleanly if already in `destParentDir`.
   */
  moveFolder(oldRelDir: string, destParentDir = ""): MoveWorkspaceFolderResult {
    const normalizedOld = sandbox.normalizeRelative(oldRelDir).split(path.sep).join("/");
    if (normalizedOld.length === 0) {
      throw WorkspaceError.invalidMove(oldRelDir, "cannot move workspace root");
    }

    const canonicalSource = sandbox.resolveExisting(this.root, oldRelDir);
    if (!fs.statSync(canonicalSource).isDirectory()) {
      throw WorkspaceError.notADirectory(oldRelDir);
    }

    const { parentRel: destDirRel, canonicalParent: canonicalDestParent } =
      this.resolveParentDirectory(destParentDir);

    if (
      destDirRel === normalizedOld ||
      destDirRel.startsWith(`${normalizedOld}/`) ||
      sandbox.isInsideRoot(canonicalSource, canonicalDestParent)
    ) {
      throw WorkspaceError.invalidMove(
        oldRelDir,
        "cannot move a folder into itself or one of its subfolders",
      );
    }

    const slashIndex = normalizedOld.lastIndexOf("/");
    const oldDirRel = slashIndex === -1 ? "" : normalizedOld.slice(0, slashIndex);
    const folderName = slashIndex === -1 ? normalizedOld : normalizedOld.slice(slashIndex + 1);

    const canonicalOldParent = oldDirRel
      ? sandbox.resolveExisting(this.root, oldDirRel)
      : this.root;

    if (oldDirRel === destDirRel || canonicalOldParent === canonicalDestParent) {
      return {
        oldPath: normalizedOld,
        newPath: normalizedOld,
        canonicalPath: canonicalSource,
        changed: false,
      };
    }

    const newRelPath = destDirRel ? `${destDirRel}/${folderName}` : folderName;
    const sourcePath = path.join(canonicalOldParent, folderName);
    const destPath = path.join(canonicalDestParent, folderName);

    this.assertEntryExistsAndDestAvailable(
      oldRelDir,
      newRelPath,
      sourcePath,
      canonicalDestParent,
      destPath,
      folderName,
    );

    try {
      fs.renameSync(sourcePath, destPath);
    } catch (err) {
      throw WorkspaceError.io(destPath, err);
    }

    const canonicalDest = sandbox.resolveExisting(this.root, newRelPath);
    return {
      oldPath: normalizedOld,
      newPath: newRelPath,
      canonicalPath: canonicalDest,
      changed: true,
    };
  }

  /**
   * Validates and resolves a `.md` file or directory inside the workspace sandbox
   * (used for OS reveal and trash operations).
   */
  resolveEntryTarget(relPath: string, kind: DeleteEntryKind): ResolvedDeleteTarget {
    const normalized = sandbox.normalizeRelative(relPath).split(path.sep).join("/");
    if (normalized.length === 0) {
      throw WorkspaceError.invalidFileName(relPath, "cannot target workspace root");
    }

    const canonicalPath = sandbox.resolveExisting(this.root, relPath);
    const stat = fs.statSync(canonicalPath);
    if (kind === "file") {
      if (!stat.isFile()) {
        throw WorkspaceError.notAFile(relPath);
      }
      sandbox.ensureMatchingSupportedFilePaths(relPath, canonicalPath, relPath);
    } else if (!stat.isDirectory()) {
      throw WorkspaceError.notADirectory(relPath);
    }

    const slashIndex = normalized.lastIndexOf("/");
    const parentRel = slashIndex === -1 ? "" : normalized.slice(0, slashIndex);
    const entryName = slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
    const canonicalParent = parentRel
      ? sandbox.resolveExisting(this.root, parentRel)
      : this.root;
    const targetPath = path.join(canonicalParent, entryName);

    if (!sandbox.isInsideRoot(this.root, targetPath)) {
      throw WorkspaceError.pathOutsideRoot(relPath);
    }

    try {
      fs.lstatSync(targetPath);
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        throw WorkspaceError.notFound(relPath);
      }
      throw WorkspaceError.io(targetPath, err);
    }

    return {
      normalizedPath: normalized,
      canonicalPath,
      targetPath,
    };
  }

  /**
   * Validates and resolves a `.md` file or directory inside the workspace sandbox
   * before sending it to the OS trash.
   */
  resolveDeleteTarget(relPath: string, kind: DeleteEntryKind): ResolvedDeleteTarget {
    return this.resolveEntryTarget(relPath, kind);
  }

  /**
   * Inspects an existing visible file (`.md`) or directory inside the workspace sandbox.
   * Rejects workspace root, hidden dotfiles/folders (e.g. `.git`), `node_modules`, and non-`.md` files.
   */
  inspectExistingEntry(relPath: string): ExistingEntryInfo {
    const normalizedPath = sandbox.validateVisibleEntryPath(relPath);
    const canonicalPath = sandbox.resolveExisting(this.root, normalizedPath);

    let stat: fs.Stats;
    try {
      stat = fs.statSync(canonicalPath);
    } catch (err) {
      throw WorkspaceError.io(canonicalPath, err);
    }

    if (stat.isDirectory()) {
      return { normalizedPath, canonicalPath, kind: "folder" };
    }
    if (stat.isFile()) {
      sandbox.ensureMatchingSupportedFilePaths(normalizedPath, canonicalPath, relPath);
      return { normalizedPath, canonicalPath, kind: "file" };
    }
    throw WorkspaceError.notAFile(relPath);
  }

  /**
   * Counts all nested visible files and subfolders inside a sandboxed directory
   * (excluding dotfiles, `node_modules`, and symlink escapes) for destructive delete guardrails.
   */
  countFolderContents(relPath: string): FolderContentSummary {
    const normalized = sandbox.validateVisibleEntryPath(relPath);
    const canonicalDir = sandbox.resolveExisting(this.root, normalized);
    if (!fs.statSync(canonicalDir).isDirectory()) {
      throw WorkspaceError.notADirectory(relPath);
    }

    let fileCount = 0;
    let folderCount = 0;
    const visitedDirs = new Set<string>([canonicalDir]);

    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        throw WorkspaceError.io(dir, err);
      }

      for (const entry of entries) {
        if (entry.name.startsWith(".")) {
          continue;
        }
        const entryPath = path.join(dir, entry.name);
        let canonical: string;
        try {
          canonical = fs.realpathSync(entryPath);
        } catch {
          continue;
        }
        if (!sandbox.isInsideRoot(this.root, canonical)) {
          continue;
        }

        let stat: fs.Stats;
        try {
          stat = fs.statSync(canonical);
        } catch {
          continue;
        }

        if (stat.isDirectory()) {
          if (IGNORED_DIR_NAMES.has(entry.name)) {
            continue;
          }
          if (!visitedDirs.has(canonical)) {
            visitedDirs.add(canonical);
            folderCount += 1;
            walk(canonical);
          }
        } else if (stat.isFile()) {
          fileCount += 1;
        }
      }
    };

    walk(canonicalDir);
    return { fileCount, folderCount };
  }

  /**
   * Moves and/or renames an existing `.md` file or directory from `fromRelPath` to
   * `toRelPath` inside the workspace sandbox, creating missing destination parent
   * directories via `mkdir -p`.
   *
   * Enforces `.md` on file targets, blocks moving a folder into itself or a descendant,
   * prevents overwriting existing destinations, and supports case-only leaf renames.
   */
  moveEntry(
    fromRelPath: string,
    toRelPath: string,
    expectedKind: DeleteEntryKind,
  ): MoveWorkspaceEntryResult {
    const normalizedFrom = sandbox.validateVisibleEntryPath(fromRelPath);
    const canonicalSource = sandbox.resolveExisting(this.root, normalizedFrom);

    let canonicalStat: fs.Stats;
    try {
      canonicalStat = fs.statSync(canonicalSource);
    } catch (err) {
      throw WorkspaceError.io(canonicalSource, err);
    }

    if (expectedKind === "file") {
      if (!canonicalStat.isFile()) {
        throw WorkspaceError.notAFile(fromRelPath);
      }
      sandbox.ensureMatchingSupportedFilePaths(normalizedFrom, canonicalSource, fromRelPath);
    } else if (!canonicalStat.isDirectory()) {
      throw WorkspaceError.notADirectory(fromRelPath);
    }

    const normalizedTo =
      expectedKind === "file"
        ? sandbox.validateNewFilePath(toRelPath)
        : sandbox.validateNewFolderPath(toRelPath);

    if (normalizedFrom === normalizedTo) {
      return {
        oldPath: normalizedFrom,
        newPath: normalizedFrom,
        canonicalPath: canonicalSource,
        kind: expectedKind,
        changed: false,
      };
    }

    if (
      expectedKind === "folder" &&
      (normalizedTo.toLowerCase() === normalizedFrom.toLowerCase()
        ? false
        : normalizedTo.toLowerCase().startsWith(`${normalizedFrom.toLowerCase()}/`))
    ) {
      throw WorkspaceError.invalidMove(
        fromRelPath,
        "cannot move a folder into itself or one of its subfolders",
      );
    }

    const fromSlash = normalizedFrom.lastIndexOf("/");
    const fromParentRel = fromSlash === -1 ? "" : normalizedFrom.slice(0, fromSlash);
    const fromLeaf = fromSlash === -1 ? normalizedFrom : normalizedFrom.slice(fromSlash + 1);

    const toSlash = normalizedTo.lastIndexOf("/");
    const toParentRel = toSlash === -1 ? "" : normalizedTo.slice(0, toSlash);
    const toLeaf = toSlash === -1 ? normalizedTo : normalizedTo.slice(toSlash + 1);

    const canonicalFromParent = fromParentRel
      ? sandbox.resolveExisting(this.root, fromParentRel)
      : this.root;
    const sourcePath = path.join(canonicalFromParent, fromLeaf);

    let sourceStat: fs.Stats;
    try {
      sourceStat = fs.lstatSync(sourcePath);
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        throw WorkspaceError.notFound(fromRelPath);
      }
      throw WorkspaceError.io(sourcePath, err);
    }

    const isCaseOnlyLeafRename =
      fromParentRel === toParentRel &&
      fromLeaf.toLowerCase() === toLeaf.toLowerCase() &&
      fromLeaf !== toLeaf;

    const inspection = this.inspectCreateTarget(normalizedTo);
    if (inspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(toRelPath);
    }
    if (
      (inspection.status === "exists_file" || inspection.status === "exists_directory") &&
      !isCaseOnlyLeafRename
    ) {
      throw WorkspaceError.alreadyExists(normalizedTo);
    }

    const resolvedDest = sandbox.resolveForWrite(this.root, normalizedTo);
    const destParent = path.dirname(resolvedDest);
    if (!destParent || destParent === resolvedDest) {
      throw WorkspaceError.pathOutsideRoot(toRelPath);
    }

    if (!fs.existsSync(destParent)) {
      try {
        fs.mkdirSync(destParent, { recursive: true });
      } catch (err) {
        throw WorkspaceError.io(destParent, err);
      }
    }

    let canonicalDestParent: string;
    try {
      canonicalDestParent = fs.realpathSync(destParent);
    } catch (err) {
      throw WorkspaceError.io(destParent, err);
    }
    if (!sandbox.isInsideRoot(this.root, canonicalDestParent)) {
      throw WorkspaceError.pathOutsideRoot(toRelPath);
    }
    if (!fs.statSync(canonicalDestParent).isDirectory()) {
      throw WorkspaceError.notADirectory(toRelPath);
    }

    if (expectedKind === "folder" && sandbox.isInsideRoot(canonicalSource, canonicalDestParent)) {
      throw WorkspaceError.invalidMove(
        fromRelPath,
        "cannot move a folder into itself or one of its subfolders",
      );
    }

    const destPath = path.join(canonicalDestParent, toLeaf);

    let destEntries: string[];
    try {
      destEntries = fs.readdirSync(canonicalDestParent);
    } catch (err) {
      throw WorkspaceError.io(canonicalDestParent, err);
    }
    if (destEntries.includes(toLeaf)) {
      throw WorkspaceError.alreadyExists(normalizedTo);
    }

    let destStat: fs.Stats | null = null;
    try {
      destStat = fs.lstatSync(destPath);
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") {
        throw WorkspaceError.io(destPath, err);
      }
    }
    if (destStat !== null) {
      const sameEntryOnCaseInsensitiveFs =
        isCaseOnlyLeafRename &&
        destStat.dev === sourceStat.dev &&
        destStat.ino === sourceStat.ino;
      if (!sameEntryOnCaseInsensitiveFs) {
        throw WorkspaceError.alreadyExists(normalizedTo);
      }
    }

    try {
      fs.renameSync(sourcePath, destPath);
    } catch (err) {
      throw WorkspaceError.io(destPath, err);
    }

    if (isCaseOnlyLeafRename) {
      let updatedEntries: string[];
      try {
        updatedEntries = fs.readdirSync(canonicalDestParent);
      } catch (err) {
        throw WorkspaceError.io(canonicalDestParent, err);
      }
      if (!updatedEntries.includes(toLeaf)) {
        const tmpPath = reserveTempSiblingPath(canonicalDestParent, ".saphren-rename-");
        try {
          fs.renameSync(sourcePath, tmpPath);
        } catch (err) {
          throw WorkspaceError.io(tmpPath, err);
        }
        try {
          fs.renameSync(tmpPath, destPath);
        } catch (err) {
          try {
            fs.renameSync(tmpPath, sourcePath);
          } catch {
            // Best-effort rollback if second rename fails.
          }
          throw WorkspaceError.io(destPath, err);
        }
      }
    }

    const canonicalDest = sandbox.resolveExisting(this.root, normalizedTo);
    return {
      oldPath: normalizedFrom,
      newPath: normalizedTo,
      canonicalPath: canonicalDest,
      kind: expectedKind,
      changed: true,
    };
  }

  private assertEntryExistsAndDestAvailable(
    oldRelPath: string,
    newRelPath: string,
    sourcePath: string,
    canonicalDestParent: string,
    destPath: string,
    entryName: string,
  ): void {
    try {
      fs.lstatSync(sourcePath);
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        throw WorkspaceError.notFound(oldRelPath);
      }
      throw WorkspaceError.io(sourcePath, err);
    }

    let entries: string[];
    try {
      entries = fs.readdirSync(canonicalDestParent);
    } catch (err) {
      throw WorkspaceError.io(canonicalDestParent, err);
    }

    if (entries.includes(entryName)) {
      throw WorkspaceError.alreadyExists(newRelPath);
    }

    try {
      fs.lstatSync(destPath);
      throw WorkspaceError.alreadyExists(newRelPath);
    } catch (err) {
      if (err instanceof WorkspaceError) {
        throw err;
      }
      if (getErrnoCode(err) !== "ENOENT") {
        throw WorkspaceError.io(destPath, err);
      }
    }
  }

  private resolveParentDirectory(parentDir?: string): {
    parentRel: string;
    canonicalParent: string;
  } {
    if (!parentDir || parentDir === ".") {
      return { parentRel: "", canonicalParent: this.root };
    }
    const normalized = sandbox.normalizeRelative(parentDir).split(path.sep).join("/");
    if (normalized.length === 0) {
      return { parentRel: "", canonicalParent: this.root };
    }
    const canonicalParent = sandbox.resolveExisting(this.root, parentDir);
    if (!fs.statSync(canonicalParent).isDirectory()) {
      throw WorkspaceError.notADirectory(parentDir);
    }
    return { parentRel: normalized, canonicalParent };
  }

  private walkTree(
    dir: string,
    visitedDirs: Set<string>,
    files: Set<string>,
    folders: Set<string>,
  ): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      throw WorkspaceError.io(dir, err);
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }

      const entryPath = path.join(dir, entry.name);
      // Skip broken symlinks or entries that vanish mid-traversal.
      let canonical: string;
      try {
        canonical = fs.realpathSync(entryPath);
      } catch {
        continue;
      }

      // Never leak or traverse targets outside the workspace root.
      if (!sandbox.isInsideRoot(this.root, canonical)) {
        continue;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(canonical);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        if (IGNORED_DIR_NAMES.has(entry.name)) {
          continue;
        }
        // Recurse on canonical path and track visited dirs to prevent symlink
        // cycles and keep yielded relative paths deterministic.
        if (!visitedDirs.has(canonical)) {
          visitedDirs.add(canonical);
          const rel = sandbox.toRelativeString(this.root, entryPath);
          if (rel !== null) {
            folders.add(rel);
          }
          this.walkTree(canonical, visitedDirs, files, folders);
        }
      } else if (
        stat.isFile() &&
        sandbox.isSupportedFilePath(entryPath) &&
        sandbox.isSupportedFilePath(canonical) &&
        sandbox.getFileKind(entryPath) === sandbox.getFileKind(canonical)
      ) {
        const rel = sandbox.toRelativeString(this.root, entryPath);
        if (rel !== null) {
          files.add(rel);
        }
      }
    }
  }
}

function reserveTempSiblingPath(parent: string, prefix: string): string {
  const pid = process.pid;
  for (;;) {
    const seq = tempFileCounter;
    tempFileCounter += 1;
    const candidate = path.join(parent, `${prefix}${pid}-${seq}`);
    try {
      fs.lstatSync(candidate);
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        return candidate;
      }
      throw WorkspaceError.io(candidate, err);
    }
  }
}
