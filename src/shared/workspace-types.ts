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

/** Discriminates edit proposals from file and folder creation proposals. */
export type ProposalKind = "edit" | "create_file" | "create_folder";

/** Reason why accepting a pending proposal resulted in a conflict. */
export type ProposalConflictReason =
  | "hash_mismatch"
  | "already_exists"
  | "type_mismatch";

/** A staged proposal awaiting explicit user approval. */
export interface PendingChange {
  /** Unique UUID identifying this proposal. */
  readonly id: string;
  /** Kind of change staged by this proposal. */
  readonly kind: ProposalKind;
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /**
   * SHA-256 hex digest of the file content at proposal time (live buffer if open, else disk)
   * for `edit` proposals, or `null` for `create_file` and `create_folder` proposals.
   */
  readonly baseHash: string | null;
  /** Full proposed Markdown content to write if accepted (empty string for `create_folder`). */
  readonly proposedContent: string;
  /** Human-readable explanation of why the change was proposed. */
  readonly reason: string;
  /** Line-by-line diff from the base content to `proposedContent` (empty for `create_folder`). */
  readonly diffLines: readonly DiffLine[];
  /** ISO-8601 timestamp when the proposal was created. */
  readonly createdAt: string;
}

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
  /** Updated open file snapshot if the accepted file is currently open, otherwise `null`. */
  readonly openFile: OpenFileBuffer | null;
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
}
