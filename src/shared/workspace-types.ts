/**
 * Pure TypeScript domain data types shared between `src/core/` and `src/shared/ipc.ts`.
 * Zero Node, Electron, or React dependencies.
 */

/** Supported document kind for files discovered in a Saphren workspace. */
export type WorkspaceFileKind = "markdown" | "board";

/** A discovered workspace file with its workspace-relative path and document kind. */
export interface WorkspaceFileNode {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** Document kind derived from the file extension (`.md` → `"markdown"`, `.excalidraw` → `"board"`). */
  readonly kind: WorkspaceFileKind;
}

/** Derives the workspace file kind from a path or filename, or `null` if unsupported. */
export function getWorkspaceFileKind(filePath: string): WorkspaceFileKind | null {
  const normalized = filePath.replace(/\\/g, "/");
  const slashIndex = normalized.lastIndexOf("/");
  const baseName = slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
  const lower = baseName.toLowerCase();
  if (lower.length > 3 && lower.endsWith(".md")) {
    return "markdown";
  }
  if (lower.length > 11 && lower.endsWith(".excalidraw")) {
    return "board";
  }
  return null;
}

/** Strips a trailing `.md` or `.excalidraw` extension for display while preserving the real filename on disk. */
export function stripWorkspaceFileExtension(name: string): string {
  const kind = getWorkspaceFileKind(name);
  if (kind === "markdown") {
    return name.slice(0, -3);
  }
  if (kind === "board") {
    return name.slice(0, -11);
  }
  return name;
}

type DiffLineType = "context" | "added" | "removed";

/** A single line in a unified-style line diff produced by `computeLineDiff`. */
export interface DiffLine {
  readonly type: DiffLineType;
  /** Line text without its trailing line ending. */
  readonly value: string;
}

