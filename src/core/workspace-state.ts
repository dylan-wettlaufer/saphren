import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  CloseActiveFileOptions,
  ConflictedRevertHistoryResult,
  DeleteEntryKind,
  FolderContentSummary,
  OpenFileBuffer,
  OpenFileOptions,
  ProposalActor,
  ProposalHistoryKind,
  ProposalOrigin,
  ProposalSource,
  RevertHistoryConflictReason,
  RevertProposalHistoryOptions,
  RevertProposalHistoryResult,
  SaveActiveFileOptions,
  SaveActiveFileResult,
  WorkspaceFileKind,
  WorkspaceSearchMatch,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
} from "@shared/workspace-types";
import { computeLineDiff, countLineDiffChanges } from "./diff";
import { getErrnoCode } from "./errno";
import { WorkspaceError } from "./error";
import { hashContent } from "./hash";
import {
  toProposalHistorySummary,
  type ProposalHistoryRecord,
} from "./proposal-history-store";
import * as sandbox from "./sandbox";
import {
  DEFAULT_MAX_SEARCH_MATCHES,
  EMPTY_EXCALIDRAW_TEMPLATE,
  matchContentLines,
  matchContentLinesWithRanges,
  Workspace,
  type CreateWorkspaceFolderResult,
  type SearchMatch,
  type WorkspaceTree,
} from "./workspace";

export type { OpenFileBuffer };

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/** Result returned by `WorkspaceState.readFile`, reflecting live unsaved edits when active. */
export interface ReadFileResult {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** File content (live in-memory buffer if open, otherwise disk). */
  readonly content: string;
  /** Lowercase SHA-256 hex digest of `content`. */
  readonly contentHash: string;
  /** Whether the content comes from an unsaved or conflicted in-memory buffer. */
  readonly isDirty: boolean;
}

/** Discriminated outcome returned by `WorkspaceState.syncActiveFileWithDisk`. */
export type DiskSyncResult =
  | { readonly status: "no_open_file" }
  | { readonly status: "unchanged"; readonly buffer: OpenFileBuffer }
  | { readonly status: "reloaded"; readonly buffer: OpenFileBuffer }
  | { readonly status: "deleted"; readonly path: string }
  | {
      readonly status: "conflict";
      readonly buffer: OpenFileBuffer;
      /** Current SHA-256 hex digest on disk, or `null` if the file was deleted externally. */
      readonly diskHash: string | null;
    };

/** Outcome returned by `WorkspaceState.renameActiveFile`. */
export interface RenameActiveFileResult {
  /** Previous forward-slash path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash path relative to the workspace root. */
  readonly newPath: string;
  /** Updated active file buffer snapshot with dirty/conflict state preserved. */
  readonly buffer: OpenFileBuffer;
  /** Whether a rename was performed on disk (`false` for identical-name no-ops). */
  readonly changed: boolean;
}

/** Outcome returned by `WorkspaceState.renameFile`. */
export interface RenameFileStateResult {
  /** Previous forward-slash path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash path relative to the workspace root. */
  readonly newPath: string;
  /** Current active file buffer snapshot (updated if the renamed file is open), or `null`. */
  readonly activeFile: OpenFileBuffer | null;
  /** Whether a rename was performed on disk (`false` for identical-name no-ops). */
  readonly changed: boolean;
}

/** Options controlling `WorkspaceState.createUntitledFile`. */
export interface CreateUntitledFileOptions extends OpenFileOptions {
  /** Document kind to create (`"markdown"` by default, or `"board"` for an empty `.excalidraw` file). */
  kind?: WorkspaceFileKind;
}

/** Outcome returned by `WorkspaceState.createUntitledFile`. */
export interface CreateUntitledFileResult {
  /** Forward-slash path of the newly created file relative to the workspace root. */
  readonly path: string;
  /** Active buffer snapshot loaded for the newly created file. */
  readonly buffer: OpenFileBuffer;
}

/** Outcome returned by `WorkspaceState.renameFolder`. */
export interface RenameFolderResult {
  /** Previous forward-slash directory path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash directory path relative to the workspace root. */
  readonly newPath: string;
  /** Current active file buffer snapshot (updated if inside the renamed folder), or `null`. */
  readonly activeFile: OpenFileBuffer | null;
  /** Whether a rename was performed on disk (`false` for identical-name no-ops). */
  readonly changed: boolean;
}

/** Outcome returned by `WorkspaceState.moveFile`. */
export interface MoveFileResult {
  /** Previous forward-slash path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash path relative to the workspace root. */
  readonly newPath: string;
  /** Current active file buffer snapshot (updated if the moved file is open), or `null`. */
  readonly activeFile: OpenFileBuffer | null;
  /** Whether a move was performed on disk (`false` for same-parent no-ops). */
  readonly changed: boolean;
}

/** Outcome returned by `WorkspaceState.moveFolder`. */
export interface MoveFolderResult {
  /** Previous forward-slash directory path relative to the workspace root. */
  readonly oldPath: string;
  /** New forward-slash directory path relative to the workspace root. */
  readonly newPath: string;
  /** Current active file buffer snapshot (updated if inside the moved folder), or `null`. */
  readonly activeFile: OpenFileBuffer | null;
  /** Whether a move was performed on disk (`false` for same-parent no-ops). */
  readonly changed: boolean;
}

/** Pre-flight impact report produced by `WorkspaceState.inspectDelete`. */
export interface DeleteImpact {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** Whether the target is a file or folder. */
  readonly kind: DeleteEntryKind;
  /** Sandboxed OS path to pass to the OS trash implementation. */
  readonly targetPath: string;
  /** Canonical OS path inside the workspace root. */
  readonly canonicalPath: string;
  /** Whether the currently active open file is this target or inside this folder. */
  readonly affectsActiveFile: boolean;
  /** Relative path of the affected active file, or `null` if unaffected. */
  readonly activeFilePath: string | null;
  /** Whether the affected active file currently has unsaved in-memory edits or conflict state. */
  readonly hasUnsavedChanges: boolean;
}

/** State cleanup summary returned by `WorkspaceState.applyDeleted`. */
export interface AppliedDeleteResult {
  /** Forward-slash path of the deleted file or folder relative to the workspace root. */
  readonly deletedPath: string;
  /** Whether the deleted entry was a file or folder. */
  readonly kind: DeleteEntryKind;
  /** Whether the active editor buffer was closed because it was trashed. */
  readonly closedActiveFile: boolean;
}

/** Outcome returned by `WorkspaceState.applyAgentEdit`. */
export interface AppliedAgentEditResult {
  readonly path: string;
  readonly baseHash: string;
  readonly resultHash: string;
  readonly openFile: OpenFileBuffer | null;
  readonly historyRecord: ProposalHistoryRecord;
}

/** Outcome returned by `WorkspaceState.applyAgentCreateFile`. */
export interface AppliedAgentCreateFileResult {
  readonly path: string;
  readonly resultHash: string;
  readonly historyRecord: ProposalHistoryRecord;
}

