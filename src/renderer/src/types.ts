import type { DeleteImpactView, ProposalConflictReason } from "@shared/ipc";

/** Node in the nested workspace file tree built from flat relative Markdown paths and pending creations. */
export type FileTreeNode =
  | {
      readonly kind: "folder";
      readonly name: string;
      readonly path: string;
      /** True when this folder does not exist on disk yet (proposed folder or synthesized virtual parent). */
      readonly isVirtual: boolean;
      /** Pending proposal ID if this folder itself is targeted by a `create_folder` proposal. */
      readonly pendingProposalId?: string;
      readonly children: readonly FileTreeNode[];
    }
  | {
      readonly kind: "file";
      readonly name: string;
      readonly path: string;
      /** True when this file does not exist on disk yet (pending `create_file` proposal). */
      readonly isVirtual: boolean;
      /** Pending proposal ID if this file is targeted by a `create_file` proposal. */
      readonly pendingProposalId?: string;
    };

/** Conflict state recorded after `proposals.accept` or `acceptAll` returns `status: "conflict"`. */
export interface StaleProposalConflict {
  readonly proposalId: string;
  readonly path: string;
  readonly currentHash: string | null;
  readonly conflictReason: ProposalConflictReason;
  readonly canForceOverwrite: boolean;
}

/** External disk conflict details for the currently open file buffer. */
export interface ExternalConflictState {
  readonly path: string;
  readonly deletedOnDisk: boolean;
}

/** Reason an auto-save flush blocked a file or workspace transition. */
export type UnsavedBlockReason = "conflict" | "save-error";

/** Save error recorded when persisting the currently open file fails. */
export interface SaveErrorState {
  readonly path: string;
  readonly message: string;
}

/** Active panel displayed in the workspace sidebar. */
export type SidebarMode = "files" | "search" | "history";

/** Filter scope for the proposal history sidebar panel. */
export type HistoryFilterScope = "all" | "current-file";

/** Target location to reveal and select inside `MarkdownEditor` after clicking a search match. */
export interface SearchRevealTarget {
  /** Monotonic request ID so clicking the same match again still scrolls and focuses. */
  readonly id: number;
  /** Forward-slash workspace-relative file path the reveal applies to. */
  readonly path: string;
  /** 1-based line number to scroll into view. */
  readonly line: number;
  /** Optional 0-based inclusive start column within `line`. */
  readonly startCol?: number;
  /** Optional 0-based exclusive end column within `line`. */
  readonly endCol?: number;
}

/** Pending file, file-creation, or workspace transition paused due to a conflict, save error, or pending proposals. */
export type UnsavedSwitchGuard =
  | {
      readonly kind: "file";
      readonly targetPath: string;
      readonly reason: UnsavedBlockReason;
      readonly revealTarget?: SearchRevealTarget;
      readonly forceEditView?: boolean;
    }
  | {
      readonly kind: "create-file";
      readonly parentDir?: string;
      readonly reason: UnsavedBlockReason;
    }
  | {
      readonly kind: "workspace-switch";
      readonly workspaceId: string;
      readonly targetLabel: string;
      readonly unsavedReason: UnsavedBlockReason | null;
      readonly pendingProposalCount: number;
    }
  | {
      readonly kind: "workspace-open-folder";
      readonly folderPath: string;
      readonly targetLabel: string;
      readonly unsavedReason: UnsavedBlockReason | null;
      readonly pendingProposalCount: number;
    }
  | {
      readonly kind: "workspace-create";
      readonly name: string;
      readonly parentDir?: string;
      readonly targetLabel: string;
      readonly unsavedReason: UnsavedBlockReason | null;
      readonly pendingProposalCount: number;
    }
  | {
      readonly kind: "workspace-remove";
      readonly workspaceId: string;
      readonly targetLabel: string;
      readonly unsavedReason: UnsavedBlockReason | null;
      readonly pendingProposalCount: number;
    };

/** Pending file or folder trash confirmation paused for user review. */
export interface DeleteConfirmGuard {
  readonly impact: DeleteImpactView;
  readonly isClean: boolean;
}

/** Summary notice shown when `Accept all` leaves one or more proposals conflicted or skipped deletes. */
export interface AcceptAllNotice {
  readonly acceptedCount: number;
  readonly conflictedPaths: readonly string[];
  readonly skippedDeletePaths: readonly string[];
}

/** Active presentation mode when the open file has a pending proposal. */
export type ProposalViewMode = "diff" | "edit";

/** Active Markdown editing presentation mode. */
export type EditorMode = "live-preview" | "source";

/** Cursor line/column (1-based) reported by the Markdown editor. */
export interface CursorPosition {
  readonly line: number;
  readonly column: number;
}
