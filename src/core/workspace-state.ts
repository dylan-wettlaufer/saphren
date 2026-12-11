import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  AcceptAllProposalsResult,
  AcceptedProposalResult,
  AcceptProposalOptions,
  AcceptProposalResult,
  CloseActiveFileOptions,
  ConflictedProposalResult,
  ConflictedRevertHistoryResult,
  DeleteEntryKind,
  DiffLine,
  FolderContentSummary,
  OpenFileBuffer,
  OpenFileOptions,
  PendingChange,
  ProposalActor,
  ProposalKind,
  ProposalOrigin,
  ProposalSource,
  RevertHistoryConflictReason,
  RevertProposalHistoryOptions,
  RevertProposalHistoryResult,
  SaveActiveFileOptions,
  SaveActiveFileResult,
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
  matchContentLines,
  matchContentLinesWithRanges,
  Workspace,
  type CreateWorkspaceFolderResult,
  type SearchMatch,
  type WorkspaceTree,
} from "./workspace";

export type { OpenFileBuffer, PendingChange };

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
  /** Pending proposal re-keyed to `newPath`, or `null` if the file had no pending proposal. */
  readonly migratedProposal: PendingChange | null;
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
  /** Pending proposal re-keyed to `newPath`, or `null` if the file had no pending proposal. */
  readonly migratedProposal: PendingChange | null;
  /** Whether a rename was performed on disk (`false` for identical-name no-ops). */
  readonly changed: boolean;
}

/** Outcome returned by `WorkspaceState.createUntitledFile`. */
export interface CreateUntitledFileResult {
  /** Forward-slash path of the newly created `.md` file relative to the workspace root. */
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
  /** Pending proposals inside the renamed folder whose paths were migrated. */
  readonly migratedProposals: readonly PendingChange[];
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
  /** Pending proposal re-keyed to `newPath`, or `null` if the moved file had none. */
  readonly migratedProposal: PendingChange | null;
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
  /** Pending proposals inside the moved folder whose paths were migrated. */
  readonly migratedProposals: readonly PendingChange[];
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
  /** Pending proposals targeting this file or files inside this folder. */
  readonly affectedProposals: readonly PendingChange[];
}

/** Outcome returned by `WorkspaceState.prepareDeleteProposal`. */
export type PrepareDeleteProposalResult =
  | {
      readonly status: "ready";
      readonly proposal: PendingChange;
      readonly impact: DeleteImpact;
      /** Live file content right before trashing (`null` for folder deletes). */
      readonly beforeContent: string | null;
    }
  | {
      readonly status: "conflict";
      readonly conflict: ConflictedProposalResult;
    };

/** State cleanup summary returned by `WorkspaceState.applyDeleted`. */
export interface AppliedDeleteResult {
  /** Forward-slash path of the deleted file or folder relative to the workspace root. */
  readonly deletedPath: string;
  /** Whether the deleted entry was a file or folder. */
  readonly kind: DeleteEntryKind;
  /** Whether the active editor buffer was closed because it was trashed. */
  readonly closedActiveFile: boolean;
  /** IDs of pending proposals dropped because their target paths were trashed. */
  readonly droppedProposalIds: readonly string[];
}

/** Outcome returned by `WorkspaceState.acceptProposalWithRecord`. */
export interface AcceptProposalWithRecordResult {
  readonly result: AcceptProposalResult;
  /** Persisted history record when `result.status === "accepted"`, otherwise `null`. */
  readonly historyRecord: ProposalHistoryRecord | null;
}

/** Outcome returned by `WorkspaceState.acceptAllProposalsWithRecords`. */
export interface AcceptAllProposalsWithRecordsResult {
  readonly result: AcceptAllProposalsResult;
  /** Persisted history records for every accepted proposal in this batch. */
  readonly historyRecords: readonly ProposalHistoryRecord[];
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
  const source: ProposalSource = origin?.source === "acp" ? "acp" : DEFAULT_PROPOSAL_SOURCE;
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

interface InternalProposal {
  readonly id: string;
  readonly kind: ProposalKind;
  readonly path: string;
  readonly canonicalPath: string;
  readonly source: ProposalSource;
  readonly actor: ProposalActor;
  readonly baseHash: string | null;
  readonly proposedContent: string;
  readonly reason: string;
  readonly diffLines: readonly DiffLine[];
  readonly createdAt: string;
  readonly entryKind?: DeleteEntryKind;
  readonly targetPath?: string;
  readonly missingParents?: readonly string[];
  readonly deleteSummary?: FolderContentSummary;
  readonly deletePreviewContent?: string;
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

function toProposalSnapshot(proposal: InternalProposal): PendingChange {
  return {
    id: proposal.id,
    kind: proposal.kind,
    path: proposal.path,
    source: proposal.source,
    actor: cloneActor(proposal.actor),
    baseHash: proposal.baseHash,
    proposedContent: proposal.proposedContent,
    reason: proposal.reason,
    diffLines: proposal.diffLines.map((line) => ({ ...line })),
    createdAt: proposal.createdAt,
    ...(proposal.entryKind !== undefined ? { entryKind: proposal.entryKind } : {}),
    ...(proposal.targetPath !== undefined ? { targetPath: proposal.targetPath } : {}),
    ...(proposal.missingParents !== undefined
      ? { missingParents: [...proposal.missingParents] }
      : {}),
    ...(proposal.deleteSummary !== undefined
      ? { deleteSummary: { ...proposal.deleteSummary } }
      : {}),
    ...(proposal.deletePreviewContent !== undefined
      ? { deletePreviewContent: proposal.deletePreviewContent }
      : {}),
  };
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
 * pending edit proposal queue on top of a sandboxed `Workspace`.
 */
export class WorkspaceState {
  readonly workspace: Workspace;
  private activeBuffer: InternalBuffer | null = null;
  private readonly pendingProposals = new Map<string, InternalProposal>();
  private readonly proposalIdByCanonicalPath = new Map<string, string>();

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

  /** Read-only snapshot of all pending proposals keyed by proposal UUID. */
  get proposals(): ReadonlyMap<string, PendingChange> {
    const snapshot = new Map<string, PendingChange>();
    for (const [id, proposal] of this.pendingProposals) {
      snapshot.set(id, toProposalSnapshot(proposal));
    }
    return snapshot;
  }

  /** Returns all pending proposals in insertion order. */
  listProposals(): PendingChange[] {
    return Array.from(this.pendingProposals.values(), toProposalSnapshot);
  }

  /** Returns a snapshot of the pending proposal with the given `id`, or `null` if absent. */
  getProposal(id: string): PendingChange | null {
    const proposal = this.pendingProposals.get(id);
    return proposal ? toProposalSnapshot(proposal) : null;
  }

  /** Returns the pending proposal targeting `relPath`, or `null` if none exists. */
  getProposalForPath(relPath: string): PendingChange | null {
    const { normalized, resolved } = this.validatePathInSandbox(relPath);
    const id = this.proposalIdByCanonicalPath.get(resolved);
    if (id !== undefined) {
      const proposal = this.pendingProposals.get(id);
      if (proposal) {
        return toProposalSnapshot(proposal);
      }
    }
    for (const proposal of this.pendingProposals.values()) {
      if (proposal.path === normalized) {
        return toProposalSnapshot(proposal);
      }
    }
    return null;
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
   * without writing unsaved content to disk, and migrates any pending edit proposal
   * for the active file to its new path.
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
        migratedProposal: null,
        changed: false,
      };
    }

    const migratedProposal = this.migrateFilePath(
      oldPath,
      oldCanonicalPath,
      renamed.newPath,
      renamed.canonicalPath,
    );

    return {
      oldPath,
      newPath: renamed.newPath,
      buffer: toSnapshot(this.activeBuffer),
      migratedProposal,
      changed: true,
    };
  }