/** Outcome returned by `WorkspaceState.applyAgentCreateFolder`. */
export interface AppliedAgentCreateFolderResult {
  readonly path: string;
  readonly historyRecord: ProposalHistoryRecord;
}

/** Outcome returned by `WorkspaceState.applyAgentMove`. */
export interface AppliedAgentMoveResult {
  readonly from: string;
  readonly to: string;
  readonly entryKind: DeleteEntryKind;
  readonly openFile: OpenFileBuffer | null;
  readonly historyRecord: ProposalHistoryRecord;
}

/** Validated pre-trash snapshot returned by `WorkspaceState.prepareAgentDelete`. */
export interface PreparedAgentDelete {
  readonly impact: DeleteImpact;
  readonly beforeContent: string | null;
  readonly baseHash: string | null;
  readonly deleteSummary?: FolderContentSummary;
}

/** Outcome returned by `WorkspaceState.completeAgentDelete`. */
export interface AppliedAgentDeleteResult {
  readonly path: string;
  readonly entryKind: DeleteEntryKind;
  readonly closedActiveFile: boolean;
  readonly deleteSummary?: FolderContentSummary;
  readonly historyRecord: ProposalHistoryRecord;
}

type PrepareTrashRevertResult =
  | {
      readonly status: "ready";
      readonly impact: DeleteImpact;
    }
  | {
      readonly status: "conflict";
      readonly conflict: ConflictedRevertHistoryResult;
    };

const DEFAULT_PROPOSAL_SOURCE: ProposalSource = "mcp";
const DEFAULT_PROPOSAL_ACTOR: ProposalActor = { name: "unknown" };

function normalizeProposalOrigin(origin?: Partial<ProposalOrigin>): ProposalOrigin {
  const source: ProposalSource =
    origin?.source === "acp" ? "acp" : origin?.source === "cli" ? "cli" : DEFAULT_PROPOSAL_SOURCE;
  const rawName = origin?.actor?.name?.trim() ?? "";
  const rawVersion = origin?.actor?.version?.trim() ?? "";
  const actor: ProposalActor =
    rawName.length > 0
      ? rawVersion.length > 0
        ? { name: rawName, version: rawVersion }
        : { name: rawName }
      : { ...DEFAULT_PROPOSAL_ACTOR };
  return { source, actor };
}

interface InternalBuffer {
  path: string;
  canonicalPath: string;
  content: string;
  contentHash: string;
  diskHash: string;
  hasExternalConflict: boolean;
}

function toForwardSlashRelative(relPath: string): string {
  return sandbox.normalizeRelative(relPath).split(path.sep).join("/");
}

function computeIsDirty(buffer: InternalBuffer): boolean {
  return buffer.contentHash !== buffer.diskHash || buffer.hasExternalConflict;
}

function toSnapshot(buffer: InternalBuffer): OpenFileBuffer {
  return {
    path: buffer.path,
    kind: sandbox.getFileKind(buffer.path) ?? "markdown",
    content: buffer.content,
    contentHash: buffer.contentHash,
    diskHash: buffer.diskHash,
    isDirty: computeIsDirty(buffer),
    hasExternalConflict: buffer.hasExternalConflict,
  };
}

function cloneActor(actor: ProposalActor): ProposalActor {
  return actor.version !== undefined
    ? { name: actor.name, version: actor.version }
    : { name: actor.name };
}

function isCaseOnlyLeafRenamePath(fromPath: string, toPath: string): boolean {
  const fromSlash = fromPath.lastIndexOf("/");
  const fromParent = fromSlash === -1 ? "" : fromPath.slice(0, fromSlash);
  const fromLeaf = fromSlash === -1 ? fromPath : fromPath.slice(fromSlash + 1);

  const toSlash = toPath.lastIndexOf("/");
  const toParent = toSlash === -1 ? "" : toPath.slice(0, toSlash);
  const toLeaf = toSlash === -1 ? toPath : toPath.slice(toSlash + 1);

  return (
    fromParent === toParent &&
    fromLeaf !== toLeaf &&
    fromLeaf.toLowerCase() === toLeaf.toLowerCase()
  );
}

/**
 * Stateful workspace controller owning the active in-memory file buffer and
 * direct agent write/revert operations on top of a sandboxed `Workspace`.
 */
export class WorkspaceState {
  readonly workspace: Workspace;
  private activeBuffer: InternalBuffer | null = null;

  constructor(workspace: Workspace) {
    this.workspace = workspace;
  }

  /** Opens a workspace at `rootPath` and wraps it in a new `WorkspaceState`. */
  static open(rootPath: string): WorkspaceState {
    return new WorkspaceState(Workspace.open(rootPath));
  }

  /** Canonical root directory of the underlying workspace. */
  get root(): string {
    return this.workspace.root;
  }

  /** Read-only snapshot of the currently open file buffer, or `null` if none is open. */
  get activeFile(): OpenFileBuffer | null {
    return this.activeBuffer ? toSnapshot(this.activeBuffer) : null;
  }

  /**
   * Opens a `.md` file into the single active in-memory buffer.
   *
   * Re-opening the currently active file returns the live buffer unchanged.
   * Switching away from a dirty buffer throws `WorkspaceError("UnsavedChanges")`
   * unless `options.discardDirty` is `true`.
   */
  openFile(relPath: string, options?: OpenFileOptions): OpenFileBuffer {
    const { normalized, resolved } = this.validatePathInSandbox(relPath);

    if (this.activeBuffer && this.matchesActive(normalized, resolved)) {
      return toSnapshot(this.activeBuffer);
    }

    if (this.activeBuffer && computeIsDirty(this.activeBuffer) && !options?.discardDirty) {
      throw WorkspaceError.unsavedChanges(this.activeBuffer.path);
    }

    const content = this.workspace.readFile(relPath);
    const canonicalPath = sandbox.resolveExisting(this.workspace.root, relPath);
    const diskHash = hashContent(content);

    this.activeBuffer = {
      path: normalized,
      canonicalPath,
      content,
      contentHash: diskHash,
      diskHash,
      hasExternalConflict: false,
    };

    return toSnapshot(this.activeBuffer);
  }

  /**
   * Closes the currently active file buffer.
   *
   * Throws `WorkspaceError("UnsavedChanges")` if the active buffer is dirty
   * unless `options.discardDirty` is `true`.
   */
  closeActiveFile(options?: CloseActiveFileOptions): void {
    if (!this.activeBuffer) {
      return;
    }
    if (computeIsDirty(this.activeBuffer) && !options?.discardDirty) {
      throw WorkspaceError.unsavedChanges(this.activeBuffer.path);
    }
    this.activeBuffer = null;
  }

