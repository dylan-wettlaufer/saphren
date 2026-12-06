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

/** Pending file, file-creation, or workspace transition paused while confirming unsaved edits or proposals. */
export type UnsavedSwitchGuard =
  | {
      readonly kind: "file";
      readonly targetPath: string;
    }
  | {
      readonly kind: "create-file";
      readonly parentDir?: string;
    }
  | {
      readonly kind: "workspace-switch";
      readonly workspaceId: string;
      readonly targetLabel: string;
      readonly hasDirtyFile: boolean;
      readonly pendingProposalCount: number;
    }
  | {
      readonly kind: "workspace-open-folder";
      readonly folderPath: string;
      readonly targetLabel: string;
      readonly hasDirtyFile: boolean;
      readonly pendingProposalCount: number;
    }
  | {
      readonly kind: "workspace-create";
      readonly name: string;
      readonly parentDir?: string;
      readonly targetLabel: string;
      readonly hasDirtyFile: boolean;
      readonly pendingProposalCount: number;
    }
  | {
      readonly kind: "workspace-remove";
      readonly workspaceId: string;
      readonly targetLabel: string;
      readonly hasDirtyFile: boolean;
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