  /**
   * Renames any existing `.md` file in place within its directory, preserving any
   * dirty active buffer if that file is open and migrating any pending proposal.
   */
  renameFile(oldRelPath: string, newFileName: string): RenameFileStateResult {
    const oldCanonicalPath = sandbox.resolveExisting(this.workspace.root, oldRelPath);
    const renamed = this.workspace.renameFile(oldRelPath, newFileName);

    if (!renamed.changed) {
      return {
        oldPath: renamed.oldPath,
        newPath: renamed.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        migratedProposal: null,
        changed: false,
      };
    }

    const migratedProposal = this.migrateFilePath(
      renamed.oldPath,
      oldCanonicalPath,
      renamed.newPath,
      renamed.canonicalPath,
    );

    return {
      oldPath: renamed.oldPath,
      newPath: renamed.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      migratedProposal,
      changed: true,
    };
  }

  /**
   * Moves an existing `.md` file into `destParentDir` (`""` or `"."` for workspace root),
   * preserving any dirty active buffer and migrating any pending proposal to the new path.
   */
  moveFile(oldRelPath: string, destParentDir = ""): MoveFileResult {
    const oldCanonicalPath = sandbox.resolveExisting(this.workspace.root, oldRelPath);
    const moved = this.workspace.moveFile(oldRelPath, destParentDir);

    if (!moved.changed) {
      return {
        oldPath: moved.oldPath,
        newPath: moved.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        migratedProposal: null,
        changed: false,
      };
    }

    const migratedProposal = this.migrateFilePath(
      moved.oldPath,
      oldCanonicalPath,
      moved.newPath,
      moved.canonicalPath,
    );

    return {
      oldPath: moved.oldPath,
      newPath: moved.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      migratedProposal,
      changed: true,
    };
  }

