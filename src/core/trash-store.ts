import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  DeleteEntryKind,
  FolderContentSummary,
  RestoreTrashConflictReason,
  RestoreTrashEntryOptions,
  TrashEntry,
  WorkspaceFileKind,
} from "@shared/workspace-types";
import { writeFileAtomically } from "./atomic-file";
import { getErrnoCode } from "./errno";
import { WorkspaceError } from "./error";
import { workspaceHistoryKey } from "./proposal-history-store";
import * as sandbox from "./sandbox";
import type { Workspace } from "./workspace";

/** Schema version written to per-workspace trash `manifest.json` files. */
export const TRASH_MANIFEST_SCHEMA_VERSION = 1 as const;

/** Default maximum number of trashed items retained per workspace. */
export const DEFAULT_MAX_TRASH_ENTRIES = 200;

/** Default retention window in days before trashed items are automatically purged. */
export const DEFAULT_TRASH_RETENTION_DAYS = 30;

const TRASH_FILE_MODE = 0o600;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const IGNORED_DIR_NAMES = new Set(["node_modules"]);
const MAX_RESTORE_SUFFIX_ATTEMPTS = 1000;

interface TrashManifestFile {
  readonly schemaVersion: typeof TRASH_MANIFEST_SCHEMA_VERSION;
  readonly items: readonly TrashEntry[];
}

/** Configuration options for `TrashStore`. */
export interface TrashStoreOptions {
  /** Root directory containing per-workspace `<workspace-hash>/` trash folders. */
  readonly trashDir: string;
  /** Maximum items retained per workspace (defaults to `200`). */
  readonly maxEntries?: number;
  /** Retention period in days before automatic expiry (defaults to `30`). */
  readonly retentionDays?: number;
  /** Platform override for workspace path case-sensitivity comparison (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Optional clock override for deterministic expiration tests. */
  readonly now?: () => number;
}

/** Input describing a sandboxed workspace file or folder to archive before deletion. */
export interface StageTrashInput {
  /** Forward-slash path relative to the workspace root. */
  readonly originalPath: string;
  /** Whether the deleted entry is a file or folder. */
  readonly kind: DeleteEntryKind;
  /** Canonical OS path of the entry inside the workspace root. */
  readonly canonicalPath: string;
}

/** Handle representing a staged trash payload awaiting OS trash completion. */
export interface StagedTrashEntry {
  readonly workspaceRoot: string;
  readonly entry: TrashEntry;
  readonly payloadPath: string;
}

/** Discriminated outcome returned by `TrashStore.restore`. */
export type TrashRestoreOutcome =
  | {
      readonly status: "restored";
      readonly id: string;
      readonly originalPath: string;
      readonly restoredPath: string;
      readonly kind: DeleteEntryKind;
      readonly items: TrashEntry[];
    }
  | {
      readonly status: "conflict";
      readonly entry: TrashEntry;
      readonly reason: RestoreTrashConflictReason;
      readonly suggestedPath: string | null;
    };

function parseFolderSummary(raw: unknown): FolderContentSummary | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const fileCount = obj["fileCount"];
  const folderCount = obj["folderCount"];
  if (
    typeof fileCount === "number" &&
    Number.isInteger(fileCount) &&
    fileCount >= 0 &&
    typeof folderCount === "number" &&
    Number.isInteger(folderCount) &&
    folderCount >= 0
  ) {
    return { fileCount, folderCount };
  }
  return undefined;
}

function parseTrashEntry(raw: unknown): TrashEntry | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const id = obj["id"];
  const originalPath = obj["originalPath"];
  const kind = obj["kind"];
  const fileKind = obj["fileKind"];
  const deletedAt = obj["deletedAt"];
  const sizeBytes = obj["sizeBytes"];

  if (
    typeof id !== "string" ||
    id.length === 0 ||
    /[\\/]/.test(id) ||
    id === "." ||
    id === ".." ||
    typeof originalPath !== "string" ||
    originalPath.length === 0 ||
    (kind !== "file" && kind !== "folder") ||
    (fileKind !== undefined && fileKind !== "markdown" && fileKind !== "board") ||
    typeof deletedAt !== "string" ||
    deletedAt.length === 0 ||
    typeof sizeBytes !== "number" ||
    !Number.isInteger(sizeBytes) ||
    sizeBytes < 0
  ) {
    return null;
  }

  const folderSummary = parseFolderSummary(obj["folderSummary"]);
  return {
    id,
    originalPath,
    kind,
    ...(fileKind !== undefined ? { fileKind: fileKind as WorkspaceFileKind } : {}),
    deletedAt,
    sizeBytes,
    ...(folderSummary !== undefined ? { folderSummary } : {}),
  };
}

