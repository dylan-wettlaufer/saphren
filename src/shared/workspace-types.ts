/**
 * Pure TypeScript domain data types shared between `src/core/` and `src/shared/ipc.ts`.
 * Zero Node, Electron, or React dependencies.
 */

type DiffLineType = "context" | "added" | "removed";

/** A single line in a unified-style line diff produced by `computeLineDiff`. */
export interface DiffLine {
  readonly type: DiffLineType;
  /** Line text without its trailing line ending. */
  readonly value: string;
}

/** Read-only snapshot of the single currently open Markdown file buffer. */
export interface OpenFileBuffer {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** Live in-memory Markdown content. */
  readonly content: string;
  /** Lowercase SHA-256 hex digest of `content`. */
  readonly contentHash: string;
  /** Lowercase SHA-256 hex digest of the last loaded or saved disk snapshot. */
  readonly diskHash: string;
  /** Whether the buffer differs from its disk snapshot or has an unresolved external conflict. */
  readonly isDirty: boolean;
  /** Whether the file changed or was deleted on disk while the buffer had unsaved edits. */
  readonly hasExternalConflict: boolean;
}

/** Options controlling `openFile`. */
export interface OpenFileOptions {
  /** When `true`, discards unsaved edits in the currently open file before switching. */
  discardDirty?: boolean;
}

/** Options controlling `closeActiveFile`. */
export interface CloseActiveFileOptions {
  /** When `true`, discards unsaved edits in the currently open file when closing. */
  discardDirty?: boolean;
}

/** Options controlling `saveActiveFile`. */
export interface SaveActiveFileOptions {
  /** When `true`, overwrites disk even if the file changed or was deleted externally (Keep Local). */
  force?: boolean;
}

/** Discriminated outcome returned by `saveActiveFile`. */
export type SaveActiveFileResult =
  | { readonly status: "saved"; readonly buffer: OpenFileBuffer }
  | {
      readonly status: "conflict";
      readonly buffer: OpenFileBuffer;
      /** Current SHA-256 hex digest on disk, or `null` if the file was deleted externally. */
      readonly diskHash: string | null;
    };

/** Origin protocol that staged a proposal (`"mcp"` today, `"acp"` for future in-app chat). */
export type ProposalSource = "mcp" | "acp";

/** Identity of the agent/client session that staged a proposal. */
export interface ProposalActor {
  readonly name: string;
  readonly version?: string;
}

/** Provenance metadata attaching a proposal to its protocol source and client session. */
export interface ProposalOrigin {
  readonly source: ProposalSource;
  readonly actor: ProposalActor;
}

/** Discriminates edit, creation, move/rename, and delete proposals. */
export type ProposalKind = "edit" | "create_file" | "create_folder" | "move" | "delete";

/** Proposal kinds supported in persisted history. */
export type ProposalHistoryKind = ProposalKind;

/** Reason why accepting a pending proposal resulted in a conflict. */
export type ProposalConflictReason =
  | "hash_mismatch"
  | "already_exists"
  | "type_mismatch"
  | "source_missing"
  | "external_conflict";

/** Exact nested item counts inside a folder targeted for deletion. */
export interface FolderContentSummary {
  /** Number of nested visible files inside the folder. */
  readonly fileCount: number;
  /** Number of nested visible subfolders inside the folder. */
  readonly folderCount: number;
}

/** A staged proposal awaiting explicit user approval. */
export interface PendingChange {
  /** Unique UUID identifying this proposal. */
  readonly id: string;
  /** Kind of change staged by this proposal. */
  readonly kind: ProposalKind;
  /** Forward-slash source/target path relative to the workspace root. */
  readonly path: string;
  /** Protocol source that created this proposal. */
  readonly source: ProposalSource;
  /** Agent/client session identity that created this proposal. */
  readonly actor: ProposalActor;
  /**
   * SHA-256 hex digest of the file content at proposal time (live buffer if open, else disk)
   * for `edit` proposals, or `null` for other proposal kinds.
   */
  readonly baseHash: string | null;
  /** Full proposed Markdown content to write if accepted (empty string for non-content proposals). */
  readonly proposedContent: string;
  /** Human-readable explanation of why the change was proposed. */
  readonly reason: string;
  /** Line-by-line diff from the base content to `proposedContent` (empty for folder/move/delete proposals). */
  readonly diffLines: readonly DiffLine[];
  /** ISO-8601 timestamp when the proposal was created. */
  readonly createdAt: string;
  /** Whether the target entry is a file or folder (set for `move` and `delete`). */
  readonly entryKind?: DeleteEntryKind;
  /** Forward-slash destination path relative to the workspace root (set for `move`). */
  readonly targetPath?: string;
  /** Missing parent folder paths that will be created via `mkdir -p` on accept (set for `move`). */
  readonly missingParents?: readonly string[];
  /** Nested file and subfolder counts at proposal time (set for folder `delete`). */
  readonly deleteSummary?: FolderContentSummary;
  /** Preview text of the file to be trashed (set for file `delete`). */
  readonly deletePreviewContent?: string;
}