  /**
   * Immediately creates an empty `Untitled.md` (or `Untitled N.md`) file inside
   * `parentDir` (defaults to workspace root) and opens it as the active buffer.
   *
   * Checks the dirty-buffer guard before writing to disk so cancelling an unsaved
   * changes prompt never leaves behind an orphan file.
   */
  createUntitledFile(parentDir?: string, options?: OpenFileOptions): CreateUntitledFileResult {
    if (this.activeBuffer && computeIsDirty(this.activeBuffer) && !options?.discardDirty) {
      throw WorkspaceError.unsavedChanges(this.activeBuffer.path);
    }

    const created = this.workspace.createUntitledFile(parentDir);
    const diskHash = hashContent("");
    this.activeBuffer = {
      path: created.path,
      canonicalPath: created.canonicalPath,
      content: "",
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
   * buffer and migrating any pending proposals located under the renamed folder.
   */
  renameFolder(oldRelDir: string, newFolderName: string): RenameFolderResult {
    const renamed = this.workspace.renameFolder(oldRelDir, newFolderName);

    if (!renamed.changed) {
      return {
        oldPath: renamed.oldPath,
        newPath: renamed.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        migratedProposals: [],
        changed: false,
      };
    }

    const migratedProposals = this.migrateFolderPrefix(renamed.oldPath, renamed.newPath);

    return {
      oldPath: renamed.oldPath,
      newPath: renamed.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      migratedProposals,
      changed: true,
    };
  }

  /**
   * Moves an existing folder into `destParentDir` (`""` or `"."` for workspace root),
   * remapping any active open buffer and every pending proposal under `<oldFolder>/`.
   */
  moveFolder(oldRelDir: string, destParentDir = ""): MoveFolderResult {
    const moved = this.workspace.moveFolder(oldRelDir, destParentDir);

    if (!moved.changed) {
      return {
        oldPath: moved.oldPath,
        newPath: moved.newPath,
        activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        migratedProposals: [],
        changed: false,
      };
    }

    const migratedProposals = this.migrateFolderPrefix(moved.oldPath, moved.newPath);

    return {
      oldPath: moved.oldPath,
      newPath: moved.newPath,
      activeFile: this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
      migratedProposals,
      changed: true,
    };
  }

  /**
   * Validates a delete target in the workspace sandbox and reports whether trashing it
   * would affect an open/dirty editor buffer or any pending edit proposals.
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

    const affectedProposals: PendingChange[] = [];
    for (const proposal of this.pendingProposals.values()) {
      if (
        this.matchesDeleteScope(
          proposal.path,
          proposal.canonicalPath,
          resolved.normalizedPath,
          resolved.canonicalPath,
          kind,
        )
      ) {
        affectedProposals.push(toProposalSnapshot(proposal));
      }
    }

    return {
      path: resolved.normalizedPath,
      kind,
      targetPath: resolved.targetPath,
      canonicalPath: resolved.canonicalPath,
      affectsActiveFile,
      activeFilePath: affectsActiveFile && this.activeBuffer ? this.activeBuffer.path : null,
      hasUnsavedChanges,
      affectedProposals,
    };
  }

  /**
   * Reconciles in-memory state after a file or folder has been moved to the OS trash,
   * closing the active buffer if affected and dropping proposals tied to deleted paths.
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

    const droppedProposalIds: string[] = [];
    for (const proposal of Array.from(this.pendingProposals.values())) {
      if (
        this.matchesDeleteScope(
          proposal.path,
          proposal.canonicalPath,
          normalizedPath,
          canonicalPath,
          kind,
        )
      ) {
        this.removeProposal(proposal);
        droppedProposalIds.push(proposal.id);
      }
    }

    return {
      deletedPath: normalizedPath,
      kind,
      closedActiveFile,
      droppedProposalIds,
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

  /** Lists all `.md` files and directories (including empty directories) under the workspace. */
  listTree(subpath?: string): WorkspaceTree {
    return this.workspace.listTree(subpath);
  }

  /** Lists all `.md` files under the workspace or an optional `subpath`. */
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
    if (this.activeBuffer && !matchedActive) {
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

    const files = this.workspace.listFiles();
    const activeBuffer = this.activeBuffer;

    // Include an externally-deleted open buffer in sorted path order so truncation stays deterministic.
    if (
      activeBuffer &&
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
   * Stages a proposed edit to a `.md` file without writing to disk.
   *
   * Reads the current file content via `readFile(relPath)` (live unsaved buffer
   * if open, else disk) to compute `baseHash` and `diffLines`, and enforces at
   * most one active proposal per canonical file path by replacing any prior one.
   */
  proposeEdit(
    relPath: string,
    newContent: string,
    reason: string,
    origin?: Partial<ProposalOrigin>,
  ): PendingChange {
    const { normalized, resolved } = this.validatePathInSandbox(relPath);
    sandbox.ensureMarkdownPath(relPath, relPath);
    sandbox.ensureMarkdownPath(resolved, relPath);

    const current = this.readFile(relPath);
    const canonicalPath =
      this.activeBuffer && this.matchesActive(normalized, resolved)
        ? this.activeBuffer.canonicalPath
        : sandbox.resolveExisting(this.workspace.root, relPath);

    const existingId = this.proposalIdByCanonicalPath.get(canonicalPath);
    if (existingId !== undefined) {
      this.pendingProposals.delete(existingId);
    }

    const { source, actor } = normalizeProposalOrigin(origin);
    const proposal: InternalProposal = {
      id: randomUUID(),
      kind: "edit",
      path: current.path,
      canonicalPath,
      source,
      actor,
      baseHash: current.contentHash,
      proposedContent: newContent,
      reason,
      diffLines: computeLineDiff(current.content, newContent),
      createdAt: new Date().toISOString(),
    };

    this.pendingProposals.set(proposal.id, proposal);
    this.proposalIdByCanonicalPath.set(canonicalPath, proposal.id);

    return toProposalSnapshot(proposal);
  }

  /**
   * Stages a proposed new `.md` file without writing to disk.
   *
   * Validates path segments and sandbox boundaries, rejects existing disk entries,
   * ancestor-file blocks (on disk or in pending proposals), and incompatible pending
   * proposals. Replaces any prior pending `create_file` proposal for the same path.
   */
  proposeCreateFile(
    relPath: string,
    content: string,
    reason: string,
    origin?: Partial<ProposalOrigin>,
  ): PendingChange {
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

    const normalizedLower = normalized.toLowerCase();
    let replacedProposal: InternalProposal | null = null;
    for (const existing of this.pendingProposals.values()) {
      const existingLower = existing.path.toLowerCase();
      const existingTargetLower = existing.targetPath?.toLowerCase();
      const samePath =
        existing.canonicalPath === inspection.resolvedPath || existingLower === normalizedLower;
      if (samePath) {
        if (existing.kind === "create_file") {
          replacedProposal = existing;
          continue;
        }
        throw WorkspaceError.alreadyExists(normalized);
      }
      if (existingTargetLower !== undefined && existingTargetLower === normalizedLower) {
        throw WorkspaceError.alreadyExists(normalized);
      }

      // Block creating under a pending file path (e.g. `foo.md/bar.md` when `foo.md` is pending).
      if (
        (existing.kind === "create_file" || existing.kind === "edit") &&
        normalizedLower.startsWith(`${existingLower}/`)
      ) {
        throw WorkspaceError.notADirectory(normalized);
      }
      if (
        existing.kind === "move" &&
        existing.entryKind === "file" &&
        existingTargetLower !== undefined &&
        normalizedLower.startsWith(`${existingTargetLower}/`)
      ) {
        throw WorkspaceError.notADirectory(normalized);
      }

      // Block creating a file where a pending descendant already assumes a folder.
      if (
        existingLower.startsWith(`${normalizedLower}/`) ||
        (existingTargetLower !== undefined && existingTargetLower.startsWith(`${normalizedLower}/`))
      ) {
        throw WorkspaceError.alreadyExists(normalized);
      }
    }

    if (replacedProposal) {
      this.removeProposal(replacedProposal);
    }

    const { source, actor } = normalizeProposalOrigin(origin);
    const proposal: InternalProposal = {
      id: randomUUID(),
      kind: "create_file",
      path: normalized,
      canonicalPath: inspection.resolvedPath,
      source,
      actor,
      baseHash: null,
      proposedContent: content,
      reason,
      diffLines: computeLineDiff("", content),
      createdAt: new Date().toISOString(),
    };

    this.pendingProposals.set(proposal.id, proposal);
    this.proposalIdByCanonicalPath.set(proposal.canonicalPath, proposal.id);

    return toProposalSnapshot(proposal);
  }

  /**
   * Stages a proposed new directory without writing to disk.
   *
   * Validates path segments and sandbox boundaries, rejects existing disk entries,
   * ancestor-file blocks (on disk or in pending proposals), and incompatible pending
   * proposals. Replaces any prior pending `create_folder` proposal for the same path.
   */
  proposeCreateFolder(
    relPath: string,
    reason: string,
    origin?: Partial<ProposalOrigin>,
  ): PendingChange {
    const normalized = sandbox.validateNewFolderPath(relPath);
    const inspection = this.workspace.inspectCreateTarget(normalized);
    if (inspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(normalized);
    }
    if (inspection.status === "exists_file" || inspection.status === "exists_directory") {
      throw WorkspaceError.alreadyExists(normalized);
    }

    const normalizedLower = normalized.toLowerCase();
    let replacedProposal: InternalProposal | null = null;
    for (const existing of this.pendingProposals.values()) {
      const existingLower = existing.path.toLowerCase();
      const existingTargetLower = existing.targetPath?.toLowerCase();
      const samePath =
        existing.canonicalPath === inspection.resolvedPath || existingLower === normalizedLower;
      if (samePath) {
        if (existing.kind === "create_folder") {
          replacedProposal = existing;
          continue;
        }
        throw WorkspaceError.alreadyExists(normalized);
      }
      if (existingTargetLower !== undefined && existingTargetLower === normalizedLower) {
        throw WorkspaceError.alreadyExists(normalized);
      }

      // Block creating a folder under a pending file path (e.g. `foo.md/sub`).
      if (
        (existing.kind === "create_file" || existing.kind === "edit") &&
        normalizedLower.startsWith(`${existingLower}/`)
      ) {
        throw WorkspaceError.notADirectory(normalized);
      }
      if (
        existing.kind === "move" &&
        existing.entryKind === "file" &&
        existingTargetLower !== undefined &&
        normalizedLower.startsWith(`${existingTargetLower}/`)
      ) {
        throw WorkspaceError.notADirectory(normalized);
      }
    }

    if (replacedProposal) {
      this.removeProposal(replacedProposal);
    }

    const { source, actor } = normalizeProposalOrigin(origin);
    const proposal: InternalProposal = {
      id: randomUUID(),
      kind: "create_folder",
      path: normalized,
      canonicalPath: inspection.resolvedPath,
      source,
      actor,
      baseHash: null,
      proposedContent: "",
      reason,
      diffLines: [],
      createdAt: new Date().toISOString(),
    };

    this.pendingProposals.set(proposal.id, proposal);
    this.proposalIdByCanonicalPath.set(proposal.canonicalPath, proposal.id);

    return toProposalSnapshot(proposal);
  }

  /**
   * Stages a proposed move or rename of an existing `.md` file or folder without
   * mutating disk.
   *
   * Enforces `.md` on file moves, blocks moving folders into themselves/subfolders,
   * validates sandbox boundaries and destination availability, computes missing
   * parent folders for `mkdir -p`, and replaces any prior proposal on `fromRelPath`.
   */
  proposeMove(
    fromRelPath: string,
    toRelPath: string,
    reason: string,
    origin?: Partial<ProposalOrigin>,
  ): PendingChange {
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

    const isCaseOnlyLeafRename = isCaseOnlyLeafRenamePath(entry.normalizedPath, normalizedTo);
    const inspection = this.workspace.inspectCreateTarget(normalizedTo);
    if (inspection.status === "ancestor_not_directory") {
      throw WorkspaceError.notADirectory(toRelPath);
    }
    if (
      (inspection.status === "exists_file" || inspection.status === "exists_directory") &&
      !isCaseOnlyLeafRename
    ) {
      throw WorkspaceError.alreadyExists(normalizedTo);
    }
    if (
      !isCaseOnlyLeafRename &&
      this.activeBuffer &&
      this.matchesActive(normalizedTo, inspection.resolvedPath)
    ) {
      throw WorkspaceError.alreadyExists(normalizedTo);
    }

    let replacedProposal: InternalProposal | null = null;
    for (const existing of this.pendingProposals.values()) {
      const existingLower = existing.path.toLowerCase();
      const sameSource =
        existing.canonicalPath === entry.canonicalPath || existingLower === fromLower;
      if (sameSource) {
        replacedProposal = existing;
        continue;
      }

      const existingTargetLower = existing.targetPath?.toLowerCase();
      if (existingLower === toLower || existingTargetLower === toLower) {
        throw WorkspaceError.alreadyExists(normalizedTo);
      }

      if (
        (existing.kind === "create_file" || existing.kind === "edit") &&
        toLower.startsWith(`${existingLower}/`)
      ) {
        throw WorkspaceError.notADirectory(normalizedTo);
      }
      if (
        existing.kind === "move" &&
        existing.entryKind === "file" &&
        existingTargetLower !== undefined &&
        toLower.startsWith(`${existingTargetLower}/`)
      ) {
        throw WorkspaceError.notADirectory(normalizedTo);
      }

      if (
        entry.kind === "file" &&
        (existingLower.startsWith(`${toLower}/`) ||
          (existingTargetLower !== undefined && existingTargetLower.startsWith(`${toLower}/`)))
      ) {
        throw WorkspaceError.alreadyExists(normalizedTo);
      }
    }

    if (replacedProposal) {
      this.removeProposal(replacedProposal);
    }

    const { source, actor } = normalizeProposalOrigin(origin);
    const missingParents = this.workspace.listMissingParentFolders(normalizedTo);
    const proposal: InternalProposal = {
      id: randomUUID(),
      kind: "move",
      path: entry.normalizedPath,
      canonicalPath: entry.canonicalPath,
      source,
      actor,
      baseHash: null,
      proposedContent: "",
      reason,
      diffLines: [],
      createdAt: new Date().toISOString(),
      entryKind: entry.kind,
      targetPath: normalizedTo,
      missingParents,
    };

    this.pendingProposals.set(proposal.id, proposal);
    this.proposalIdByCanonicalPath.set(proposal.canonicalPath, proposal.id);

    return toProposalSnapshot(proposal);
  }

  /**
   * Stages a proposed deletion (via OS Trash on approval) of an existing `.md` file
   * or folder without mutating disk.
   *
   * Captures a live content preview for files or exact nested file/subfolder counts
   * for folders so the user can review destructive impact before confirming.
   */
  proposeDelete(
    relPath: string,
    reason: string,
    origin?: Partial<ProposalOrigin>,
  ): PendingChange {
    const entry = this.workspace.inspectExistingEntry(relPath);

    let deletePreviewContent: string | undefined;
    let deleteSummary: FolderContentSummary | undefined;
    if (entry.kind === "file") {
      deletePreviewContent = this.readFile(entry.normalizedPath).content;
    } else {
      deleteSummary = this.workspace.countFolderContents(entry.normalizedPath);
    }

    const existingId = this.proposalIdByCanonicalPath.get(entry.canonicalPath);
    if (existingId !== undefined) {
      const existing = this.pendingProposals.get(existingId);
      if (existing) {
        this.removeProposal(existing);
      }
    }

    const { source, actor } = normalizeProposalOrigin(origin);
    const proposal: InternalProposal = {
      id: randomUUID(),
      kind: "delete",
      path: entry.normalizedPath,
      canonicalPath: entry.canonicalPath,
      source,
      actor,
      baseHash: null,
      proposedContent: "",
      reason,
      diffLines: [],
      createdAt: new Date().toISOString(),
      entryKind: entry.kind,
      ...(deleteSummary !== undefined ? { deleteSummary } : {}),
      ...(deletePreviewContent !== undefined ? { deletePreviewContent } : {}),
    };

    this.pendingProposals.set(proposal.id, proposal);
    this.proposalIdByCanonicalPath.set(proposal.canonicalPath, proposal.id);

    return toProposalSnapshot(proposal);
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

  /** Returns true when the currently open file is targeted by or inside a pending `move` proposal. */
  isActiveFileAffectedByMove(id: string): boolean {
    const proposal = this.pendingProposals.get(id);
    if (!proposal || proposal.kind !== "move" || !this.activeBuffer) {
      return false;
    }
    return this.isActiveFileAffectedByPath(proposal.path, proposal.entryKind ?? "file");
  }

  /**
   * Validates a pending `delete` proposal against live disk and active-buffer state
   * before sending the target to the OS trash.
   */
  prepareDeleteProposal(id: string): PrepareDeleteProposalResult {
    const proposal = this.pendingProposals.get(id);
    if (!proposal) {
      throw WorkspaceError.proposalNotFound(id);
    }
    if (proposal.kind !== "delete" || !proposal.entryKind) {
      throw WorkspaceError.proposalNotFound(id);
    }

    let currentEntry;
    try {
      currentEntry = this.workspace.inspectExistingEntry(proposal.path);
    } catch (err) {
      if (err instanceof WorkspaceError && err.code === "NotFound") {
        return {
          status: "conflict",
          conflict: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: null,
            conflictReason: "source_missing",
            canForceOverwrite: false,
          },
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
          conflict: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: null,
            conflictReason: "type_mismatch",
            canForceOverwrite: false,
          },
        };
      }
      throw err;
    }

    if (currentEntry.kind !== proposal.entryKind) {
      return {
        status: "conflict",
        conflict: {
          status: "conflict",
          proposal: toProposalSnapshot(proposal),
          currentHash: null,
          conflictReason: "type_mismatch",
          canForceOverwrite: false,
        },
      };
    }

    const impact = this.inspectDelete(proposal.path, proposal.entryKind);
    if (impact.affectsActiveFile && this.activeBuffer?.hasExternalConflict) {
      return {
        status: "conflict",
        conflict: {
          status: "conflict",
          proposal: toProposalSnapshot(proposal),
          currentHash: this.activeBuffer.contentHash,
          conflictReason: "external_conflict",
          canForceOverwrite: false,
        },
      };
    }

    const beforeContent =
      proposal.entryKind === "file"
        ? impact.affectsActiveFile && this.activeBuffer
          ? this.activeBuffer.content
          : this.readDiskContentOrNull(proposal.path)
        : null;

    return {
      status: "ready",
      proposal: toProposalSnapshot(proposal),
      impact,
      beforeContent,
    };
  }

  /**
   * Finalizes in-memory workspace state after a `delete` proposal's target has been
   * moved to the OS trash, closing any affected active file and dropping obsolete proposals.
   */
  completeDeleteProposal(id: string, impact: DeleteImpact): AcceptedProposalResult {
    return this.completeDeleteProposalWithRecord(id, impact).result;
  }

  /**
   * Finalizes in-memory workspace state after a `delete` proposal's target has been
   * moved to the OS trash and returns a `ProposalHistoryRecord` capturing the deleted content.
   */
  completeDeleteProposalWithRecord(
    id: string,
    impact: DeleteImpact,
    beforeContentOverride?: string | null,
  ): {
    readonly result: AcceptedProposalResult;
    readonly historyRecord: ProposalHistoryRecord | null;
  } {
    const proposal = this.pendingProposals.get(id);
    const beforeContent =
      beforeContentOverride !== undefined
        ? beforeContentOverride
        : impact.kind === "file"
          ? impact.affectsActiveFile && this.activeBuffer
            ? this.activeBuffer.content
            : (proposal?.deletePreviewContent ?? null)
          : null;
    const applied = this.applyDeleted(impact.path, impact.kind, impact.canonicalPath);
    if (proposal && this.pendingProposals.has(id)) {
      this.removeProposal(proposal);
    }

    const counts =
      beforeContent !== null
        ? countLineDiffChanges(computeLineDiff(beforeContent, ""))
        : { added: 0, removed: 0 };

    return {
      result: {
        status: "accepted",
        id,
        kind: "delete",
        path: applied.deletedPath,
        entryKind: applied.kind,
        openFile: null,
        closedActiveFile: applied.closedActiveFile,
      },
      historyRecord: proposal
        ? this.buildHistoryRecord(proposal, {
            pathOverride: applied.deletedPath,
            entryKind: applied.kind,
            baseHashOverride: beforeContent !== null ? hashContent(beforeContent) : null,
            beforeContent,
            afterContent: null,
            resultHash: null,
            addedLines: 0,
            removedLines: counts.removed,
            forceOverwritten: false,
          })
        : null,
    };
  }

  /**
   * Accepts a pending proposal by `id`, applying edits, creations, or moves to disk
   * and updating the active open buffer if affected.
   *
   * Note: `delete` proposals require OS Trash handling in `AppController` via
   * `prepareDeleteProposal` + `completeDeleteProposal`.
   */
  acceptProposal(id: string, options?: AcceptProposalOptions): AcceptProposalResult {
    return this.acceptProposalWithRecord(id, options).result;
  }

  /**
   * Accepts a pending proposal by `id` and returns both the public `AcceptProposalResult`
   * and a `ProposalHistoryRecord` capturing exact pre/post snapshots when accepted.
   */
  acceptProposalWithRecord(
    id: string,
    options?: AcceptProposalOptions,
  ): AcceptProposalWithRecordResult {
    const proposal = this.pendingProposals.get(id);
    if (!proposal) {
      throw WorkspaceError.proposalNotFound(id);
    }

    const force = options?.force === true;

    if (proposal.kind === "delete") {
      throw WorkspaceError.invalidMove(
        proposal.path,
        "delete proposals must be accepted via the OS trash handler",
      );
    }

    if (proposal.kind === "move") {
      const entryKind = proposal.entryKind ?? "file";
      const targetPath = proposal.targetPath ?? "";

      let currentEntry;
      try {
        currentEntry = this.workspace.inspectExistingEntry(proposal.path);
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "NotFound") {
          return {
            result: {
              status: "conflict",
              proposal: toProposalSnapshot(proposal),
              currentHash: null,
              conflictReason: "source_missing",
              canForceOverwrite: false,
            },
            historyRecord: null,
          };
        }
        if (
          err instanceof WorkspaceError &&
          (err.code === "NotAFile" ||
            err.code === "NotADirectory" ||
            err.code === "UnsupportedFileType")
        ) {
          return {
            result: {
              status: "conflict",
              proposal: toProposalSnapshot(proposal),
              currentHash: null,
              conflictReason: "type_mismatch",
              canForceOverwrite: false,
            },
            historyRecord: null,
          };
        }
        throw err;
      }

      if (currentEntry.kind !== entryKind) {
        return {
          result: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: null,
            conflictReason: "type_mismatch",
            canForceOverwrite: false,
          },
          historyRecord: null,
        };
      }

      const activeAffected = this.isActiveFileAffectedByMove(proposal.id);
      if (activeAffected && this.activeBuffer?.hasExternalConflict) {
        return {
          result: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: this.activeBuffer.contentHash,
            conflictReason: "external_conflict",
            canForceOverwrite: false,
          },
          historyRecord: null,
        };
      }

      const isCaseOnlyLeafRename = isCaseOnlyLeafRenamePath(proposal.path, targetPath);
      const destInspection = this.workspace.inspectCreateTarget(targetPath);
      if (destInspection.status === "ancestor_not_directory") {
        return {
          result: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: null,
            conflictReason: "type_mismatch",
            canForceOverwrite: false,
          },
          historyRecord: null,
        };
      }
      if (
        (destInspection.status === "exists_file" || destInspection.status === "exists_directory") &&
        !isCaseOnlyLeafRename
      ) {
        return {
          result: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: null,
            conflictReason: "already_exists",
            canForceOverwrite: false,
          },
          historyRecord: null,
        };
      }