function parseManifestFile(raw: string): TrashEntry[] {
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
  if (obj["schemaVersion"] !== TRASH_MANIFEST_SCHEMA_VERSION || !Array.isArray(obj["items"])) {
    return [];
  }
  const valid: TrashEntry[] = [];
  for (const item of obj["items"]) {
    const entry = parseTrashEntry(item);
    if (entry) {
      valid.push(entry);
    }
  }
  return valid;
}

function removePathBestEffort(targetPath: string): void {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch {
    // Ignore cleanup failure for missing or already-removed trash files.
  }
}

function formatRestoreCandidatePath(
  originalPath: string,
  kind: DeleteEntryKind,
  attempt: number,
): string {
  const slashIndex = originalPath.lastIndexOf("/");
  const parent = slashIndex === -1 ? "" : originalPath.slice(0, slashIndex);
  const leaf = slashIndex === -1 ? originalPath : originalPath.slice(slashIndex + 1);
  const suffix = attempt === 1 ? " (restored)" : ` (restored ${attempt})`;

  let nextLeaf: string;
  if (kind === "file") {
    const ext = path.extname(leaf);
    const stem = ext.length > 0 ? leaf.slice(0, -ext.length) : leaf;
    nextLeaf = `${stem}${suffix}${ext}`;
  } else {
    nextLeaf = `${leaf}${suffix}`;
  }

  return parent ? `${parent}/${nextLeaf}` : nextLeaf;
}

function hasCaseInsensitiveSiblingCollision(workspace: Workspace, relPath: string): boolean {
  const slashIndex = relPath.lastIndexOf("/");
  const parentRel = slashIndex === -1 ? "" : relPath.slice(0, slashIndex);
  const leafLower = (slashIndex === -1 ? relPath : relPath.slice(slashIndex + 1)).toLowerCase();

  let parentDir: string;
  if (!parentRel) {
    parentDir = workspace.root;
  } else {
    try {
      parentDir = sandbox.resolveExisting(workspace.root, parentRel);
    } catch {
      return false;
    }
  }

  try {
    if (!fs.statSync(parentDir).isDirectory()) {
      return false;
    }
    const entries = fs.readdirSync(parentDir);
    return entries.some((name) => name.toLowerCase() === leafLower);
  } catch {
    return false;
  }
}

function findAvailableRestorePath(
  workspace: Workspace,
  originalPath: string,
  kind: DeleteEntryKind,
): string | null {
  for (let attempt = 1; attempt <= MAX_RESTORE_SUFFIX_ATTEMPTS; attempt += 1) {
    const candidate = formatRestoreCandidatePath(originalPath, kind, attempt);
    const inspection = workspace.inspectCreateTarget(candidate);
    if (
      inspection.status === "available" &&
      !hasCaseInsensitiveSiblingCollision(workspace, candidate)
    ) {
      return candidate;
    }
  }
  return null;
}

function copyFolderToPayload(
  workspaceRoot: string,
  sourceDir: string,
  destDir: string,
  visitedDirs: Set<string>,
): { sizeBytes: number; fileCount: number; folderCount: number } {
  fs.mkdirSync(destDir, { recursive: true });
  let sizeBytes = 0;
  let fileCount = 0;
  let folderCount = 0;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  } catch (err) {
    throw WorkspaceError.io(sourceDir, err);
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const entryPath = path.join(sourceDir, entry.name);
    let canonical: string;
    try {
      canonical = fs.realpathSync(entryPath);
    } catch {
      continue;
    }
    if (!sandbox.isInsideRoot(workspaceRoot, canonical)) {
      continue;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(canonical);
    } catch {
      continue;
    }

    const destPath = path.join(destDir, entry.name);
    if (stat.isDirectory()) {
      if (IGNORED_DIR_NAMES.has(entry.name) || visitedDirs.has(canonical)) {
        continue;
      }
      visitedDirs.add(canonical);
      folderCount += 1;
      const nested = copyFolderToPayload(workspaceRoot, canonical, destPath, visitedDirs);
      sizeBytes += nested.sizeBytes;
      fileCount += nested.fileCount;
      folderCount += nested.folderCount;
    } else if (stat.isFile()) {
      fs.copyFileSync(canonical, destPath);
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(destPath, TRASH_FILE_MODE);
        } catch {
          // Best-effort permission tightening.
        }
      }
      sizeBytes += stat.size;
      fileCount += 1;
    }
  }

  return { sizeBytes, fileCount, folderCount };
}

