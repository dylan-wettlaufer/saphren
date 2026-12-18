import * as fs from "node:fs";
import * as path from "node:path";
import type {
  DeleteEntryKind,
  ListProposalHistoryOptions,
  ProposalActor,
  ProposalHistoryEntry,
  ProposalHistoryKind,
  ProposalHistorySummary,
  ProposalSource,
} from "@shared/workspace-types";
import { writeFileAtomically } from "./atomic-file";
import { computeLineDiff } from "./diff";
import { getErrnoCode } from "./errno";
import { hashContent } from "./hash";
import { workspacePathComparisonKey } from "./workspace-registry";

/** Schema version written to `<workspace-hash>.json` history files. */
export const PROPOSAL_HISTORY_SCHEMA_VERSION = 1 as const;

/** Default maximum number of accepted proposal entries retained per workspace. */
export const DEFAULT_MAX_HISTORY_ENTRIES = 200;

const HISTORY_FILE_MODE = 0o600;
const WORKSPACE_HASH_HEX_LENGTH = 32;

const VALID_HISTORY_KINDS: ReadonlySet<string> = new Set<ProposalHistoryKind>([
  "edit",
  "create_file",
  "create_folder",
  "move",
  "delete",
]);

const VALID_SOURCES: ReadonlySet<string> = new Set<ProposalSource>(["mcp", "cli", "acp"]);

/** Persisted accepted proposal record stored on disk (diffLines and canRevert computed on read). */
export interface ProposalHistoryRecord extends Omit<ProposalHistorySummary, "canRevert"> {
  /** Actual file content before accepting (`null` for newly created files/folders). */
  readonly beforeContent: string | null;
  /** File content written on accept (`null` for folder creations or deletes). */
  readonly afterContent: string | null;
}

interface ProposalHistoryFile {
  readonly schemaVersion: typeof PROPOSAL_HISTORY_SCHEMA_VERSION;
  readonly entries: readonly ProposalHistoryRecord[];
}

interface ProposalHistoryStoreOptions {
  /** Directory containing per-workspace `<workspace-hash>.json` history files. */
  readonly historyDir: string;
  /** Maximum entries retained per workspace (defaults to `200`). */
  readonly maxEntries?: number;
  /** Platform override for path case-sensitivity comparison (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
}

/**
 * Derives a deterministic, filesystem-safe filename key from a normalized canonical
 * workspace root path (case-folded on macOS and Windows).
 */
export function workspaceHistoryKey(
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const comparisonKey = workspacePathComparisonKey(workspaceRoot, platform);
  return hashContent(comparisonKey).slice(0, WORKSPACE_HASH_HEX_LENGTH);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseActor(raw: unknown): ProposalActor | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (!isNonEmptyString(obj["name"])) {
    return null;
  }
  if (obj["version"] !== undefined && typeof obj["version"] !== "string") {
    return null;
  }
  const version = typeof obj["version"] === "string" && obj["version"].length > 0
    ? obj["version"]
    : undefined;
  return version !== undefined ? { name: obj["name"], version } : { name: obj["name"] };
}

function parseHistoryRecord(raw: unknown): ProposalHistoryRecord | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const id = obj["id"];
  const proposalId = obj["proposalId"];
  const kind = obj["kind"];
  const entryPath = obj["path"];
  const entryKind = obj["entryKind"];
  const previousPath = obj["previousPath"];
  const source = obj["source"];
  const actor = parseActor(obj["actor"]);
  const reason = obj["reason"];
  const proposedAt = obj["proposedAt"];
  const acceptedAt = obj["acceptedAt"];
  const revertedAt = obj["revertedAt"];
  const forceOverwritten = obj["forceOverwritten"];
  const batchId = obj["batchId"];
  const baseHash = obj["baseHash"];
  const resultHash = obj["resultHash"];
  const addedLines = obj["addedLines"];
  const removedLines = obj["removedLines"];
  const beforeContent = obj["beforeContent"];
  const afterContent = obj["afterContent"];

  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(proposalId) ||
    typeof kind !== "string" ||
    !VALID_HISTORY_KINDS.has(kind) ||
    !isNonEmptyString(entryPath) ||
    (entryKind !== undefined && entryKind !== "file" && entryKind !== "folder") ||
    (previousPath !== undefined && !isNonEmptyString(previousPath)) ||
    typeof source !== "string" ||
    !VALID_SOURCES.has(source) ||
    actor === null ||
    typeof reason !== "string" ||
    !isNonEmptyString(proposedAt) ||
    !isNonEmptyString(acceptedAt) ||
    (revertedAt !== undefined && !isNonEmptyString(revertedAt)) ||
    typeof forceOverwritten !== "boolean" ||
    (batchId !== undefined && !isNonEmptyString(batchId)) ||
    !isNullableString(baseHash) ||
    !isNullableString(resultHash) ||
    !isNonNegativeInt(addedLines) ||
    !isNonNegativeInt(removedLines) ||
    !isNullableString(beforeContent) ||
    !isNullableString(afterContent)
  ) {
    return null;
  }

  return {
    id,
    proposalId,
    kind: kind as ProposalHistoryKind,
    path: entryPath,
    ...(entryKind !== undefined ? { entryKind: entryKind as DeleteEntryKind } : {}),
    ...(previousPath !== undefined ? { previousPath } : {}),
    source: source as ProposalSource,
    actor,
    reason,
    proposedAt,
    acceptedAt,
    ...(revertedAt !== undefined ? { revertedAt } : {}),
    forceOverwritten,
    ...(batchId !== undefined ? { batchId } : {}),
    baseHash,
    resultHash,
    addedLines,
    removedLines,
    beforeContent,
    afterContent,
  };
}