  /**
   * Updates the live in-memory text for the currently open file and recomputes
   * its SHA-256 content hash and derived dirty state.
   */
  updateBuffer(relPath: string, content: string): OpenFileBuffer {
    if (!this.activeBuffer) {
      throw WorkspaceError.noOpenFile();
    }

    const { normalized, resolved } = this.validatePathInSandbox(relPath);
    if (!this.matchesActive(normalized, resolved)) {
      throw WorkspaceError.activeFileMismatch(relPath, this.activeBuffer.path);
    }

    const contentHash = hashContent(content);
    this.activeBuffer.content = content;
    this.activeBuffer.contentHash = contentHash;

    return toSnapshot(this.activeBuffer);
  }

  /**
   * Saves the active in-memory buffer atomically to disk.
   *
   * Unless `options.force` is `true`, verifies the current disk hash still matches
   * `diskHash`. If the file changed or was deleted externally, flags
   * `hasExternalConflict` and returns `{ status: "conflict", ... }` without writing.
   */
  saveActiveFile(options?: SaveActiveFileOptions): SaveActiveFileResult {
    if (!this.activeBuffer) {
      throw WorkspaceError.noOpenFile();
    }

    const force = options?.force === true;
    if (!force) {
      const currentDiskHash = this.readDiskHashOrNull(this.activeBuffer.path);
      if (currentDiskHash !== this.activeBuffer.diskHash) {
        this.activeBuffer.hasExternalConflict = true;
        return {
          status: "conflict",
          buffer: toSnapshot(this.activeBuffer),
          diskHash: currentDiskHash,
        };
      }
    }

    this.workspace.saveFile(this.activeBuffer.path, this.activeBuffer.content);
    this.activeBuffer.canonicalPath = sandbox.resolveExisting(
      this.workspace.root,
      this.activeBuffer.path,
    );
    this.activeBuffer.diskHash = this.activeBuffer.contentHash;
    this.activeBuffer.hasExternalConflict = false;

    return {
      status: "saved",
      buffer: toSnapshot(this.activeBuffer),
    };
  }

  /**
   * Discards unsaved local edits and reloads the active file from disk.
   *
   * If the file was deleted externally on disk, throws `WorkspaceError("NotFound")`
   * while leaving the active in-memory buffer intact so unsaved work is not lost.
   */
  reloadActiveFile(): OpenFileBuffer {
    if (!this.activeBuffer) {
      throw WorkspaceError.noOpenFile();
    }

    const content = this.workspace.readFile(this.activeBuffer.path);
    const canonicalPath = sandbox.resolveExisting(this.workspace.root, this.activeBuffer.path);
    const diskHash = hashContent(content);

    this.activeBuffer.canonicalPath = canonicalPath;
    this.activeBuffer.content = content;
    this.activeBuffer.contentHash = diskHash;
    this.activeBuffer.diskHash = diskHash;
    this.activeBuffer.hasExternalConflict = false;

    return toSnapshot(this.activeBuffer);
  }

  /**
   * Renames the currently active `.md` file in place within its directory.
   *
   * Preserves unsaved in-memory buffer edits, hashes, and external-conflict flags
   * without writing unsaved content to disk.
   */
  renameActiveFile(newFileName: string): RenameActiveFileResult {
    if (!this.activeBuffer) {
      throw WorkspaceError.noOpenFile();
    }

    const oldPath = this.activeBuffer.path;
    const oldCanonicalPath = this.activeBuffer.canonicalPath;
    const renamed = this.workspace.renameFile(oldPath, newFileName);

    if (!renamed.changed) {
      return {
        oldPath,
        newPath: oldPath,
        buffer: toSnapshot(this.activeBuffer),
        changed: false,
      };
    }

    this.migrateFilePath(oldPath, oldCanonicalPath, renamed.newPath, renamed.canonicalPath);

    return {
      oldPath,
      newPath: renamed.newPath,
      buffer: toSnapshot(this.activeBuffer),
      changed: true,
    };
  }

  /**
   * Renames any existing `.md` file in place within its directory, preserving any
   * dirty active buffer if that file is open.
   */
  renameFile(oldRelPath: string, newFileName: string): RenameFileStateResult {
    const oldCanonicalPath = sandbox.resolveExisting(this.workspace.root, oldRelPath);
    const renamed = this.workspace.renameFile(oldRelPath, newFileName);

    if (!renamed.changed) {
      return {
        oldPath: renamed.oldPath,
        newPath: renamed.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        changed: false,
      };
    }

    this.migrateFilePath(
      renamed.oldPath,
      oldCanonicalPath,
      renamed.newPath,
      renamed.canonicalPath,
    );

    return {
      oldPath: renamed.oldPath,
      newPath: renamed.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      changed: true,
    };
  }

  /**
   * Moves an existing `.md` file into `destParentDir` (`""` or `"."` for workspace root),
   * preserving any dirty active buffer.
   */
  moveFile(oldRelPath: string, destParentDir = ""): MoveFileResult {
    const oldCanonicalPath = sandbox.resolveExisting(this.workspace.root, oldRelPath);
    const moved = this.workspace.moveFile(oldRelPath, destParentDir);

    if (!moved.changed) {
      return {
        oldPath: moved.oldPath,
        newPath: moved.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        changed: false,
      };
    }

    this.migrateFilePath(moved.oldPath, oldCanonicalPath, moved.newPath, moved.canonicalPath);

    return {
      oldPath: moved.oldPath,
      newPath: moved.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      changed: true,
    };
  }

  /**
   * Immediately creates an untitled note (`Untitled.md`) or board (`Untitled.excalidraw`)
   * inside `parentDir` (defaults to workspace root) and opens it as the active buffer.
   *
   * Checks the dirty-buffer guard before writing to disk so cancelling an unsaved
   * changes prompt never leaves behind an orphan file.
   */
  createUntitledFile(
    parentDir?: string,
    options?: CreateUntitledFileOptions,
  ): CreateUntitledFileResult {
    if (this.activeBuffer && computeIsDirty(this.activeBuffer) && !options?.discardDirty) {
      throw WorkspaceError.unsavedChanges(this.activeBuffer.path);
    }

    const kind: WorkspaceFileKind = options?.kind ?? "markdown";
    const initialContent = kind === "board" ? EMPTY_EXCALIDRAW_TEMPLATE : "";
    const created = this.workspace.createUntitledFile(parentDir, kind);
    const diskHash = hashContent(initialContent);
    this.activeBuffer = {
      path: created.path,
      canonicalPath: created.canonicalPath,
      content: initialContent,
      contentHash: diskHash,
      diskHash,
      hasExternalConflict: false,
    };

    return {
      path: created.path,
      buffer: toSnapshot(this.activeBuffer),
    };
  }

  /**
   * Immediately creates an empty `Untitled` (or `Untitled N`) folder inside
   * `parentDir` (defaults to workspace root) without disturbing the active file.
   */
  createUntitledFolder(parentDir?: string): CreateWorkspaceFolderResult {
    return this.workspace.createUntitledFolder(parentDir);
  }