/** Lightweight accepted proposal history item returned by list and push-update IPC channels. */
export interface ProposalHistorySummary {
  /** Unique UUID identifying this history entry. */
  readonly id: string;
  /** Original UUID of the accepted pending proposal. */
  readonly proposalId: string;
  /** Kind of accepted change. */
  readonly kind: ProposalHistoryKind;
  /** Forward-slash path relative to the workspace root recorded at accept time. */
  readonly path: string;
  /** Target entry kind (`file` or `folder`) when `kind` is `"move"` or `"delete"`. */
  readonly entryKind?: DeleteEntryKind;
  /** Previous forward-slash path for `"move"` proposals. */
  readonly previousPath?: string;
  /** Protocol source that created the proposal. */
  readonly source: ProposalSource;
  /** Agent/client session identity that created the proposal. */
  readonly actor: ProposalActor;
  /** Human-readable explanation provided when proposing the change. */
  readonly reason: string;
  /** ISO-8601 timestamp when the proposal was created. */
  readonly proposedAt: string;
  /** ISO-8601 timestamp when the proposal was accepted. */
  readonly acceptedAt: string;
  /** ISO-8601 timestamp when this accepted change was reverted, if reverted. */
  readonly revertedAt?: string;
  /** Whether this history entry can currently be reverted from the UI. */
  readonly canRevert: boolean;
  /** Whether the proposal was accepted by force-overwriting a conflict. */
  readonly forceOverwritten: boolean;
  /** Shared UUID tagging entries accepted together via `Accept all`. */
  readonly batchId?: string;
  /** SHA-256 hex digest at proposal time, or `null` for creations. */
  readonly baseHash: string | null;
  /** SHA-256 hex digest of the file content written to disk, or `null` for folders/deletes. */
  readonly resultHash: string | null;
  /** Number of added lines in the accepted change. */
  readonly addedLines: number;
  /** Number of removed lines in the accepted change. */
  readonly removedLines: number;
}

/** Full accepted proposal history entry returned by `history.get(id)`, including computed diff lines. */
export interface ProposalHistoryEntry extends ProposalHistorySummary {
  /** Actual file content before accepting (`null` for newly created files/folders). */
  readonly beforeContent: string | null;
  /** File content written on accept (`null` for folder creations or deletes). */
  readonly afterContent: string | null;
  /** Line-by-line diff computed in core from `beforeContent` to `afterContent`. */
  readonly diffLines: readonly DiffLine[];
}

/** Options controlling `history.list`. */
export interface ListProposalHistoryOptions {
  /** Optional exact forward-slash relative path to filter history entries by. */
  readonly path?: string;
}

/** Reason why reverting an accepted proposal history entry resulted in a conflict. */
export type RevertHistoryConflictReason =
  | "already_reverted"
  | "unsupported"
  | "hash_mismatch"
  | "already_exists"
  | "source_missing"
  | "type_mismatch"
  | "folder_not_empty"
  | "external_conflict";

/** Options controlling `history.revert`. */
export interface RevertProposalHistoryOptions {
  /** When `true`, overwrites modified files or trashes non-empty created folders when permitted. */
  readonly force?: boolean;
}

/** Outcome when an accepted proposal history entry is cleanly (or force-) reverted. */
interface RevertedProposalHistoryResult {
  readonly status: "reverted";
  readonly id: string;
  readonly kind: ProposalHistoryKind;
  readonly path: string;
  /** Original path restored when reverting a `"move"` entry. */
  readonly restoredPath?: string;
  /** Target entry kind (`file` or `folder`) when applicable. */
  readonly entryKind?: DeleteEntryKind;
  /** Updated open file snapshot if the revert updated or remapped the active file, otherwise `null`. */
  readonly openFile: OpenFileBuffer | null;
  /** `true` when reverting a creation closed the currently open active file. */
  readonly closedActiveFile?: boolean;
  /** ISO-8601 timestamp when the revert was recorded. */
  readonly revertedAt: string;
}

/** Outcome when reverting a history entry is blocked because workspace state diverged. */
export interface ConflictedRevertHistoryResult {
  readonly status: "conflict";
  readonly entry: ProposalHistorySummary;
  /** Current SHA-256 hex digest of the file (live buffer if open, else disk), or `null` if absent/non-file. */
  readonly currentHash: string | null;
  /** Structured cause of the revert conflict. */
  readonly conflictReason: RevertHistoryConflictReason;
  /** Whether the user can force-revert (`force: true`) to resolve this conflict. */
  readonly canForceRevert: boolean;
  /** Nested visible item counts when `conflictReason === "folder_not_empty"`. */
  readonly folderSummary?: FolderContentSummary;
}

/** Discriminated outcome returned by `history.revert`. */
export type RevertProposalHistoryResult =
  | RevertedProposalHistoryResult
  | ConflictedRevertHistoryResult;

/** Options controlling `acceptProposal`. */
export interface AcceptProposalOptions {
  /** When `true`, overwrites the file even if its content hash changed or a file appeared since proposal time. */
  force?: boolean;
}