function parseHistoryFile(raw: string): ProposalHistoryRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }

  const obj = parsed as Record<string, unknown>;
  if (obj["schemaVersion"] !== PROPOSAL_HISTORY_SCHEMA_VERSION || !Array.isArray(obj["entries"])) {
    return [];
  }

  const records: ProposalHistoryRecord[] = [];
  for (const item of obj["entries"]) {
    const valid = parseHistoryRecord(item);
    if (valid) {
      records.push(valid);
    }
  }
  return records;
}

function canRevertHistoryRecord(record: ProposalHistoryRecord): boolean {
  if (record.revertedAt !== undefined) {
    return false;
  }
  switch (record.kind) {
    case "edit":
    case "create_file":
    case "create_folder":
      return true;
    case "move":
      return typeof record.previousPath === "string" && record.previousPath.length > 0;
    case "delete":
      return record.beforeContent !== null;
  }
}

/** Projects a persisted history record to its lightweight summary including derived `canRevert`. */
export function toProposalHistorySummary(record: ProposalHistoryRecord): ProposalHistorySummary {
  return {
    id: record.id,
    proposalId: record.proposalId,
    kind: record.kind,
    path: record.path,
    ...(record.entryKind !== undefined ? { entryKind: record.entryKind } : {}),
    ...(record.previousPath !== undefined ? { previousPath: record.previousPath } : {}),
    source: record.source,
    actor: record.actor.version !== undefined
      ? { name: record.actor.name, version: record.actor.version }
      : { name: record.actor.name },
    reason: record.reason,
    proposedAt: record.proposedAt,
    acceptedAt: record.acceptedAt,
    ...(record.revertedAt !== undefined ? { revertedAt: record.revertedAt } : {}),
    canRevert: canRevertHistoryRecord(record),
    forceOverwritten: record.forceOverwritten,
    ...(record.batchId !== undefined ? { batchId: record.batchId } : {}),
    baseHash: record.baseHash,
    resultHash: record.resultHash,
    addedLines: record.addedLines,
    removedLines: record.removedLines,
  };
}

function toEntry(record: ProposalHistoryRecord): ProposalHistoryEntry {
  const shouldComputeDiff =
    record.kind !== "create_folder" &&
    (record.beforeContent !== null || record.afterContent !== null);
  const diffLines = shouldComputeDiff
    ? computeLineDiff(record.beforeContent ?? "", record.afterContent ?? "")
    : [];

  return {
    ...toProposalHistorySummary(record),
    beforeContent: record.beforeContent,
    afterContent: record.afterContent,
    diffLines,
  };
}

/**
 * Headless per-workspace persistence store for accepted proposal history.
 *
 * Writes `<historyDir>/<workspace-hash>.json` atomically so workspace folders
 * stay free of hidden metadata files, caps retention at `maxEntries`, and
 * computes `diffLines` on demand during `get()`.
 */
export class ProposalHistoryStore {
  private readonly historyDir: string;
  private readonly maxEntries: number;
  private readonly platform: NodeJS.Platform;