  /**
   * Renames a folder in place inside the workspace sandbox, updating the active
   * buffer if located under the renamed folder.
   */
  renameFolder(oldRelDir: string, newFolderName: string): RenameFolderResult {
    const renamed = this.workspace.renameFolder(oldRelDir, newFolderName);

    if (!renamed.changed) {
      return {
        oldPath: renamed.oldPath,
        newPath: renamed.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        changed: false,
      };
    }

    this.migrateFolderPrefix(renamed.oldPath, renamed.newPath);

    return {
      oldPath: renamed.oldPath,
      newPath: renamed.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      changed: true,
    };
  }

  /**
   * Moves an existing folder into `destParentDir` (`""` or `"."` for workspace root),
   * remapping any active open buffer under `<oldFolder>/`.
   */
  moveFolder(oldRelDir: string, destParentDir = ""): MoveFolderResult {
    const moved = this.workspace.moveFolder(oldRelDir, destParentDir);

    if (!moved.changed) {
      return {
        oldPath: moved.oldPath,
        newPath: moved.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        changed: false,
      };
    }

    this.migrateFolderPrefix(moved.oldPath, moved.newPath);

    return {
      oldPath: moved.oldPath,
      newPath: moved.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      changed: true,
    };
  }

  /**
   * Validates a delete target in the workspace sandbox and reports whether trashing it
   * would affect an open/dirty editor buffer.
   */
  inspectDelete(relPath: string, kind: DeleteEntryKind): DeleteImpact {
    const resolved = this.workspace.resolveDeleteTarget(relPath, kind);

    const affectsActiveFile =
      this.activeBuffer !== null &&
      this.matchesDeleteScope(
        this.activeBuffer.path,
        this.activeBuffer.canonicalPath,
        resolved.normalizedPath,
        resolved.canonicalPath,
        kind,
      );

    const hasUnsavedChanges =
      affectsActiveFile && this.activeBuffer !== null && computeIsDirty(this.activeBuffer);

    return {
      path: resolved.normalizedPath,
      kind,
      targetPath: resolved.targetPath,
      canonicalPath: resolved.canonicalPath,
      affectsActiveFile,
      activeFilePath: affectsActiveFile && this.activeBuffer ? this.activeBuffer.path : null,
      hasUnsavedChanges,
    };
  }

  /**
   * Reconciles in-memory state after a file or folder has been moved to the OS trash,
   * closing the active buffer if affected.
   */
  applyDeleted(
    relPath: string,
    kind: DeleteEntryKind,
    canonicalPath: string | null = null,
  ): AppliedDeleteResult {
    const normalizedPath = toForwardSlashRelative(relPath);
    if (normalizedPath.length === 0) {
      throw WorkspaceError.invalidFileName(relPath, "cannot delete workspace root");
    }

    let closedActiveFile = false;
    if (
      this.activeBuffer &&
      this.matchesDeleteScope(
        this.activeBuffer.path,
        this.activeBuffer.canonicalPath,
        normalizedPath,
        canonicalPath,
        kind,
      )
    ) {
      this.activeBuffer = null;
      closedActiveFile = true;
    }

    return {
      deletedPath: normalizedPath,
      kind,
      closedActiveFile,
    };
  }

  /**
   * Reconciles the active buffer against the current file on disk (intended to
   * be invoked by the file watcher or explicit sync checks).
   */
  syncActiveFileWithDisk(): DiskSyncResult {
    if (!this.activeBuffer) {
      return { status: "no_open_file" };
    }

    let diskContent: string;
    try {
      diskContent = this.workspace.readFile(this.activeBuffer.path);
    } catch (err) {
      if (err instanceof WorkspaceError && err.code === "NotFound") {
        if (!computeIsDirty(this.activeBuffer)) {
          const deletedPath = this.activeBuffer.path;
          this.activeBuffer = null;
          return { status: "deleted", path: deletedPath };
        }
        this.activeBuffer.hasExternalConflict = true;
        return {
          status: "conflict",
          buffer: toSnapshot(this.activeBuffer),
          diskHash: null,
        };
      }
      throw err;
    }

    const currentDiskHash = hashContent(diskContent);
    if (currentDiskHash === this.activeBuffer.diskHash) {
      // If an external edit was reverted back to our base snapshot, clear any conflict.
      this.activeBuffer.hasExternalConflict = false;
      return {
        status: "unchanged",
        buffer: toSnapshot(this.activeBuffer),
      };
    }

    if (!computeIsDirty(this.activeBuffer)) {
      this.activeBuffer.canonicalPath = sandbox.resolveExisting(
        this.workspace.root,
        this.activeBuffer.path,
      );
      this.activeBuffer.content = diskContent;
      this.activeBuffer.contentHash = currentDiskHash;
      this.activeBuffer.diskHash = currentDiskHash;
      this.activeBuffer.hasExternalConflict = false;
      return {
        status: "reloaded",
        buffer: toSnapshot(this.activeBuffer),
      };
    }

    this.activeBuffer.hasExternalConflict = true;
    return {
      status: "conflict",
      buffer: toSnapshot(this.activeBuffer),
      diskHash: currentDiskHash,
    };
  }

  /** Lists all supported workspace files (`.md` and `.excalidraw`) and directories (including empty directories). */
  listTree(subpath?: string): WorkspaceTree {
    return this.workspace.listTree(subpath);
  }

  /** Lists all supported workspace files (`.md` and `.excalidraw`) under the workspace or an optional `subpath`. */
  listFiles(subpath?: string): string[] {
    return this.workspace.listFiles(subpath);
  }

  /**
   * Reads a `.md` file, returning the live in-memory buffer when `relPath`
   * resolves to the currently active file, or reading from disk otherwise.
   */
  readFile(relPath: string): ReadFileResult {
    const { normalized, resolved } = this.validatePathInSandbox(relPath);

    if (this.activeBuffer && this.matchesActive(normalized, resolved)) {
      return {
        path: normalized,
        content: this.activeBuffer.content,
        contentHash: this.activeBuffer.contentHash,
        isDirty: computeIsDirty(this.activeBuffer),
      };
    }

    const content = this.workspace.readFile(relPath);
    return {
      path: normalized,
      content,
      contentHash: hashContent(content),
      isDirty: false,
    };
  }

  /**
   * Reads an existing `.excalidraw` board file (live buffer if open, else disk),
   * enforcing workspace sandbox rules and verifying the target is a `.excalidraw` file.
   */
  readBoard(relPath: string): ReadFileResult {
    const result = this.readFile(relPath);
    sandbox.ensureExcalidrawPath(result.path, relPath);
    return result;
  }

  /**
   * Validates that `relPath` is a sandboxed, available `.excalidraw` creation target
   * without writing to disk. Returns the normalized forward-slash path.
   */
  assertCanCreateBoard(relPath: string): string {
    const normalized = sandbox.validateNewFilePath(relPath);
    const inspection = this.workspace.inspectCreateTarget(normalized);
    if (inspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(normalized);
    }
    if (inspection.status === "exists_file" || inspection.status === "exists_directory") {
      throw WorkspaceError.alreadyExists(normalized);
    }
    if (this.activeBuffer && this.matchesActive(normalized, inspection.resolvedPath)) {
      throw WorkspaceError.alreadyExists(normalized);
    }
    sandbox.ensureExcalidrawPath(normalized, relPath);
    return normalized;
  }

