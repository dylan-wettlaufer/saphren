import type { DeleteImpactView } from "@shared/ipc";

/** Node in the nested workspace file tree built from flat relative Markdown paths and folders. */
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

/** Filter scope for the edit history sidebar panel. */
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

/** Pending file, file-creation, or workspace transition paused due to a conflict or save error. */
export type UnsavedSwitchGuard =
  | {
      readonly kind: "file";
      readonly targetPath: string;
      readonly reason: UnsavedBlockReason;
      readonly revealTarget?: SearchRevealTarget;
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
      readonly unsavedReason: UnsavedBlockReason;
    }
  | {
      readonly kind: "workspace-open-folder";
      readonly folderPath: string;
      readonly targetLabel: string;
      readonly unsavedReason: UnsavedBlockReason;
    }
  | {
      readonly kind: "workspace-create";
      readonly name: string;
      readonly parentDir?: string;
      readonly targetLabel: string;
      readonly unsavedReason: UnsavedBlockReason;
    }
  | {
      readonly kind: "workspace-remove";
      readonly workspaceId: string;
      readonly targetLabel: string;
      readonly unsavedReason: UnsavedBlockReason;
    };

/** Pending file or folder trash confirmation paused for user review. */
export interface DeleteConfirmGuard {
  readonly impact: DeleteImpactView;
  readonly isClean: boolean;
}

/** Active Markdown editing presentation mode. */
export type EditorMode = "live-preview" | "source";

/** Cursor line/column (1-based) reported by the Markdown editor. */
export interface CursorPosition {
  readonly line: number;
  readonly column: number;
}