      const moved = this.workspace.moveEntry(proposal.path, targetPath, entryKind);
      this.removeProposal(proposal);

      if (moved.changed) {
        if (entryKind === "file") {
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
        result: {
          status: "accepted",
          id: proposal.id,
          kind: "move",
          path: moved.oldPath,
          targetPath: moved.newPath,
          entryKind,
          openFile: activeAffected && this.activeBuffer ? toSnapshot(this.activeBuffer) : null,
        },
        historyRecord: this.buildHistoryRecord(proposal, {
          pathOverride: moved.newPath,
          previousPath: moved.oldPath,
          beforeContent: null,
          afterContent: null,
          resultHash: null,
          addedLines: 0,
          removedLines: 0,
          forceOverwritten: false,
        }),
      };
    }

    if (proposal.kind === "create_folder") {
      const inspection = this.workspace.inspectCreateTarget(proposal.path);
      if (inspection.status === "exists_file" || inspection.status === "ancestor_not_directory") {
        return {
          result: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: null,
            conflictReason: "type_mismatch",
            canForceOverwrite: false,
          },
          historyRecord: null,
        };
      }
      if (inspection.status === "available") {
        this.workspace.createFolder(proposal.path);
      }
      // If `exists_directory`, treat as an idempotent accept.
      this.removeProposal(proposal);
      return {
        result: {
          status: "accepted",
          id: proposal.id,
          kind: proposal.kind,
          path: proposal.path,
          openFile: null,
        },
        historyRecord: this.buildHistoryRecord(proposal, {
          beforeContent: null,
          afterContent: null,
          resultHash: null,
          addedLines: 0,
          removedLines: 0,
          forceOverwritten: false,
        }),
      };
    }