  /**
   * Performs a case-insensitive substring search across `.md` files, substituting
   * the live in-memory buffer for the currently open file.
   */
  searchFiles(query: string): SearchMatch[] {
    if (query.length === 0) {
      return [];
    }

    const needle = query.toLowerCase();
    const matches: SearchMatch[] = [];
    let matchedActive = false;

    for (const relPath of this.workspace.listFiles()) {
      if (!sandbox.isMarkdownPath(relPath)) {
        continue;
      }
      let resolved: string;
      try {
        resolved = sandbox.resolveExisting(this.workspace.root, relPath);
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "NotFound") {
          continue;
        }
        throw err;
      }

      if (
        this.activeBuffer &&
        (resolved === this.activeBuffer.canonicalPath || relPath === this.activeBuffer.path)
      ) {
        matchedActive = true;
        matchContentLines(relPath, this.activeBuffer.content, needle, matches);
        continue;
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

    // Include an externally-deleted open buffer that is still held in memory.
    if (this.activeBuffer && !matchedActive && sandbox.isMarkdownPath(this.activeBuffer.path)) {
      const extraMatches: SearchMatch[] = [];
      matchContentLines(this.activeBuffer.path, this.activeBuffer.content, needle, extraMatches);
      if (extraMatches.length > 0) {
        matches.push(...extraMatches);
        matches.sort((a, b) =>
          a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line,
        );
      }
    }

    return matches;
  }

  /**
   * Performs a structured substring search across `.md` files with optional
   * case-sensitivity, per-line match column ranges, and a result cap, substituting
   * the live in-memory buffer for the currently open file.
   */
  searchWorkspace(query: string, options?: WorkspaceSearchOptions): WorkspaceSearchResult {
    if (query.length === 0) {
      return { matches: [], truncated: false, totalFilesMatched: 0 };
    }

    const caseSensitive = options?.caseSensitive === true;
    const rawLimit = options?.maxMatches;
    const maxMatches =
      rawLimit === undefined || !Number.isFinite(rawLimit)
        ? DEFAULT_MAX_SEARCH_MATCHES
        : Math.max(1, Math.floor(rawLimit));
    const needleLower = query.toLowerCase();

    const files = this.workspace.listFiles().filter((relPath) => sandbox.isMarkdownPath(relPath));
    const activeBuffer = this.activeBuffer;

    // Include an externally-deleted open buffer in sorted path order so truncation stays deterministic.
    if (
      activeBuffer &&
      sandbox.isMarkdownPath(activeBuffer.path) &&
      !files.includes(activeBuffer.path) &&
      !fs.existsSync(activeBuffer.canonicalPath)
    ) {
      files.push(activeBuffer.path);
      files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    }

    const matches: WorkspaceSearchMatch[] = [];
    let truncated = false;

    for (const relPath of files) {
      if (activeBuffer && relPath === activeBuffer.path) {
        if (
          matchContentLinesWithRanges(
            relPath,
            activeBuffer.content,
            query,
            needleLower,
            caseSensitive,
            maxMatches,
            matches,
          )
        ) {
          truncated = true;
          break;
        }
        continue;
      }

      let resolved: string;
      try {
        resolved = sandbox.resolveExisting(this.workspace.root, relPath);
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "NotFound") {
          continue;
        }
        throw err;
      }

      if (activeBuffer && resolved === activeBuffer.canonicalPath) {
        if (
          matchContentLinesWithRanges(
            relPath,
            activeBuffer.content,
            query,
            needleLower,
            caseSensitive,
            maxMatches,
            matches,
          )
        ) {
          truncated = true;
          break;
        }
        continue;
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

      if (
        matchContentLinesWithRanges(
          relPath,
          content,
          query,
          needleLower,
          caseSensitive,
          maxMatches,
          matches,
        )
      ) {
        truncated = true;
        break;
      }
    }

    const matchedFiles = new Set<string>();
    for (const match of matches) {
      matchedFiles.add(match.path);
    }

    return {
      matches,
      truncated,
      totalFilesMatched: matchedFiles.size,
    };
  }

  /**
   * Applies a full-file agent edit directly to disk, syncing the active buffer if open
   * and returning a `ProposalHistoryRecord` for immediate persistence and undo.
   *
   * When `options.expectedBaseHash` is provided and does not match the current content
   * (live buffer if open, else disk), throws `WorkspaceError("StaleBaseHash")` without
   * modifying disk.
   */
  applyAgentEdit(
    relPath: string,
    newContent: string,
    reason: string,
    options?: {
      readonly expectedBaseHash?: string;
      readonly origin?: Partial<ProposalOrigin>;
    },
  ): AppliedAgentEditResult {
    const { normalized, resolved } = this.validatePathInSandbox(relPath);
    sandbox.ensureMatchingSupportedFilePaths(relPath, resolved, relPath);

    const current = this.readFile(relPath);
    if (
      options?.expectedBaseHash !== undefined &&
      current.contentHash !== options.expectedBaseHash
    ) {
      throw WorkspaceError.staleBaseHash(
        current.path,
        options.expectedBaseHash,
        current.contentHash,
      );
    }

    const isActive = this.matchesActive(normalized, resolved);
    const resultHash = hashContent(newContent);
    const counts = countLineDiffChanges(computeLineDiff(current.content, newContent));

    this.workspace.saveFile(current.path, newContent);
    const openFile = isActive ? this.applySavedActiveBuffer(newContent, resultHash) : null;

    const historyRecord = this.buildHistoryRecord({
      kind: "edit",
      path: current.path,
      entryKind: "file",
      origin: options?.origin,
      reason,
      baseHash: current.contentHash,
      resultHash,
      beforeContent: current.content,
      afterContent: newContent,
      addedLines: counts.added,
      removedLines: counts.removed,
    });

    return {
      path: current.path,
      baseHash: current.contentHash,
      resultHash,
      openFile,
      historyRecord,
    };
  }

  /**
   * Creates a new `.md` file directly on disk (creating missing parent folders automatically)
   * and returns a `ProposalHistoryRecord` for immediate persistence and undo.
   */
  applyAgentCreateFile(
    relPath: string,
    content: string,
    reason: string,
    options?: { readonly origin?: Partial<ProposalOrigin> },
  ): AppliedAgentCreateFileResult {
    const normalized = sandbox.validateNewFilePath(relPath);
    const inspection = this.workspace.inspectCreateTarget(normalized);
    if (inspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(normalized);
    }
    if (inspection.status === "exists_file" || inspection.status === "exists_directory") {
      throw WorkspaceError.alreadyExists(normalized);
    }
    if (this.activeBuffer && this.matchesActive(normalized, inspection.resolvedPath)) {
      throw WorkspaceError.alreadyExists(normalized);
    }

    const resultHash = hashContent(content);
    const counts = countLineDiffChanges(computeLineDiff("", content));

    this.workspace.saveFile(normalized, content);

    const historyRecord = this.buildHistoryRecord({
      kind: "create_file",
      path: normalized,
      entryKind: "file",
      origin: options?.origin,
      reason,
      baseHash: null,
      resultHash,
      beforeContent: null,
      afterContent: content,
      addedLines: counts.added,
      removedLines: counts.removed,
    });

    return {
      path: normalized,
      resultHash,
      historyRecord,
    };
  }

  /**
   * Creates a new directory directly on disk (creating missing parent folders automatically)
   * and returns a `ProposalHistoryRecord` for immediate persistence and undo.
   */
  applyAgentCreateFolder(
    relPath: string,
    reason: string,
    options?: { readonly origin?: Partial<ProposalOrigin> },
  ): AppliedAgentCreateFolderResult {
    const normalized = sandbox.validateNewFolderPath(relPath);
    const inspection = this.workspace.inspectCreateTarget(normalized);
    if (inspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(normalized);
    }
    if (inspection.status === "exists_file" || inspection.status === "exists_directory") {
      throw WorkspaceError.alreadyExists(normalized);
    }

    this.workspace.createFolder(normalized);

    const historyRecord = this.buildHistoryRecord({
      kind: "create_folder",
      path: normalized,
      entryKind: "folder",
      origin: options?.origin,
      reason,
      baseHash: null,
      resultHash: null,
      beforeContent: null,
      afterContent: null,
      addedLines: 0,
      removedLines: 0,
    });

    return {
      path: normalized,
      historyRecord,
    };
  }

  /**
   * Renames or moves an existing `.md` file or folder directly on disk, remapping the active
   * buffer if affected and returning a `ProposalHistoryRecord` for immediate persistence and undo.
   */
  applyAgentMove(
    fromRelPath: string,
    toRelPath: string,
    reason: string,
    options?: {
      readonly expectedBaseHash?: string;
      readonly origin?: Partial<ProposalOrigin>;
    },
  ): AppliedAgentMoveResult {
    const entry = this.workspace.inspectExistingEntry(fromRelPath);
    const normalizedTo =
      entry.kind === "file"
        ? sandbox.validateNewFilePath(toRelPath)
        : sandbox.validateNewFolderPath(toRelPath);

    if (entry.normalizedPath === normalizedTo) {
      throw WorkspaceError.invalidMove(fromRelPath, "source and destination paths are identical");
    }

    const fromLower = entry.normalizedPath.toLowerCase();
    const toLower = normalizedTo.toLowerCase();
    if (entry.kind === "folder" && toLower !== fromLower && toLower.startsWith(`${fromLower}/`)) {
      throw WorkspaceError.invalidMove(
        fromRelPath,
        "cannot move a folder into itself or one of its subfolders",
      );
    }

    if (entry.kind === "file" && options?.expectedBaseHash !== undefined) {
      const current = this.readFile(entry.normalizedPath);
      if (current.contentHash !== options.expectedBaseHash) {
        throw WorkspaceError.staleBaseHash(
          current.path,
          options.expectedBaseHash,
          current.contentHash,
        );
      }
    }

    const activeAffected = this.isActiveFileAffectedByPath(entry.normalizedPath, entry.kind);
    if (activeAffected && this.activeBuffer?.hasExternalConflict) {
      throw WorkspaceError.invalidMove(
        entry.normalizedPath,
        "active file has an unresolved external conflict",
      );
    }

    const isCaseOnlyLeafRename = isCaseOnlyLeafRenamePath(entry.normalizedPath, normalizedTo);
    const destInspection = this.workspace.inspectCreateTarget(normalizedTo);
    if (destInspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(toRelPath);
    }
    if (
      (destInspection.status === "exists_file" || destInspection.status === "exists_directory") &&
      !isCaseOnlyLeafRename
    ) {
      throw WorkspaceError.alreadyExists(normalizedTo);
    }
    if (
      !isCaseOnlyLeafRename &&
      this.activeBuffer &&
      this.matchesActive(normalizedTo, destInspection.resolvedPath)
    ) {
      throw WorkspaceError.alreadyExists(normalizedTo);
    }

    const moved = this.workspace.moveEntry(entry.normalizedPath, normalizedTo, entry.kind);
    if (moved.changed) {
      if (entry.kind === "file") {
        this.migrateFilePath(
          moved.oldPath,
          entry.canonicalPath,
          moved.newPath,
          moved.canonicalPath,
        );
      } else {
        this.migrateFolderPrefix(moved.oldPath, moved.newPath);
      }
    }

    const historyRecord = this.buildHistoryRecord({
      kind: "move",
      path: moved.newPath,
      previousPath: moved.oldPath,
      entryKind: entry.kind,
      origin: options?.origin,
      reason,
      baseHash: null,
      resultHash: null,
      beforeContent: null,
      afterContent: null,
      addedLines: 0,
      removedLines: 0,
    });

    return {
      from: moved.oldPath,
      to: moved.newPath,
      entryKind: entry.kind,
      openFile: activeAffected && this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      historyRecord,
    };
  }

  /**
   * Validates an agent delete target against sandbox rules, external-conflict state, and
   * optional `expectedBaseHash`, capturing pre-trash content/summary before OS Trash execution.
   */
  prepareAgentDelete(
    relPath: string,
    options?: { readonly expectedBaseHash?: string },
  ): PreparedAgentDelete {
    const entry = this.workspace.inspectExistingEntry(relPath);
    const impact = this.inspectDelete(entry.normalizedPath, entry.kind);
    if (impact.affectsActiveFile && this.activeBuffer?.hasExternalConflict) {
      throw WorkspaceError.invalidMove(
        entry.normalizedPath,
        "active file has an unresolved external conflict",
      );
    }

    if (entry.kind === "file") {
      const beforeContent =
        impact.affectsActiveFile && this.activeBuffer
          ? this.activeBuffer.content
          : this.workspace.readFile(entry.normalizedPath);
      const currentHash = hashContent(beforeContent);
      if (
        options?.expectedBaseHash !== undefined &&
        currentHash !== options.expectedBaseHash
      ) {
        throw WorkspaceError.staleBaseHash(
          entry.normalizedPath,
          options.expectedBaseHash,
          currentHash,
        );
      }
      return {
        impact,
        beforeContent,
        baseHash: currentHash,
      };
    }

    const deleteSummary = this.workspace.countFolderContents(entry.normalizedPath);
    return {
      impact,
      beforeContent: null,
      baseHash: null,
      deleteSummary,
    };
  }

  /**
   * Finalizes in-memory workspace state after an agent-initiated OS Trash delete and
   * returns a `ProposalHistoryRecord` capturing the deleted content for instant undo.
   */
  completeAgentDelete(
    prepared: PreparedAgentDelete,
    reason: string,
    options?: { readonly origin?: Partial<ProposalOrigin> },
  ): AppliedAgentDeleteResult {
    const applied = this.applyDeleted(
      prepared.impact.path,
      prepared.impact.kind,
      prepared.impact.canonicalPath,
    );
    const counts =
      prepared.beforeContent !== null
        ? countLineDiffChanges(computeLineDiff(prepared.beforeContent, ""))
        : { added: 0, removed: 0 };

    const historyRecord = this.buildHistoryRecord({
      kind: "delete",
      path: applied.deletedPath,
      entryKind: applied.kind,
      origin: options?.origin,
      reason,
      baseHash: prepared.baseHash,
      resultHash: null,
      beforeContent: prepared.beforeContent,
      afterContent: null,
      addedLines: 0,
      removedLines: counts.removed,
    });

    return {
      path: applied.deletedPath,
      entryKind: applied.kind,
      closedActiveFile: applied.closedActiveFile,
      ...(prepared.deleteSummary !== undefined ? { deleteSummary: prepared.deleteSummary } : {}),
      historyRecord,
    };
  }

  /** Returns true when the currently open file is targeted by or inside `relPath`. */
  isActiveFileAffectedByPath(relPath: string, kind: DeleteEntryKind): boolean {
    if (!this.activeBuffer) {
      return false;
    }
    const normalized = toForwardSlashRelative(relPath);
    if (kind === "folder") {
      return this.activeBuffer.path.startsWith(`${normalized}/`);
    }
    const { resolved } = this.validatePathInSandbox(relPath);
    return this.matchesActive(normalized, resolved);
  }

  /**
   * Validates a history record whose revert requires trashing a created file or folder
   * (`create_folder`, or `create_file`/`edit` with `beforeContent === null`) against live
   * disk and active-buffer state before sending the entry to the OS trash.
   */
  prepareTrashRevert(
    record: ProposalHistoryRecord,
    options?: RevertProposalHistoryOptions,
  ): PrepareTrashRevertResult {
    if (record.revertedAt !== undefined) {
      return {
        status: "conflict",
        conflict: this.makeRevertConflict(record, "already_reverted", false),
      };
    }

    const force = options?.force === true;
    const expectedKind: DeleteEntryKind = record.kind === "create_folder" ? "folder" : "file";

    let currentEntry;
    try {
      currentEntry = this.workspace.inspectExistingEntry(record.path);
    } catch (err) {
      if (err instanceof WorkspaceError && err.code === "NotFound") {
        return {
          status: "conflict",
          conflict: this.makeRevertConflict(record, "source_missing", false),
        };
      }
      if (
        err instanceof WorkspaceError &&
        (err.code === "NotAFile" ||
          err.code === "NotADirectory" ||
          err.code === "UnsupportedFileType")
      ) {
        return {
          status: "conflict",
          conflict: this.makeRevertConflict(record, "type_mismatch", false),
        };
      }
      throw err;
    }

    if (currentEntry.kind !== expectedKind) {
      return {
        status: "conflict",
        conflict: this.makeRevertConflict(record, "type_mismatch", false),
      };
    }

    const impact = this.inspectDelete(record.path, expectedKind);
    if (impact.affectsActiveFile && this.activeBuffer?.hasExternalConflict) {
      return {
        status: "conflict",
        conflict: this.makeRevertConflict(record, "external_conflict", false, {
          currentHash: this.activeBuffer.contentHash,
        }),
      };
    }

    if (expectedKind === "file") {
      const liveContent =
        impact.affectsActiveFile && this.activeBuffer
          ? this.activeBuffer.content
          : this.readDiskContentOrNull(record.path);
      const currentHash = liveContent !== null ? hashContent(liveContent) : null;
      if (!force && record.resultHash !== null && currentHash !== record.resultHash) {
        return {
          status: "conflict",
          conflict: this.makeRevertConflict(record, "hash_mismatch", true, { currentHash }),
        };
      }
      return { status: "ready", impact };
    }

    const folderSummary = this.workspace.countFolderContents(record.path);
    if (!force && (folderSummary.fileCount > 0 || folderSummary.folderCount > 0)) {
      return {
        status: "conflict",
        conflict: this.makeRevertConflict(record, "folder_not_empty", true, { folderSummary }),
      };
    }

    return { status: "ready", impact };
  }

  /**
   * Reverts an accepted proposal history record (`edit`, `create_file` with `beforeContent !== null`,
   * `move`, or `delete` of a file), updating disk, active buffer, and any pending proposals.
   *
   * Trash-based reverts (`create_folder` and creations with `beforeContent === null`) must use
   * `prepareTrashRevert` + `applyDeleted` in `AppController`.
   */
  revertHistoryRecord(
    record: ProposalHistoryRecord,
    options?: RevertProposalHistoryOptions,
  ): RevertProposalHistoryResult {
    if (record.revertedAt !== undefined) {
      return this.makeRevertConflict(record, "already_reverted", false);
    }

    const force = options?.force === true;
    const revertedAt = new Date().toISOString();

    if (record.kind === "create_folder") {
      throw WorkspaceError.invalidMove(
        record.path,
        "folder creation reverts must use the OS trash handler",
      );
    }

    if (record.kind === "move") {
      if (!record.previousPath) {
        return this.makeRevertConflict(record, "unsupported", false);
      }

      let currentEntry;
      try {
        currentEntry = this.workspace.inspectExistingEntry(record.path);
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "NotFound") {
          return this.makeRevertConflict(record, "source_missing", false);
        }
        if (
          err instanceof WorkspaceError &&
          (err.code === "NotAFile" ||
            err.code === "NotADirectory" ||
            err.code === "UnsupportedFileType")
        ) {
          return this.makeRevertConflict(record, "type_mismatch", false);
        }
        throw err;
      }

      if (record.entryKind !== undefined && currentEntry.kind !== record.entryKind) {
        return this.makeRevertConflict(record, "type_mismatch", false);
      }

      const resolvedKind = record.entryKind ?? currentEntry.kind;
      const activeAffected = this.isActiveFileAffectedByPath(record.path, resolvedKind);
      if (activeAffected && this.activeBuffer?.hasExternalConflict) {
        return this.makeRevertConflict(record, "external_conflict", false, {
          currentHash: this.activeBuffer.contentHash,
        });
      }

      const isCaseOnlyLeafRename = isCaseOnlyLeafRenamePath(record.path, record.previousPath);
      const destInspection = this.workspace.inspectCreateTarget(record.previousPath);
      if (destInspection.status === "ancestor_not_directory") {
        return this.makeRevertConflict(record, "type_mismatch", false);
      }
      if (
        (destInspection.status === "exists_file" || destInspection.status === "exists_directory") &&
        !isCaseOnlyLeafRename
      ) {
        return this.makeRevertConflict(record, "already_exists", false);
      }

      const moved = this.workspace.moveEntry(record.path, record.previousPath, resolvedKind);
      if (moved.changed) {
        if (resolvedKind === "file") {
          this.migrateFilePath(
            moved.oldPath,
            currentEntry.canonicalPath,
            moved.newPath,
            moved.canonicalPath,
          );
        } else {
          this.migrateFolderPrefix(moved.oldPath, moved.newPath);
        }
      }

      return {
        status: "reverted",
        id: record.id,
        kind: "move",
        path: record.path,
        restoredPath: moved.newPath,
        entryKind: resolvedKind,
        openFile: activeAffected && this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        revertedAt,
      };
    }

    if (record.beforeContent === null) {
      if (record.kind === "delete") {
        return this.makeRevertConflict(record, "unsupported", false);
      }
      throw WorkspaceError.invalidMove(
        record.path,
        "trash-based reverts must use the OS trash handler",
      );
    }

    const inspection = this.workspace.inspectCreateTarget(record.path);
    if (
      inspection.status === "exists_directory" ||
      inspection.status === "ancestor_not_directory"
    ) {
      return this.makeRevertConflict(record, "type_mismatch", false);
    }

    const { normalized, resolved } = this.validatePathInSandbox(record.path);
    const isActive = this.matchesActive(normalized, resolved);
    if (isActive && this.activeBuffer?.hasExternalConflict) {
      return this.makeRevertConflict(record, "external_conflict", false, {
        currentHash: this.activeBuffer.contentHash,
      });
    }

    const currentContent = isActive
      ? this.activeBuffer!.content
      : this.readDiskContentOrNull(record.path);
    const currentHash = currentContent !== null ? hashContent(currentContent) : null;

    if (record.kind === "delete") {
      if ((inspection.status === "exists_file" || isActive) && !force) {
        return this.makeRevertConflict(record, "already_exists", true, { currentHash });
      }
    } else if (!force && record.resultHash !== null && currentHash !== record.resultHash) {
      return this.makeRevertConflict(record, "hash_mismatch", true, { currentHash });
    }

    this.workspace.saveFile(record.path, record.beforeContent);
    const openFile = isActive ? this.applySavedActiveBuffer(record.beforeContent) : null;

    return {
      status: "reverted",
      id: record.id,
      kind: record.kind,
      path: record.path,
      entryKind: "file",
      openFile,
      revertedAt,
    };
  }

