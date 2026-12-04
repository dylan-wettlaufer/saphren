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
  computeMovedFolderRelativePath,
  computeMovedRelativePath,
  computeRenamedFolderRelativePath,
  computeRenamedRelativePath,
  validateFolderName,
  validateRenameFileName,
} from "./sandbox";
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
  type CreateWorkspaceFileResult,
  type CreateWorkspaceFolderResult,
  type DeleteEntryKind,
  type MoveWorkspaceFileResult,
  type MoveWorkspaceFolderResult,
  type RenameWorkspaceFileResult,
  type RenameWorkspaceFolderResult,
  type ResolvedDeleteTarget,
  type SearchMatch,
  type WorkspaceTree,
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
  type AppliedDeleteResult,
  type CloseActiveFileOptions,
  type ConflictedProposalResult,
  type CreateUntitledFileResult,
  type DeleteImpact,
  type DiskSyncResult,
  type MoveFileResult,
  type MoveFolderResult,
  type OpenFileBuffer,
  type OpenFileOptions,
  type PendingChange,
  type ReadFileResult,
  type RenameActiveFileResult,
  type RenameFileStateResult,
  type RenameFolderResult,
  type SaveActiveFileOptions,
  type SaveActiveFileResult,
} from "./workspace-state";

/** Version of the Saphren core domain module. */
export const CORE_VERSION = "0.1.0";
