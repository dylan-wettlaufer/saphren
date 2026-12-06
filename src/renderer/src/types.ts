import type { DeleteImpactView } from "@shared/ipc";

/** Node in the nested workspace file tree built from flat relative Markdown paths. */
export type FileTreeNode =
  | {
      readonly kind: "folder";
      readonly name: string;
      readonly path: string;
      readonly children: readonly FileTreeNode[];
    }
  | {
      readonly kind: "file";
      readonly name: string;
      readonly path: string;
    };

/** Conflict state recorded after `proposals.accept` or `acceptAll` returns `status: "conflict"`. */
export interface StaleProposalConflict {
  readonly proposalId: string;
  readonly path: string;
  readonly currentHash: string | null;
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

/** Pending file, file-creation, or workspace transition paused due to a conflict, save error, or pending proposals. */
export type UnsavedSwitchGuard =
  | {
      readonly kind: "file";
      readonly targetPath: string;
      readonly reason: UnsavedBlockReason;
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

/** Summary notice shown when `Accept all` leaves one or more proposals conflicted. */
export interface AcceptAllNotice {
  readonly acceptedCount: number;
  readonly conflictedPaths: readonly string[];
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