  private migrateFilePath(
    oldPath: string,
    oldCanonicalPath: string,
    newPath: string,
    newCanonicalPath: string,
  ): void {
    if (
      this.activeBuffer &&
      (this.activeBuffer.path === oldPath || this.activeBuffer.canonicalPath === oldCanonicalPath)
    ) {
      this.activeBuffer.path = newPath;
      this.activeBuffer.canonicalPath = newCanonicalPath;
    }
  }

  private migrateFolderPrefix(oldPath: string, newPath: string): void {
    const oldPrefix = `${oldPath}/`;

    if (this.activeBuffer && this.activeBuffer.path.startsWith(oldPrefix)) {
      const nextActivePath = `${newPath}${this.activeBuffer.path.slice(oldPath.length)}`;
      this.activeBuffer.path = nextActivePath;
      this.activeBuffer.canonicalPath = sandbox.resolveForWrite(
        this.workspace.root,
        nextActivePath,
      );
    }
  }

  private matchesDeleteScope(
    entryPath: string,
    entryCanonicalPath: string,
    targetPath: string,
    targetCanonicalPath: string | null,
    kind: DeleteEntryKind,
  ): boolean {
    if (kind === "file") {
      return (
        entryPath === targetPath ||
        (targetCanonicalPath !== null && entryCanonicalPath === targetCanonicalPath)
      );
    }
    return (
      entryPath === targetPath ||
      entryPath.startsWith(`${targetPath}/`) ||
      (targetCanonicalPath !== null && sandbox.isInsideRoot(targetCanonicalPath, entryCanonicalPath))
    );
  }

