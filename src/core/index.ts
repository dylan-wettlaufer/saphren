/**
 * Headless domain module for Saphren.
 *
 * Contains workspace sandboxing, file I/O, watching, diffing, and proposal state.
 * Zero Electron or React dependencies.
 */

export { computeLineDiff, type DiffLine, type DiffLineType } from "./diff";
export { WorkspaceError, type WorkspaceErrorCode } from "./error";
export { hasContentChanged, hashContent } from "./hash";
export { computeRenamedRelativePath, validateRenameFileName } from "./sandbox";
export {
  DEFAULT_RENAME_SUPPRESS_MS,
  DEFAULT_TREE_DEBOUNCE_MS,
  WorkspaceWatcher,
  type WorkspaceTreeUpdatedEvent,
  type WorkspaceWatcherEventMap,
  type WorkspaceWatcherOptions,
} from "./watcher";
export {
  Workspace,
  type RenameWorkspaceFileResult,
  type SearchMatch,
} from "./workspace";
export {
  DEFAULT_WORKSPACE_NAME,
  isSameWorkspacePath,
  normalizeWorkspacePath,
  validateWorkspaceName,
  WELCOME_FILE_CONTENT,
  WELCOME_FILE_NAME,
  WORKSPACE_REGISTRY_VERSION,
  workspacePathComparisonKey,
  WorkspaceRegistry,
  type RegisterFolderResult,
  type RemoveWorkspaceRegistryResult,
  type WorkspaceBootstrapPlan,
  type WorkspaceEntry,
  type WorkspaceKind,
  type WorkspaceListItem,
  type WorkspaceRegistryFile,
  type WorkspaceRegistryOptions,
  type WorkspaceRegistrySnapshot,
} from "./workspace-registry";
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
  type RenameActiveFileResult,
  type SaveActiveFileOptions,
  type SaveActiveFileResult,
} from "./workspace-state";

/** Version of the Saphren core domain module. */
export const CORE_VERSION = "0.1.0";
