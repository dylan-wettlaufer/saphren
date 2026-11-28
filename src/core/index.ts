/**
 * Headless domain module for Saphren.
 *
 * Contains workspace sandboxing, file I/O, watching, diffing, and proposal state.
 * Zero Electron or React dependencies.
 */

export { computeLineDiff, type DiffLine, type DiffLineType } from "./diff";
export { WorkspaceError, type WorkspaceErrorCode } from "./error";
export { hasContentChanged, hashContent } from "./hash";
export {
  DEFAULT_TREE_DEBOUNCE_MS,
  WorkspaceWatcher,
  type WorkspaceTreeUpdatedEvent,
  type WorkspaceWatcherEventMap,
  type WorkspaceWatcherOptions,
} from "./watcher";
export { Workspace, type SearchMatch } from "./workspace";
export {
  WorkspaceState,
  type AcceptAllProposalsResult,
  type AcceptedProposalResult,
  type AcceptProposalOptions,
  type AcceptProposalResult,
  type CloseActiveFileOptions,
  type ConflictedProposalResult,
  type DiskSyncResult,
  type OpenFileBuffer,
  type OpenFileOptions,
  type PendingChange,
  type ReadFileResult,
  type SaveActiveFileOptions,
  type SaveActiveFileResult,
} from "./workspace-state";

/** Version of the Saphren core domain module. */
export const CORE_VERSION = "0.1.0";