  private validatePathInSandbox(relPath: string): { normalized: string; resolved: string } {
    const normalized = toForwardSlashRelative(relPath);
    const resolved = sandbox.resolveForWrite(this.workspace.root, relPath);
    return { normalized, resolved };
  }

  private matchesActive(normalized: string, resolved: string): boolean {
    if (!this.activeBuffer) {
      return false;
    }
    return normalized === this.activeBuffer.path || resolved === this.activeBuffer.canonicalPath;
  }

  private applySavedActiveBuffer(
    content: string,
    contentHash = hashContent(content),
  ): OpenFileBuffer | null {
    if (!this.activeBuffer) {
      return null;
    }
    this.activeBuffer.canonicalPath = sandbox.resolveExisting(
      this.workspace.root,
      this.activeBuffer.path,
    );
    this.activeBuffer.content = content;
    this.activeBuffer.contentHash = contentHash;
    this.activeBuffer.diskHash = contentHash;
    this.activeBuffer.hasExternalConflict = false;
    return toSnapshot(this.activeBuffer);
  }

  private makeRevertConflict(
    record: ProposalHistoryRecord,
    conflictReason: RevertHistoryConflictReason,
    canForceRevert: boolean,
    extra?: {
      readonly currentHash?: string | null;
      readonly folderSummary?: FolderContentSummary;
    },
  ): ConflictedRevertHistoryResult {
    return {
      status: "conflict",
      entry: toProposalHistorySummary(record),
      currentHash: extra?.currentHash ?? null,
      conflictReason,
      canForceRevert,
      ...(extra?.folderSummary !== undefined ? { folderSummary: extra.folderSummary } : {}),
    };
  }