  constructor(options: ProposalHistoryStoreOptions) {
    this.historyDir = options.historyDir;
    const rawMax = options.maxEntries ?? DEFAULT_MAX_HISTORY_ENTRIES;
    this.maxEntries = Number.isInteger(rawMax) && rawMax > 0 ? rawMax : DEFAULT_MAX_HISTORY_ENTRIES;
    this.platform = options.platform ?? process.platform;
  }

  /** Returns the on-disk history JSON path for `workspaceRoot`. */
  getHistoryFilePath(workspaceRoot: string): string {
    return path.join(this.historyDir, `${workspaceHistoryKey(workspaceRoot, this.platform)}.json`);
  }

  /**
   * Prepends one or more newly accepted records for `workspaceRoot`, trims to `maxEntries`,
   * persists atomically, and returns the updated summary list.
   */
  append(
    workspaceRoot: string,
    records: readonly ProposalHistoryRecord[],
  ): ProposalHistorySummary[] {
    const existing = this.readRecords(workspaceRoot);
    if (records.length === 0) {
      return existing.map(toProposalHistorySummary);
    }

    const seen = new Set<string>();
    const combined: ProposalHistoryRecord[] = [];
    for (const record of [...records, ...existing]) {
      if (seen.has(record.id)) {
        continue;
      }
      seen.add(record.id);
      combined.push(record);
      if (combined.length >= this.maxEntries) {
        break;
      }
    }

    this.writeRecords(workspaceRoot, combined);
    return combined.map(toProposalHistorySummary);
  }

  /** Lists accepted proposal summaries for `workspaceRoot`, newest first. */
  list(workspaceRoot: string, options?: ListProposalHistoryOptions): ProposalHistorySummary[] {
    const records = this.readRecords(workspaceRoot);
    const filterPath = options?.path;
    const filtered =
      filterPath !== undefined && filterPath.length > 0
        ? records.filter((record) => record.path === filterPath)
        : records;
    return filtered.map(toProposalHistorySummary);
  }

  /** Loads a raw persisted history record (without computing `diffLines`), or `null` if absent. */
  getRecord(workspaceRoot: string, id: string): ProposalHistoryRecord | null {
    if (!id) {
      return null;
    }
    const records = this.readRecords(workspaceRoot);
    return records.find((record) => record.id === id) ?? null;
  }

  /** Loads a full history entry (including computed `diffLines`) by ID, or `null` if absent. */
  get(workspaceRoot: string, id: string): ProposalHistoryEntry | null {
    const match = this.getRecord(workspaceRoot, id);
    return match ? toEntry(match) : null;
  }

  /**
   * Marks the history entry matching `id` as reverted at `revertedAt`, persists atomically,
   * and returns the updated summary list (or `null` if no entry matched `id`).
   */
  markReverted(
    workspaceRoot: string,
    id: string,
    revertedAt = new Date().toISOString(),
  ): ProposalHistorySummary[] | null {
    if (!id) {
      return null;
    }
    const records = this.readRecords(workspaceRoot);
    let found = false;
    const updated = records.map((record) => {
      if (record.id !== id) {
        return record;
      }
      found = true;
      return { ...record, revertedAt };
    });
    if (!found) {
      return null;
    }
    this.writeRecords(workspaceRoot, updated);
    return updated.map(toProposalHistorySummary);
  }

  /** Deletes the persisted history file for `workspaceRoot` (idempotent when absent). */
  clear(workspaceRoot: string): void {
    const filePath = this.getHistoryFilePath(workspaceRoot);
    try {
      fs.unlinkSync(filePath);
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") {
        throw err;
      }
    }
  }

  /** Removes persisted history for a deleted/unregistered workspace. */
  deleteForWorkspace(workspaceRoot: string): void {
    this.clear(workspaceRoot);
  }

  private readRecords(workspaceRoot: string): ProposalHistoryRecord[] {
    const filePath = this.getHistoryFilePath(workspaceRoot);
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        return [];
      }
      throw err;
    }
    return parseHistoryFile(raw).slice(0, this.maxEntries);
  }

  private writeRecords(workspaceRoot: string, entries: readonly ProposalHistoryRecord[]): void {
    const filePath = this.getHistoryFilePath(workspaceRoot);
    const payload: ProposalHistoryFile = {
      schemaVersion: PROPOSAL_HISTORY_SCHEMA_VERSION,
      entries,
    };
    writeFileAtomically(filePath, `${JSON.stringify(payload, null, 2)}\n`, {
      mode: HISTORY_FILE_MODE,
    });
  }
}