    if (proposal.kind === "create_file") {
      const inspection = this.workspace.inspectCreateTarget(proposal.path);
      if (
        inspection.status === "exists_directory" ||
        inspection.status === "ancestor_not_directory"
      ) {
        return {
          result: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash: null,
            conflictReason: "type_mismatch",
            canForceOverwrite: false,
          },
          historyRecord: null,
        };
      }

      const isActive = this.matchesProposalActive(proposal);
      const existsOnDisk = inspection.status === "exists_file";
      const beforeContent = isActive
        ? this.activeBuffer!.content
        : existsOnDisk
          ? this.readDiskContentOrNull(proposal.path)
          : null;
      if ((existsOnDisk || isActive) && !force) {
        const currentHash = beforeContent !== null ? hashContent(beforeContent) : null;
        return {
          result: {
            status: "conflict",
            proposal: toProposalSnapshot(proposal),
            currentHash,
            conflictReason: "already_exists",
            canForceOverwrite: true,
          },
          historyRecord: null,
        };
      }

      const forceOverwritten = force && (existsOnDisk || isActive);
      const afterContent = proposal.proposedContent;
      const resultHash = hashContent(afterContent);
      const counts = countLineDiffChanges(
        forceOverwritten ? computeLineDiff(beforeContent ?? "", afterContent) : proposal.diffLines,
      );