  private buildHistoryRecord(details: {
    readonly kind: ProposalHistoryKind;
    readonly path: string;
    readonly entryKind?: DeleteEntryKind;
    readonly previousPath?: string;
    readonly origin?: Partial<ProposalOrigin>;
    readonly reason: string;
    readonly baseHash: string | null;
    readonly resultHash: string | null;
    readonly beforeContent: string | null;
    readonly afterContent: string | null;
    readonly addedLines: number;
    readonly removedLines: number;
  }): ProposalHistoryRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    const { source, actor } = normalizeProposalOrigin(details.origin);
    return {
      id,
      proposalId: id,
      kind: details.kind,
      path: details.path,
      ...(details.entryKind !== undefined ? { entryKind: details.entryKind } : {}),
      ...(details.previousPath !== undefined ? { previousPath: details.previousPath } : {}),
      source,
      actor: cloneActor(actor),
      reason: details.reason,
      proposedAt: now,
      acceptedAt: now,
      forceOverwritten: false,
      baseHash: details.baseHash,
      resultHash: details.resultHash,
      addedLines: details.addedLines,
      removedLines: details.removedLines,
      beforeContent: details.beforeContent,
      afterContent: details.afterContent,
    };
  }

  private readDiskContentOrNull(relPath: string): string | null {
    try {
      return this.workspace.readFile(relPath);
    } catch (err) {
      if (err instanceof WorkspaceError && err.code === "NotFound") {
        return null;
      }
      throw err;
    }
  }

  private readDiskHashOrNull(relPath: string): string | null {
    const content = this.readDiskContentOrNull(relPath);
    return content !== null ? hashContent(content) : null;
  }
}