function restoreFolderFromPayload(
  workspaceRoot: string,
  payloadDir: string,
  targetDir: string,
): void {
  const entries = fs.readdirSync(payloadDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "." || entry.name === "..") {
      continue;
    }
    const srcPath = path.join(payloadDir, entry.name);
    const lstat = fs.lstatSync(srcPath);
    if (lstat.isSymbolicLink()) {
      continue;
    }

    const destPath = path.join(targetDir, entry.name);
    if (!sandbox.isInsideRoot(workspaceRoot, destPath)) {
      throw WorkspaceError.pathOutsideRoot(destPath);
    }

    if (lstat.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      const canonicalDest = fs.realpathSync(destPath);
      if (!sandbox.isInsideRoot(workspaceRoot, canonicalDest)) {
        throw WorkspaceError.pathOutsideRoot(destPath);
      }
      restoreFolderFromPayload(workspaceRoot, srcPath, canonicalDest);
    } else if (lstat.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Headless per-workspace trash store keeping recently deleted files and folders
 * inside app userData so workspace directories stay free of hidden metadata files.
 */
export class TrashStore {
  private readonly trashDir: string;
  private readonly maxEntries: number;
  private readonly retentionDays: number;
  private readonly platform: NodeJS.Platform;
  private readonly nowFn: () => number;

  constructor(options: TrashStoreOptions) {
    this.trashDir = options.trashDir;
    const rawMax = options.maxEntries ?? DEFAULT_MAX_TRASH_ENTRIES;
    this.maxEntries = Number.isInteger(rawMax) && rawMax > 0 ? rawMax : DEFAULT_MAX_TRASH_ENTRIES;
    const rawDays = options.retentionDays ?? DEFAULT_TRASH_RETENTION_DAYS;
    this.retentionDays =
      Number.isFinite(rawDays) && rawDays > 0 ? rawDays : DEFAULT_TRASH_RETENTION_DAYS;
    this.platform = options.platform ?? process.platform;
    this.nowFn = options.now ?? (() => Date.now());
  }

  /** Returns the per-workspace trash storage directory for `workspaceRoot`. */
  getWorkspaceTrashDir(workspaceRoot: string): string {
    return path.join(this.trashDir, workspaceHistoryKey(workspaceRoot, this.platform));
  }

  /** Returns the manifest JSON path for `workspaceRoot`. */
  getManifestPath(workspaceRoot: string): string {
    return path.join(this.getWorkspaceTrashDir(workspaceRoot), "manifest.json");
  }

  /** Returns the payload path for a trashed entry ID within `workspaceRoot`. */
  getPayloadPath(workspaceRoot: string, id: string): string {
    return path.join(this.getWorkspaceTrashDir(workspaceRoot), "payloads", id);
  }

  /**
   * Copies a validated workspace file or folder into a staged payload prior to deletion.
   * Call `commitStaged` after OS trash succeeds, or `discardStaged` if deletion fails.
   */
  stageEntry(workspaceRoot: string, input: StageTrashInput): StagedTrashEntry {
    const canonicalRoot = fs.realpathSync(workspaceRoot);
    const normalizedPath =
      input.kind === "file"
        ? sandbox.validateNewFilePath(input.originalPath)
        : sandbox.validateNewFolderPath(input.originalPath);
    const canonicalSource = fs.realpathSync(input.canonicalPath);
    if (!sandbox.isInsideRoot(canonicalRoot, canonicalSource)) {
      throw WorkspaceError.pathOutsideRoot(input.originalPath);
    }

    const id = randomUUID();
    const deletedAt = new Date(this.nowFn()).toISOString();
    const payloadPath = this.getPayloadPath(canonicalRoot, id);
    const payloadsDir = path.dirname(payloadPath);
    fs.mkdirSync(payloadsDir, { recursive: true });

    try {
      if (input.kind === "file") {
        const stat = fs.statSync(canonicalSource);
        if (!stat.isFile()) {
          throw WorkspaceError.notAFile(input.originalPath);
        }
        const fileKind = sandbox.ensureMatchingSupportedFilePaths(
          normalizedPath,
          canonicalSource,
          input.originalPath,
        );
        fs.copyFileSync(canonicalSource, payloadPath);
        if (process.platform !== "win32") {
          try {
            fs.chmodSync(payloadPath, TRASH_FILE_MODE);
          } catch {
            // Best-effort permission tightening.
          }
        }
        return {
          workspaceRoot: canonicalRoot,
          payloadPath,
          entry: {
            id,
            originalPath: normalizedPath,
            kind: "file",
            fileKind,
            deletedAt,
            sizeBytes: stat.size,
          },
        };
      }

      const stat = fs.statSync(canonicalSource);
      if (!stat.isDirectory()) {
        throw WorkspaceError.notADirectory(input.originalPath);
      }
      const visitedDirs = new Set<string>([canonicalSource]);
      const copied = copyFolderToPayload(canonicalRoot, canonicalSource, payloadPath, visitedDirs);
      return {
        workspaceRoot: canonicalRoot,
        payloadPath,
        entry: {
          id,
          originalPath: normalizedPath,
          kind: "folder",
          deletedAt,
          sizeBytes: copied.sizeBytes,
          folderSummary: {
            fileCount: copied.fileCount,
            folderCount: copied.folderCount,
          },
        },
      };
    } catch (err) {
      removePathBestEffort(payloadPath);
      throw err;
    }
  }

  /** Removes a staged payload when the subsequent workspace deletion fails or is aborted. */
  discardStaged(staged: StagedTrashEntry): void {
    removePathBestEffort(staged.payloadPath);
  }

  /**
   * Commits a staged trash entry into the workspace manifest, prunes expired/overflow entries,
   * persists atomically, and returns the updated newest-first trash list.
   */
  commitStaged(staged: StagedTrashEntry): TrashEntry[] {
    const existing = this.readEntriesRaw(staged.workspaceRoot);
    const combined = [staged.entry, ...existing.filter((item) => item.id !== staged.entry.id)];
    const { kept, evicted } = this.pruneEntries(staged.workspaceRoot, combined);
    this.writeEntries(staged.workspaceRoot, kept);
    for (const removed of evicted) {
      removePathBestEffort(this.getPayloadPath(staged.workspaceRoot, removed.id));
    }
    return kept;
  }

  /** Lists active trashed items for `workspaceRoot`, newest first, pruning expired or missing payloads. */
  list(workspaceRoot: string): TrashEntry[] {
    const raw = this.readEntriesRaw(workspaceRoot);
    if (raw.length === 0) {
      return [];
    }
    const { kept, evicted } = this.pruneEntries(workspaceRoot, raw);
    if (evicted.length > 0) {
      this.writeEntries(workspaceRoot, kept);
      for (const removed of evicted) {
        removePathBestEffort(this.getPayloadPath(workspaceRoot, removed.id));
      }
    }
    return kept;
  }

  /**
   * Restores trashed item `id` back into `workspace` (recreating missing parent folders).
   *
   * When an entry already exists at `originalPath`, returns `{ status: "conflict", suggestedPath }`
   * unless `options.onConflict === "rename"`, in which case it restores to the next available
   * `name (restored)` path.
   */
  restore(
    workspace: Workspace,
    id: string,
    options?: RestoreTrashEntryOptions,
  ): TrashRestoreOutcome {
    if (!id) {
      throw WorkspaceError.notFound(id);
    }

    const entries = this.list(workspace.root);
    const entry = entries.find((item) => item.id === id);
    if (!entry) {
      throw WorkspaceError.notFound(id);
    }

    const payloadPath = this.getPayloadPath(workspace.root, entry.id);
    if (!fs.existsSync(payloadPath)) {
      const remaining = entries.filter((item) => item.id !== entry.id);
      this.writeEntries(workspace.root, remaining);
      throw WorkspaceError.notFound(id);
    }

    const normalizedOriginal =
      entry.kind === "file"
        ? sandbox.validateNewFilePath(entry.originalPath)
        : sandbox.validateNewFolderPath(entry.originalPath);

    let destRelPath = normalizedOriginal;
    const inspection = workspace.inspectCreateTarget(normalizedOriginal);
    if (inspection.status === "ancestor_not_directory") {
      return {
        status: "conflict",
        entry,
        reason: "ancestor_not_directory",
        suggestedPath: null,
      };
    }

    const hasCollision =
      inspection.status === "exists_file" ||
      inspection.status === "exists_directory" ||
      hasCaseInsensitiveSiblingCollision(workspace, normalizedOriginal);

    if (hasCollision) {
      const suggestedPath = findAvailableRestorePath(workspace, normalizedOriginal, entry.kind);
      if (options?.onConflict !== "rename" || suggestedPath === null) {
        return {
          status: "conflict",
          entry,
          reason: "already_exists",
          suggestedPath,
        };
      }
      destRelPath = suggestedPath;
    }

    if (entry.kind === "file") {
      let content: string;
      try {
        content = fs.readFileSync(payloadPath, "utf8");
      } catch (err) {
        throw WorkspaceError.io(payloadPath, err);
      }
      workspace.saveFile(destRelPath, content);
    } else {
      const resolvedTarget = sandbox.resolveForWrite(workspace.root, destRelPath);
      const parentDir = path.dirname(resolvedTarget);
      if (!parentDir || parentDir === resolvedTarget) {
        throw WorkspaceError.pathOutsideRoot(destRelPath);
      }
      fs.mkdirSync(parentDir, { recursive: true });
      const canonicalParent = fs.realpathSync(parentDir);
      if (!sandbox.isInsideRoot(workspace.root, canonicalParent)) {
        throw WorkspaceError.pathOutsideRoot(destRelPath);
      }
      const leafName = path.basename(resolvedTarget);
      const finalTargetDir = path.join(canonicalParent, leafName);
      fs.mkdirSync(finalTargetDir);
      const canonicalTargetDir = fs.realpathSync(finalTargetDir);
      if (!sandbox.isInsideRoot(workspace.root, canonicalTargetDir)) {
        throw WorkspaceError.pathOutsideRoot(destRelPath);
      }
      restoreFolderFromPayload(workspace.root, payloadPath, canonicalTargetDir);
    }

    const remaining = entries.filter((item) => item.id !== entry.id);
    this.writeEntries(workspace.root, remaining);
    removePathBestEffort(payloadPath);

    return {
      status: "restored",
      id: entry.id,
      originalPath: entry.originalPath,
      restoredPath: destRelPath,
      kind: entry.kind,
      items: remaining,
    };
  }

  /** Permanently removes a single item from `workspaceRoot`'s trash and returns the remaining list. */
  deletePermanently(workspaceRoot: string, id: string): TrashEntry[] {
    const entries = this.list(workspaceRoot);
    if (!id) {
      return entries;
    }
    const remaining = entries.filter((item) => item.id !== id);
    if (remaining.length !== entries.length) {
      this.writeEntries(workspaceRoot, remaining);
      removePathBestEffort(this.getPayloadPath(workspaceRoot, id));
    }
    return remaining;
  }

  /** Permanently deletes all trashed items and payloads for `workspaceRoot`. */
  empty(workspaceRoot: string): void {
    removePathBestEffort(this.getWorkspaceTrashDir(workspaceRoot));
  }

  /** Removes persisted trash storage for a removed/unregistered workspace. */
  deleteForWorkspace(workspaceRoot: string): void {
    this.empty(workspaceRoot);
  }

  private readEntriesRaw(workspaceRoot: string): TrashEntry[] {
    const manifestPath = this.getManifestPath(workspaceRoot);
    let raw: string;
    try {
      raw = fs.readFileSync(manifestPath, "utf8");
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        return [];
      }
      throw err;
    }
    return parseManifestFile(raw);
  }

  private writeEntries(workspaceRoot: string, items: readonly TrashEntry[]): void {
    if (items.length === 0) {
      // Clean up the workspace trash directory when empty so no stale files remain.
      removePathBestEffort(this.getWorkspaceTrashDir(workspaceRoot));
      return;
    }
    const manifestPath = this.getManifestPath(workspaceRoot);
    const payload: TrashManifestFile = {
      schemaVersion: TRASH_MANIFEST_SCHEMA_VERSION,
      items,
    };
    writeFileAtomically(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, {
      mode: TRASH_FILE_MODE,
    });
  }

  private pruneEntries(
    workspaceRoot: string,
    entries: readonly TrashEntry[],
  ): { kept: TrashEntry[]; evicted: TrashEntry[] } {
    const cutoffMs = this.nowFn() - this.retentionDays * MS_PER_DAY;
    const kept: TrashEntry[] = [];
    const evicted: TrashEntry[] = [];
    const seen = new Set<string>();

    for (const entry of entries) {
      if (seen.has(entry.id)) {
        continue;
      }
      seen.add(entry.id);

      const deletedMs = Date.parse(entry.deletedAt);
      const isExpired = !Number.isNaN(deletedMs) && deletedMs < cutoffMs;
      const payloadExists = fs.existsSync(this.getPayloadPath(workspaceRoot, entry.id));

      if (isExpired || !payloadExists || kept.length >= this.maxEntries) {
        evicted.push(entry);
      } else {
        kept.push(entry);
      }
    }

    return { kept, evicted };
  }
}
