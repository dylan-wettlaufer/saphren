/**
 * Headless domain module for Saphren.
 *
 * Contains workspace sandboxing, file I/O, watching, diffing, and agent edit history.
 * Zero Electron or React dependencies.
 */

export { writeFileAtomically } from "./atomic-file";
export { getErrnoCode } from "./errno";
export { WorkspaceError } from "./error";
export { hashContent } from "./hash";
export {
  ProposalHistoryStore,
  toProposalHistorySummary,
  type ProposalHistoryRecord,
} from "./proposal-history-store";
export { TrashStore, type StagedTrashEntry } from "./trash-store";
export {
  computeMovedFolderRelativePath,
  computeMovedRelativePath,
  computeRenamedFolderRelativePath,
  computeRenamedRelativePath,
} from "./sandbox";
export {
  WorkspaceWatcher,
  type WorkspaceTreeUpdatedEvent,
  type WorkspaceWatcherEventMap,
  type WorkspaceWatcherOptions,
} from "./watcher";
export { EMPTY_EXCALIDRAW_TEMPLATE, Workspace } from "./workspace";
export {
  isSameWorkspacePath,
  WELCOME_FILE_NAME,
  WorkspaceRegistry,
  type WorkspaceKind,
} from "./workspace-registry";
export {
  WorkspaceState,
  type AppliedAgentCreateFileResult,
  type AppliedAgentCreateFolderResult,
  type AppliedAgentDeleteResult,
  type AppliedAgentEditResult,
  type AppliedAgentMoveResult,
  type DeleteImpact,
  type OpenFileBuffer,
} from "./workspace-state";

/** Version of the Saphren core domain module. */
export const CORE_VERSION = "0.1.0";