/** Read-only snapshot of the single currently open file buffer. */
export interface OpenFileBuffer {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** Document kind derived from the file extension (`.md` → `"markdown"`, `.excalidraw` → `"board"`). */
  readonly kind: WorkspaceFileKind;
  /** Live in-memory file content. */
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

/** Origin protocol that applied an agent change (`"cli"` default, `"mcp"` optional, `"acp"` future in-app chat). */
export type ProposalSource = "mcp" | "cli" | "acp";

/** Identity of the agent/client session that applied a change. */
export interface ProposalActor {
  readonly name: string;
  readonly version?: string;
}

/** Provenance metadata attaching an agent change to its protocol source and client session. */
export interface ProposalOrigin {
  readonly source: ProposalSource;
  readonly actor: ProposalActor;
}

/** Discriminates edit, creation, move/rename, and delete agent operations. */
export type ProposalHistoryKind = "edit" | "create_file" | "create_folder" | "move" | "delete";

/** Payload broadcast on `agent:edit-applied` whenever an agent mutation succeeds. */
export interface AgentEditAppliedEvent {
  /** Unique UUID of the recorded edit history entry (used for instant undo). */
  readonly entryId: string;
  /** Forward-slash path relative to the workspace root (destination path for moves). */
  readonly path: string;
  /** Previous forward-slash path relative to the workspace root when `operation === "move"`. */
  readonly previousPath?: string;
  /** Kind of mutation applied by the agent. */
  readonly operation: ProposalHistoryKind;
  /** Target entry kind (`file` or `folder`). */
  readonly entryKind?: DeleteEntryKind;
  /** Identity of the agent/client session that applied the change. */
  readonly actor: ProposalActor;
  /** Whether this change can be automatically reverted via `history.revert(entryId)`. */
  readonly canRevert: boolean;
  /** Updated active buffer snapshot when the edit or move affected the currently open file. */
  readonly openFile?: OpenFileBuffer | null;
  /** `true` when deleting an entry closed the currently open active file. */
  readonly closedActiveFile?: boolean;
}

/** Exact nested item counts inside a folder targeted for deletion. */
export interface FolderContentSummary {
  /** Number of nested visible files inside the folder. */
  readonly fileCount: number;
  /** Number of nested visible subfolders inside the folder. */
  readonly folderCount: number;
}

/** Lightweight applied agent edit history item returned by list and push-update IPC channels. */
export interface ProposalHistorySummary {
  /** Unique UUID identifying this history entry. */
  readonly id: string;
  /** Correlation UUID matching `id` (preserved for on-disk history schema compatibility). */
  readonly proposalId: string;
  /** Kind of applied change. */
  readonly kind: ProposalHistoryKind;
  /** Forward-slash path relative to the workspace root recorded when applied. */
  readonly path: string;
  /** Target entry kind (`file` or `folder`) when `kind` is `"move"` or `"delete"`. */
  readonly entryKind?: DeleteEntryKind;
  /** Previous forward-slash path for `"move"` entries. */
  readonly previousPath?: string;
  /** Protocol source that initiated the edit. */
  readonly source: ProposalSource;
  /** Agent/client session identity that initiated the edit. */
  readonly actor: ProposalActor;
  /** Human-readable explanation provided with the change. */
  readonly reason: string;
  /** ISO-8601 timestamp when the edit was recorded. */
  readonly proposedAt: string;
  /** ISO-8601 timestamp when the edit was applied to disk. */
  readonly acceptedAt: string;
  /** ISO-8601 timestamp when this change was reverted, if reverted. */
  readonly revertedAt?: string;
  /** Whether this history entry can currently be reverted from the UI. */
  readonly canRevert: boolean;
  /** Legacy flag indicating whether an edit force-overwrote a conflict (always `false` for direct writes). */
  readonly forceOverwritten: boolean;
  /** Optional batch UUID shared by grouped history entries. */
  readonly batchId?: string;
  /** SHA-256 hex digest before the change, or `null` for creations. */
  readonly baseHash: string | null;
  /** SHA-256 hex digest of the file content written to disk, or `null` for folders/deletes. */
  readonly resultHash: string | null;
  /** Number of added lines in the applied change. */
  readonly addedLines: number;
  /** Number of removed lines in the applied change. */
  readonly removedLines: number;
}

/** Full applied agent edit history entry returned by `history.get(id)`, including computed diff lines. */
export interface ProposalHistoryEntry extends ProposalHistorySummary {
  /** Actual file content before the change (`null` for newly created files/folders). */
  readonly beforeContent: string | null;
  /** File content written on apply (`null` for folder creations or deletes). */
  readonly afterContent: string | null;
  /** Line-by-line diff computed in core from `beforeContent` to `afterContent`. */
  readonly diffLines: readonly DiffLine[];
}

/** Options controlling `history.list`. */
export interface ListProposalHistoryOptions {
  /** Optional exact forward-slash relative path to filter history entries by. */
  readonly path?: string;
}

/** Reason why reverting a history entry resulted in a conflict. */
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

/** Outcome when a history entry is cleanly (or force-) reverted. */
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

/** Summary of a recently deleted workspace file or folder stored in Saphren's trash. */
export interface TrashEntry {
  /** Unique UUID identifying this trashed item. */
  readonly id: string;
  /** Original forward-slash path relative to the workspace root when deleted. */
  readonly originalPath: string;
  /** Entry kind (`"file"` or `"folder"`). */
  readonly kind: DeleteEntryKind;
  /** Document kind (`"markdown"` or `"board"`) when `kind === "file"`. */
  readonly fileKind?: WorkspaceFileKind;
  /** ISO-8601 timestamp when the entry was moved to trash. */
  readonly deletedAt: string;
  /** Total size in bytes of the archived payload. */
  readonly sizeBytes: number;
  /** Nested visible file/subfolder counts when `kind === "folder"`. */
  readonly folderSummary?: FolderContentSummary;
}

/** Reason why restoring a trashed item to its original path resulted in a conflict. */
export type RestoreTrashConflictReason = "already_exists" | "ancestor_not_directory";

/** Strategy for handling an existing entry at a trashed item's original path on restore. */
type RestoreTrashConflictStrategy = "error" | "rename";

/** Options controlling `trash.restore`. */
export interface RestoreTrashEntryOptions {
  /** How to handle an existing file or folder at `originalPath` (defaults to `"error"`). */
  readonly onConflict?: RestoreTrashConflictStrategy;
}

/** Discriminated outcome returned by `trash.restore`. */
export type RestoreTrashEntryResult =
  | {
      readonly status: "restored";
      readonly id: string;
      readonly originalPath: string;
      readonly restoredPath: string;
      readonly kind: DeleteEntryKind;
      readonly files: readonly string[];
      readonly folders: readonly string[];
      readonly fileNodes: readonly WorkspaceFileNode[];
      readonly items: readonly TrashEntry[];
    }
  | {
      readonly status: "conflict";
      readonly entry: TrashEntry;
      readonly reason: RestoreTrashConflictReason;
      /** Non-colliding fallback path when `reason === "already_exists"`, or `null` if unavailable. */
      readonly suggestedPath: string | null;
    };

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

type BoardUpdateMode = "replace" | "append";

/** Mermaid layout options forwarded to `@excalidraw/mermaid-to-excalidraw`. */
export interface BoardMermaidConfig {
  readonly elbow?: boolean | { readonly flowchart?: boolean; readonly state?: boolean };
  readonly fontSize?: number;
}

/** Structured error codes returned when converting Mermaid or Excalidraw input into a board file. */
export type BoardConversionErrorCode =
  | "InvalidMermaid"
  | "InvalidElements"
  | "InvalidBoard"
  | "ConversionFailed";

/** Input payload for converting Mermaid syntax or Excalidraw elements into `.excalidraw` v2 JSON. */
export interface BoardConversionInput {
  readonly mermaid?: string;
  readonly mermaidConfig?: BoardMermaidConfig;
  readonly elements?: readonly Record<string, unknown>[];
  readonly appState?: Record<string, unknown>;
  readonly files?: Record<string, unknown>;
  readonly existingContent?: string;
  readonly mode?: BoardUpdateMode;
}

/** Main → Renderer IPC request payload for headless Chromium board conversion. */
export interface BoardConversionRequest extends BoardConversionInput {
  readonly requestId: string;
}

/** Renderer → Main IPC response payload for headless Chromium board conversion. */
export type BoardConversionResponse =
  | {
      readonly requestId: string;
      readonly ok: true;
      readonly content: string;
      readonly elementCount: number;
      readonly fileCount: number;
    }
  | {
      readonly requestId: string;
      readonly ok: false;
      readonly code: BoardConversionErrorCode;
      readonly error: string;
    };