/** Outcome when a proposal is cleanly applied (or force-applied) to disk. */
export interface AcceptedProposalResult {
  readonly status: "accepted";
  readonly id: string;
  readonly kind: ProposalKind;
  readonly path: string;
  /** Destination path relative to workspace root when `kind === "move"`. */
  readonly targetPath?: string;
  /** Target entry kind (`file` or `folder`) when `kind === "move"` or `kind === "delete"`. */
  readonly entryKind?: DeleteEntryKind;
  /** Updated open file snapshot if the accepted proposal updated or remapped the active file, otherwise `null`. */
  readonly openFile: OpenFileBuffer | null;
  /** `true` when accepting a `delete` proposal closed the currently open active file. */
  readonly closedActiveFile?: boolean;
}

/** Outcome when accepting a proposal is blocked because the workspace state diverged since proposal time. */
export interface ConflictedProposalResult {
  readonly status: "conflict";
  readonly proposal: PendingChange;
  /** Current SHA-256 hex digest of the file (live buffer if open, else disk), or `null` if absent/non-file. */
  readonly currentHash: string | null;
  /** Structured cause of the accept-time conflict. */
  readonly conflictReason: ProposalConflictReason;
  /** Whether the user can force-apply (`force: true`) to resolve this conflict. */
  readonly canForceOverwrite: boolean;
}

/** Discriminated outcome returned by `acceptProposal`. */
export type AcceptProposalResult = AcceptedProposalResult | ConflictedProposalResult;

/** Outcome returned by `acceptAllProposals`. */
export interface AcceptAllProposalsResult {
  readonly accepted: readonly AcceptedProposalResult[];
  readonly conflicted: readonly ConflictedProposalResult[];
  /** Destructive `delete` proposals intentionally skipped during batch accept for individual review. */
  readonly skippedDeletes?: readonly PendingChange[];
}

/** Distinguishes Saphren-managed workspaces from arbitrary opened local folders. */
export type WorkspaceKind = "managed" | "folder";

/** Persisted workspace entry stored in `workspaces.json`. */
export interface WorkspaceEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: WorkspaceKind;
  readonly createdAt: string;
  readonly lastOpenedAt: string;
  /** Forward-slash path relative to the workspace root of the last open file, or `null`. */
  readonly lastOpenFile?: string | null;
}

/** Workspace entry augmented with live on-disk directory existence status. */
export interface WorkspaceListItem extends WorkspaceEntry {
  readonly exists: boolean;
}

/** Snapshot of all registered workspaces and current selection metadata. */
export interface WorkspaceRegistrySnapshot {
  readonly workspaces: readonly WorkspaceListItem[];
  readonly activeWorkspaceId: string | null;
  readonly defaultWorkspacesDir: string;
}

/** Kind of workspace tree entry targeted for deletion or OS actions. */
export type DeleteEntryKind = "file" | "folder";

/** Supported installable MCP client agent IDs. */
export type McpInstallableAgentId =
  | "claude-code"
  | "cursor"
  | "codex"
  | "vscode"
  | "antigravity";

/** Manual installation snippet metadata for a supported agent. */
export interface McpAgentManualConfig {
  readonly format: "json" | "toml";
  readonly configPathDisplay: string;
  readonly configSnippet: string;
  readonly cliCommand: string | null;
}

/** Detection and config-sync state for one supported MCP client agent. */
export interface McpAgentStatus {
  readonly id: McpInstallableAgentId;
  readonly name: string;
  readonly installed: boolean;
  readonly configured: boolean;
  readonly upToDate: boolean;
  readonly stale: boolean;
  readonly format: "json" | "toml";
  readonly configPathDisplay: string;
  readonly configError: string | null;
  readonly manual: McpAgentManualConfig;
}

/** Full agent detection snapshot returned to the main controller and UI. */
export interface McpAgentsSnapshot {
  readonly url: string | null;
  readonly token: string | null;
  readonly genericJsonConfig: string | null;
  readonly agents: readonly McpAgentStatus[];
}

/** Options controlling a workspace-wide text search. */
export interface WorkspaceSearchOptions {
  /** When `true`, matches query text with exact casing (defaults to `false`). */
  caseSensitive?: boolean;
  /** Maximum number of matching lines to return before truncating (defaults to 500). */
  maxMatches?: number;
}

/** 0-based inclusive-start / exclusive-end UTF-16 column range within a line snippet. */
export interface WorkspaceSearchMatchRange {
  readonly start: number;
  readonly end: number;
}

/** A single matching line returned by `searchWorkspace`. */
export interface WorkspaceSearchMatch {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** 1-based line number of the matching line. */
  readonly line: number;
  /** Contents of the matching line without trailing line endings. */
  readonly snippet: string;
  /** Non-overlapping 0-based UTF-16 column ranges of all matches on this line. */
  readonly ranges: readonly WorkspaceSearchMatchRange[];
}

/** Structured result returned by `searchWorkspace`. */
export interface WorkspaceSearchResult {
  readonly matches: readonly WorkspaceSearchMatch[];
  /** `true` when additional matching lines existed beyond `maxMatches`. */
  readonly truncated: boolean;
  /** Count of distinct files represented in `matches`. */
  readonly totalFilesMatched: number;
}