      this.workspace.saveFile(proposal.path, afterContent);

      const openFile = isActive ? this.applySavedActiveBuffer(afterContent, resultHash) : null;

      this.removeProposal(proposal);
      return {
        result: {
          status: "accepted",
          id: proposal.id,
          kind: proposal.kind,
          path: proposal.path,
          openFile,
        },
        historyRecord: this.buildHistoryRecord(proposal, {
          beforeContent,
          afterContent,
          resultHash,
          addedLines: counts.added,
          removedLines: counts.removed,
          forceOverwritten,
        }),
      };
    }

    const isActive = this.matchesProposalActive(proposal);
    const beforeContent = isActive
      ? this.activeBuffer!.content
      : this.readDiskContentOrNull(proposal.path);
    const currentHash = beforeContent !== null ? hashContent(beforeContent) : null;

    if (!force && currentHash !== proposal.baseHash) {
      return {
        result: {
          status: "conflict",
          proposal: toProposalSnapshot(proposal),
          currentHash,
          conflictReason: "hash_mismatch",
          canForceOverwrite: true,
        },
        historyRecord: null,
      };
    }

    const forceOverwritten = force && currentHash !== proposal.baseHash;
    const afterContent = proposal.proposedContent;
    const resultHash = hashContent(afterContent);
    const counts = countLineDiffChanges(
      forceOverwritten ? computeLineDiff(beforeContent ?? "", afterContent) : proposal.diffLines,
    );

    this.workspace.saveFile(proposal.path, afterContent);

    const openFile = isActive ? this.applySavedActiveBuffer(afterContent, resultHash) : null;

    this.removeProposal(proposal);

    return {
      result: {
        status: "accepted",
        id: proposal.id,
        kind: proposal.kind,
        path: proposal.path,
        openFile,
      },
      historyRecord: this.buildHistoryRecord(proposal, {
        beforeContent,
        afterContent,
        resultHash,
        addedLines: counts.added,
        removedLines: counts.removed,
        forceOverwritten,
      }),
    };
  }

  /**
   * Rejects and removes a pending proposal by `id` without touching disk or
   * the active open file buffer.
   */
  rejectProposal(id: string): PendingChange {
    const proposal = this.pendingProposals.get(id);
    if (!proposal) {
      throw WorkspaceError.proposalNotFound(id);
    }

    this.removeProposal(proposal);
    return toProposalSnapshot(proposal);
  }

  /**
   * Attempts to accept every non-destructive pending proposal with `force: false`,
   * applying clean proposals, leaving conflicted ones intact, and skipping `delete`
   * proposals so destructive actions always require explicit individual confirmation.
   */
  acceptAllProposals(): AcceptAllProposalsResult {
    return this.acceptAllProposalsWithRecords().result;
  }

  /**
   * Attempts to accept every pending proposal with `force: false`, returning both
   * the public `AcceptAllProposalsResult` and `ProposalHistoryRecord` entries tagged
   * with a shared `batchId` when multiple proposals are accepted together.
   */
  acceptAllProposalsWithRecords(): AcceptAllProposalsWithRecordsResult {
    const accepted: AcceptedProposalResult[] = [];
    const conflicted: ConflictedProposalResult[] = [];
    const skippedDeletes: PendingChange[] = [];
    const records: ProposalHistoryRecord[] = [];

    for (const id of Array.from(this.pendingProposals.keys())) {
      const proposal = this.pendingProposals.get(id);
      if (!proposal) {
        continue;
      }
      if (proposal.kind === "delete") {
        skippedDeletes.push(toProposalSnapshot(proposal));
        continue;
      }
      const { result, historyRecord } = this.acceptProposalWithRecord(id, { force: false });
      if (result.status === "accepted") {
        accepted.push(result);
        if (historyRecord) {
          records.push(historyRecord);
        }
      } else {
        conflicted.push(result);
      }
    }

    let historyRecords: ProposalHistoryRecord[] = records;
    if (records.length > 1) {
      const batchId = randomUUID();
      historyRecords = records.map((record) => ({ ...record, batchId }));
    }

    return {
      result: {
        accepted,
        conflicted,
        ...(skippedDeletes.length > 0 ? { skippedDeletes } : {}),
      },
      historyRecords,
    };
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
  ): PendingChange | null {
    if (
      this.activeBuffer &&
      (this.activeBuffer.path === oldPath || this.activeBuffer.canonicalPath === oldCanonicalPath)
    ) {
      this.activeBuffer.path = newPath;
      this.activeBuffer.canonicalPath = newCanonicalPath;
    }

    const existingId = this.proposalIdByCanonicalPath.get(oldCanonicalPath);
    const existingProposal =
      (existingId !== undefined ? this.pendingProposals.get(existingId) : undefined) ??
      Array.from(this.pendingProposals.values()).find((p) => p.path === oldPath);

    if (!existingProposal) {
      return null;
    }

    if (
      this.proposalIdByCanonicalPath.get(existingProposal.canonicalPath) === existingProposal.id
    ) {
      this.proposalIdByCanonicalPath.delete(existingProposal.canonicalPath);
    }
    const updatedProposal: InternalProposal = {
      ...existingProposal,
      path: newPath,
      canonicalPath: newCanonicalPath,
    };
    this.pendingProposals.set(updatedProposal.id, updatedProposal);
    this.proposalIdByCanonicalPath.set(newCanonicalPath, updatedProposal.id);
    return toProposalSnapshot(updatedProposal);
  }

  private migrateFolderPrefix(oldPath: string, newPath: string): PendingChange[] {
    const oldPrefix = `${oldPath}/`;

    if (this.activeBuffer && this.activeBuffer.path.startsWith(oldPrefix)) {
      const nextActivePath = `${newPath}${this.activeBuffer.path.slice(oldPath.length)}`;
      this.activeBuffer.path = nextActivePath;
      this.activeBuffer.canonicalPath = sandbox.resolveForWrite(
        this.workspace.root,
        nextActivePath,
      );
    }

    const migratedProposals: PendingChange[] = [];
    for (const proposal of Array.from(this.pendingProposals.values())) {
      if (proposal.path !== oldPath && !proposal.path.startsWith(oldPrefix)) {
        continue;
      }
      if (this.proposalIdByCanonicalPath.get(proposal.canonicalPath) === proposal.id) {
        this.proposalIdByCanonicalPath.delete(proposal.canonicalPath);
      }
      const nextPath =
        proposal.path === oldPath
          ? newPath
          : `${newPath}${proposal.path.slice(oldPath.length)}`;
      const nextCanonicalPath = sandbox.resolveForWrite(this.workspace.root, nextPath);
      const updatedProposal: InternalProposal = {
        ...proposal,
        path: nextPath,
        canonicalPath: nextCanonicalPath,
      };
      this.pendingProposals.set(updatedProposal.id, updatedProposal);
      this.proposalIdByCanonicalPath.set(nextCanonicalPath, updatedProposal.id);
      migratedProposals.push(toProposalSnapshot(updatedProposal));
    }

    return migratedProposals;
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

  private matchesProposalActive(proposal: InternalProposal): boolean {
    if (!this.activeBuffer) {
      return false;
    }
    return (
      proposal.path === this.activeBuffer.path ||
      proposal.canonicalPath === this.activeBuffer.canonicalPath
    );
  }

  private removeProposal(proposal: InternalProposal): void {
    this.pendingProposals.delete(proposal.id);
    if (this.proposalIdByCanonicalPath.get(proposal.canonicalPath) === proposal.id) {
      this.proposalIdByCanonicalPath.delete(proposal.canonicalPath);
    }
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

  private buildHistoryRecord(
    proposal: InternalProposal,
    details: {
      readonly pathOverride?: string;
      readonly entryKind?: DeleteEntryKind;
      readonly previousPath?: string;
      readonly baseHashOverride?: string | null;
      readonly beforeContent: string | null;
      readonly afterContent: string | null;
      readonly resultHash: string | null;
      readonly addedLines: number;
      readonly removedLines: number;
      readonly forceOverwritten: boolean;
    },
  ): ProposalHistoryRecord {
    const entryKind = details.entryKind ?? proposal.entryKind;
    return {
      id: randomUUID(),
      proposalId: proposal.id,
      kind: proposal.kind,
      path: details.pathOverride ?? proposal.path,
      ...(entryKind !== undefined ? { entryKind } : {}),
      ...(details.previousPath !== undefined ? { previousPath: details.previousPath } : {}),
      source: proposal.source,
      actor: cloneActor(proposal.actor),
      reason: proposal.reason,
      proposedAt: proposal.createdAt,
      acceptedAt: new Date().toISOString(),
      forceOverwritten: details.forceOverwritten,
      baseHash:
        details.baseHashOverride !== undefined ? details.baseHashOverride : proposal.baseHash,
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
