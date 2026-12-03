import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { WorkspaceError } from "./error";
import { Workspace } from "./workspace";

let registryTempCounter = 0;

/** Schema version written to `workspaces.json`. */
export const WORKSPACE_REGISTRY_VERSION = 1 as const;

/** Default managed workspace name created on first launch. */
export const DEFAULT_WORKSPACE_NAME = "Personal";

/** Starter Markdown filename seeded into the auto-created default workspace. */
export const WELCOME_FILE_NAME = "Welcome.md";

/** Starter Markdown content written to `Welcome.md` on initial first-launch bootstrap. */
export const WELCOME_FILE_CONTENT = `# Welcome to Saphren

Saphren is your local-first Markdown workspace for writing alongside AI agents.

## Your Personal Workspace

This folder is a plain Markdown directory on your machine—no lock-in, no hidden metadata inside your notes.

- **Edit directly** in Live Preview or toggle Source mode with \`Cmd/Ctrl+E\`.
- **Save changes** with \`Cmd/Ctrl+S\`.
- **Switch or create workspaces** from the workspace switcher at the bottom of the sidebar, or open any existing folder with \`Cmd/Ctrl+O\`.
- **Collaborate with AI agents** by enabling the local MCP server in the status bar—agent edits arrive as proposals for you to review and accept or reject.
`;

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
}

/** Workspace entry augmented with live on-disk directory existence status. */
export interface WorkspaceListItem extends WorkspaceEntry {
  readonly exists: boolean;
}

/** On-disk JSON format of `workspaces.json`. */
export interface WorkspaceRegistryFile {
  readonly version: typeof WORKSPACE_REGISTRY_VERSION;
  readonly bootstrapped: boolean;
  readonly lastActiveId: string | null;
  readonly workspaces: readonly WorkspaceEntry[];
}

/** Snapshot of all registered workspaces and current selection metadata. */
export interface WorkspaceRegistrySnapshot {
  readonly workspaces: readonly WorkspaceListItem[];
  readonly activeWorkspaceId: string | null;
  readonly defaultWorkspacesDir: string;
}

/** Result returned by `WorkspaceRegistry.bootstrap()`. */
export interface WorkspaceBootstrapPlan {
  /** Workspace entry that should be opened on startup, or `null` for empty state. */
  readonly target: WorkspaceListItem | null;
  /** Relative path of a file to auto-open on initial bootstrap (e.g. `Welcome.md`), or `null`. */
  readonly openInitialFile: string | null;
  /** Current workspace list with live disk existence flags. */
  readonly snapshot: WorkspaceRegistrySnapshot;
  /** Optional non-blocking notice banner (e.g., missing workspace fallback or corruption recovery). */
  readonly notice: string | null;
}

/** Result returned by `WorkspaceRegistry.registerFolder()`. */
export interface RegisterFolderResult {
  readonly entry: WorkspaceListItem;
  readonly isNew: boolean;
  readonly snapshot: WorkspaceRegistrySnapshot;
}

/** Result returned by `WorkspaceRegistry.removeWorkspace()`. */
export interface RemoveWorkspaceRegistryResult {
  readonly removed: WorkspaceEntry | null;
  readonly wasActive: boolean;
  readonly nextValid: WorkspaceListItem | null;
  readonly snapshot: WorkspaceRegistrySnapshot;
}

/** Configuration for `WorkspaceRegistry` with OS paths injected by the host process. */
export interface WorkspaceRegistryOptions {
  /** Full path to `workspaces.json` (e.g., `<userData>/workspaces.json`). */
  readonly registryFilePath: string;
  /** Default parent directory for managed workspaces (e.g., `~/Saphren`). */
  readonly defaultWorkspacesDir: string;
  /** Name of the first-launch default workspace (defaults to `"Personal"`). */
  readonly defaultWorkspaceName?: string;
  /** Platform override for path case-sensitivity comparison (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Clock override for deterministic tests (defaults to `() => new Date().toISOString()`). */
  readonly now?: () => string;
}

const INVALID_WORKSPACE_NAME_CHARS = /[<>:"|?*\0-\x1f]/;

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function stripTrailingSeparators(targetPath: string): string {
  const root = path.parse(targetPath).root;
  let current = targetPath;
  while (current.length > root.length && (current.endsWith("/") || current.endsWith("\\"))) {
    current = current.slice(0, -1);
  }
  return current;
}

/**
 * Normalizes a workspace directory path by resolving it, canonicalizing symlinks
 * via `fs.realpathSync` when the path exists on disk, and stripping trailing slashes.
 */
export function normalizeWorkspacePath(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  try {
    return stripTrailingSeparators(fs.realpathSync(resolved));
  } catch {
    return stripTrailingSeparators(resolved);
  }
}

/**
 * Returns a comparison key for workspace paths (case-insensitive on macOS and Windows).
 */
export function workspacePathComparisonKey(
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const normalized = normalizeWorkspacePath(rawPath);
  return platform === "darwin" || platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** Returns whether two workspace paths refer to the same directory. */
export function isSameWorkspacePath(
  pathA: string,
  pathB: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    workspacePathComparisonKey(pathA, platform) === workspacePathComparisonKey(pathB, platform)
  );
}

/**
 * Validates and trims a new managed workspace name, rejecting path separators,
 * dot-prefixed hidden names, traversal tokens, and invalid filesystem characters.
 */
export function validateWorkspaceName(rawName: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    throw WorkspaceError.invalidWorkspaceName(rawName, "workspace name cannot be empty");
  }
  if (trimmed === "." || trimmed === "..") {
    throw WorkspaceError.invalidWorkspaceName(rawName, "workspace name cannot be '.' or '..'");
  }
  if (trimmed.startsWith(".")) {
    throw WorkspaceError.invalidWorkspaceName(rawName, "workspace name cannot start with '.'");
  }
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    throw WorkspaceError.invalidWorkspaceName(
      rawName,
      "workspace name cannot contain path separators",
    );
  }
  if (INVALID_WORKSPACE_NAME_CHARS.test(trimmed)) {
    throw WorkspaceError.invalidWorkspaceName(
      rawName,
      "workspace name contains unsupported characters",
    );
  }
  if (trimmed.endsWith(".")) {
    throw WorkspaceError.invalidWorkspaceName(rawName, "workspace name cannot end with '.'");
  }
  return trimmed;
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isValidEntry(candidate: unknown): candidate is WorkspaceEntry {
  if (typeof candidate !== "object" || candidate === null) {
    return false;
  }
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj["id"] === "string" &&
    obj["id"].length > 0 &&
    typeof obj["name"] === "string" &&
    obj["name"].length > 0 &&
    typeof obj["path"] === "string" &&
    obj["path"].length > 0 &&
    (obj["kind"] === "managed" || obj["kind"] === "folder") &&
    typeof obj["createdAt"] === "string" &&
    typeof obj["lastOpenedAt"] === "string"
  );
}

function parseRegistryFile(raw: string): WorkspaceRegistryFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (obj["version"] !== WORKSPACE_REGISTRY_VERSION) {
    return null;
  }
  if (typeof obj["bootstrapped"] !== "boolean") {
    return null;
  }
  if (obj["lastActiveId"] !== null && typeof obj["lastActiveId"] !== "string") {
    return null;
  }
  if (!Array.isArray(obj["workspaces"])) {
    return null;
  }

  const workspaces: WorkspaceEntry[] = [];
  const seenIds = new Set<string>();
  for (const item of obj["workspaces"]) {
    if (!isValidEntry(item) || seenIds.has(item.id)) {
      return null;
    }
    seenIds.add(item.id);
    workspaces.push({
      id: item.id,
      name: item.name,
      path: item.path,
      kind: item.kind,
      createdAt: item.createdAt,
      lastOpenedAt: item.lastOpenedAt,
    });
  }

  return {
    version: WORKSPACE_REGISTRY_VERSION,
    bootstrapped: obj["bootstrapped"],
    lastActiveId: obj["lastActiveId"],
    workspaces,
  };
}

function writeFileAtomicallyInDir(targetFilePath: string, content: string): void {
  const parent = path.dirname(targetFilePath);
  const baseName = path.basename(targetFilePath);
  try {
    fs.mkdirSync(parent, { recursive: true });
  } catch (err) {
    throw WorkspaceError.io(parent, err);
  }

  const pid = process.pid;
  let tmpPath: string;
  let fd: number;

  for (;;) {
    const seq = registryTempCounter;
    registryTempCounter += 1;
    // Temp file lives in the same directory so rename never crosses devices (EXDEV).
    const candidate = path.join(parent, `${baseName}.tmp-${pid}-${seq}`);
    try {
      fd = fs.openSync(candidate, "wx");
      tmpPath = candidate;
      break;
    } catch (err) {
      if (getErrnoCode(err) === "EEXIST") {
        continue;
      }
      throw WorkspaceError.io(candidate, err);
    }
  }

  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close errors during cleanup.
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
    throw WorkspaceError.io(tmpPath, err);
  }

  try {
    fs.closeSync(fd);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
    throw WorkspaceError.io(tmpPath, err);
  }

  try {
    fs.renameSync(tmpPath, targetFilePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
    throw WorkspaceError.io(targetFilePath, err);
  }
}

interface LoadedRegistryState {
  readonly state: WorkspaceRegistryFile;
  readonly fileExisted: boolean;
  readonly recoveredFromCorruption: boolean;
}

/**
 * Headless workspace registry managing Saphren-managed workspaces and opened
 * local folders in a versioned `workspaces.json` file with atomic writes and
 * corruption recovery.
 */
export class WorkspaceRegistry {
  readonly registryFilePath: string;
  readonly defaultWorkspacesDir: string;
  readonly defaultWorkspaceName: string;
  private readonly platform: NodeJS.Platform;
  private readonly nowFn: () => string;

  private state: WorkspaceRegistryFile = {
    version: WORKSPACE_REGISTRY_VERSION,
    bootstrapped: false,
    lastActiveId: null,
    workspaces: [],
  };

  constructor(options: WorkspaceRegistryOptions) {
    this.registryFilePath = path.resolve(options.registryFilePath);
    this.defaultWorkspacesDir = stripTrailingSeparators(path.resolve(options.defaultWorkspacesDir));
    this.defaultWorkspaceName = options.defaultWorkspaceName ?? DEFAULT_WORKSPACE_NAME;
    this.platform = options.platform ?? process.platform;
    this.nowFn = options.now ?? (() => new Date().toISOString());
  }

  /**
   * Loads `workspaces.json` and resolves the startup workspace:
   * - On corrupt JSON, backs up to `workspaces.json.corrupt` and falls back to empty state with a notice.
   * - On first launch (registry file missing or `bootstrapped !== true`), creates/opens `~/Saphren/Personal`
   *   and seeds `Welcome.md` if the folder was newly created or empty.
   * - On subsequent launches, returns the last active workspace or falls back to the next valid workspace
   *   if the last active folder is missing on disk.
   */
  bootstrap(): WorkspaceBootstrapPlan {
    const loaded = this.loadFromDisk();
    this.state = loaded.state;

    if (loaded.recoveredFromCorruption) {
      return {
        target: null,
        openInitialFile: null,
        snapshot: this.buildSnapshot(null),
        notice:
          "Your workspace list was corrupted and backed up to workspaces.json.corrupt. Create a workspace or open a folder to continue.",
      };
    }

    if (!loaded.fileExisted || !this.state.bootstrapped) {
      return this.bootstrapFirstLaunch();
    }

    const items = this.computeListItems();
    const activeId = this.state.lastActiveId;
    if (!activeId) {
      return {
        target: null,
        openInitialFile: null,
        snapshot: this.buildSnapshot(null, items),
        notice: null,
      };
    }

    const lastActive = items.find((item) => item.id === activeId) ?? null;
    if (lastActive && lastActive.exists) {
      return {
        target: lastActive,
        openInitialFile: null,
        snapshot: this.buildSnapshot(lastActive.id, items),
        notice: null,
      };
    }

    const fallback = this.pickMostRecentValid(items, activeId);
    const now = this.nowFn();
    if (fallback) {
      this.state = {
        ...this.state,
        lastActiveId: fallback.id,
        workspaces: this.state.workspaces.map((entry) =>
          entry.id === fallback.id ? { ...entry, lastOpenedAt: now } : entry,
        ),
      };
      this.persist();
      const updatedItems = this.computeListItems();
      const updatedFallback = updatedItems.find((item) => item.id === fallback.id) ?? fallback;
      const missingNotice = lastActive
        ? `Previous workspace "${lastActive.name}" could not be found on disk. Opened "${updatedFallback.name}" instead.`
        : `Previous workspace could not be found. Opened "${updatedFallback.name}" instead.`;
      return {
        target: updatedFallback,
        openInitialFile: null,
        snapshot: this.buildSnapshot(updatedFallback.id, updatedItems),
        notice: missingNotice,
      };
    }

    this.state = {
      ...this.state,
      lastActiveId: null,
    };
    this.persist();

    const missingNotice = lastActive
      ? `Previous workspace "${lastActive.name}" could not be found at ${lastActive.path}.`
      : "Previous workspace could not be found.";

    return {
      target: null,
      openInitialFile: null,
      snapshot: this.buildSnapshot(null, items),
      notice: missingNotice,
    };
  }

  /** Lists all registered workspaces with live on-disk existence status re-verified. */
  listWorkspaces(activeWorkspaceId: string | null = this.state.lastActiveId): WorkspaceRegistrySnapshot {
    this.syncFromDiskIfLoadedNeeded();
    return this.buildSnapshot(activeWorkspaceId);
  }

  /** Returns a single registered entry with live disk existence status, or `null` if not registered. */
  getWorkspace(id: string): WorkspaceListItem | null {
    this.syncFromDiskIfLoadedNeeded();
    const entry = this.state.workspaces.find((item) => item.id === id);
    if (!entry) {
      return null;
    }
    return this.toListItem(entry);
  }

  /** Looks up an existing registered workspace matching `rawPath` (symlink & case-normalized). */
  findByPath(rawPath: string): WorkspaceListItem | null {
    this.syncFromDiskIfLoadedNeeded();
    const key = workspacePathComparisonKey(rawPath, this.platform);
    const entry = this.state.workspaces.find(
      (item) => workspacePathComparisonKey(item.path, this.platform) === key,
    );
    return entry ? this.toListItem(entry) : null;
  }

  /**
   * Creates a new empty Saphren-managed workspace directory under `parentDir`
   * (defaulting to `defaultWorkspacesDir`), registers it, and marks it active.
   *
   * Rejects invalid names and existing paths so it never overwrites or merges
   * into an existing folder.
   */
  createManagedWorkspace(
    rawName: string,
    parentDir?: string,
  ): { readonly entry: WorkspaceListItem; readonly snapshot: WorkspaceRegistrySnapshot } {
    this.syncFromDiskIfLoadedNeeded();

    const name = validateWorkspaceName(rawName);
    let canonicalParent: string;

    if (parentDir !== undefined && parentDir.trim().length > 0) {
      const resolvedParent = path.resolve(parentDir.trim());
      try {
        canonicalParent = fs.realpathSync(resolvedParent);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw WorkspaceError.invalidWorkspaceRoot(parentDir, reason);
      }
      if (!isExistingDirectory(canonicalParent)) {
        throw WorkspaceError.invalidWorkspaceRoot(parentDir, "selected location is not a directory");
      }
    } else {
      try {
        fs.mkdirSync(this.defaultWorkspacesDir, { recursive: true });
        canonicalParent = fs.realpathSync(this.defaultWorkspacesDir);
      } catch (err) {
        throw WorkspaceError.io(this.defaultWorkspacesDir, err);
      }
    }

    const targetPath = path.join(canonicalParent, name);
    if (this.pathExistsInParent(canonicalParent, name, targetPath)) {
      throw WorkspaceError.alreadyExists(targetPath);
    }

    try {
      fs.mkdirSync(targetPath);
    } catch (err) {
      if (getErrnoCode(err) === "EEXIST") {
        throw WorkspaceError.alreadyExists(targetPath);
      }
      throw WorkspaceError.io(targetPath, err);
    }

    const canonicalTarget = normalizeWorkspacePath(targetPath);
    const now = this.nowFn();
    const targetKey = workspacePathComparisonKey(canonicalTarget, this.platform);
    const existing = this.state.workspaces.find(
      (item) => workspacePathComparisonKey(item.path, this.platform) === targetKey,
    );

    const entry: WorkspaceEntry = existing
      ? {
          ...existing,
          name,
          path: canonicalTarget,
          kind: "managed",
          lastOpenedAt: now,
        }
      : {
          id: randomUUID(),
          name,
          path: canonicalTarget,
          kind: "managed",
          createdAt: now,
          lastOpenedAt: now,
        };

    this.state = {
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: entry.id,
      workspaces: existing
        ? this.state.workspaces.map((item) => (item.id === existing.id ? entry : item))
        : [...this.state.workspaces, entry],
    };
    this.persist();

    const snapshot = this.buildSnapshot(entry.id);
    const listItem = snapshot.workspaces.find((item) => item.id === entry.id) ?? this.toListItem(entry);
    return { entry: listItem, snapshot };
  }

  /**
   * Registers an existing local directory (or reuses an existing entry matching
   * its normalized canonical path) and marks it as the last active workspace.
   */
  registerFolder(folderPath: string): RegisterFolderResult {
    this.syncFromDiskIfLoadedNeeded();

    // Validate the directory exists and canonicalize symlinks via Workspace.open.
    const opened = Workspace.open(folderPath);
    const canonicalPath = normalizeWorkspacePath(opened.root);
    const targetKey = workspacePathComparisonKey(canonicalPath, this.platform);
    const now = this.nowFn();

    const existing = this.state.workspaces.find(
      (item) => workspacePathComparisonKey(item.path, this.platform) === targetKey,
    );

    if (existing) {
      const updated: WorkspaceEntry = {
        ...existing,
        path: canonicalPath,
        lastOpenedAt: now,
      };
      this.state = {
        version: WORKSPACE_REGISTRY_VERSION,
        bootstrapped: true,
        lastActiveId: updated.id,
        workspaces: this.state.workspaces.map((item) => (item.id === updated.id ? updated : item)),
      };
      this.persist();
      const snapshot = this.buildSnapshot(updated.id);
      const listItem =
        snapshot.workspaces.find((item) => item.id === updated.id) ?? this.toListItem(updated);
      return { entry: listItem, isNew: false, snapshot };
    }

    const derivedName = path.basename(canonicalPath) || canonicalPath;
    const created: WorkspaceEntry = {
      id: randomUUID(),
      name: derivedName,
      path: canonicalPath,
      kind: "folder",
      createdAt: now,
      lastOpenedAt: now,
    };

    this.state = {
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: created.id,
      workspaces: [...this.state.workspaces, created],
    };
    this.persist();

    const snapshot = this.buildSnapshot(created.id);
    const listItem =
      snapshot.workspaces.find((item) => item.id === created.id) ?? this.toListItem(created);
    return { entry: listItem, isNew: true, snapshot };
  }

  /**
   * Validates that registered workspace `id` still exists on disk and updates
   * its `lastOpenedAt` and `lastActiveId`.
   */
  activateWorkspace(
    id: string,
  ): { readonly entry: WorkspaceListItem; readonly snapshot: WorkspaceRegistrySnapshot } {
    this.syncFromDiskIfLoadedNeeded();

    const existing = this.state.workspaces.find((item) => item.id === id);
    if (!existing) {
      throw WorkspaceError.workspaceNotFound(id);
    }

    if (!isExistingDirectory(existing.path)) {
      throw WorkspaceError.invalidWorkspaceRoot(
        existing.path,
        "workspace folder was not found on disk",
      );
    }

    const canonicalPath = normalizeWorkspacePath(existing.path);
    const now = this.nowFn();
    const updated: WorkspaceEntry = {
      ...existing,
      path: canonicalPath,
      lastOpenedAt: now,
    };

    this.state = {
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: updated.id,
      workspaces: this.state.workspaces.map((item) => (item.id === updated.id ? updated : item)),
    };
    this.persist();

    const snapshot = this.buildSnapshot(updated.id);
    const listItem =
      snapshot.workspaces.find((item) => item.id === updated.id) ?? this.toListItem(updated);
    return { entry: listItem, snapshot };
  }

  /**
   * Removes workspace `id` from the registry without deleting any files on disk.
   * When the active workspace is removed, selects the most recently opened valid
   * remaining workspace (if any) as `nextValid`.
   */
  removeWorkspace(
    id: string,
    currentActiveId: string | null = this.state.lastActiveId,
  ): RemoveWorkspaceRegistryResult {
    this.syncFromDiskIfLoadedNeeded();

    const removed = this.state.workspaces.find((item) => item.id === id) ?? null;
    if (!removed) {
      return {
        removed: null,
        wasActive: false,
        nextValid: null,
        snapshot: this.buildSnapshot(currentActiveId),
      };
    }

    const remaining = this.state.workspaces.filter((item) => item.id !== id);
    const wasActive = currentActiveId === id || this.state.lastActiveId === id;
    const remainingItems = remaining.map((entry) => this.toListItem(entry));
    const nextValid = wasActive ? this.pickMostRecentValid(remainingItems) : null;
    const nextActiveId = wasActive
      ? (nextValid?.id ?? null)
      : currentActiveId && remaining.some((item) => item.id === currentActiveId)
        ? currentActiveId
        : null;

    this.state = {
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: nextActiveId,
      workspaces: remaining,
    };
    this.persist();

    return {
      removed,
      wasActive,
      nextValid,
      snapshot: this.buildSnapshot(nextActiveId, remainingItems),
    };
  }

  private bootstrapFirstLaunch(): WorkspaceBootstrapPlan {
    try {
      fs.mkdirSync(this.defaultWorkspacesDir, { recursive: true });
    } catch (err) {
      this.state = {
        version: WORKSPACE_REGISTRY_VERSION,
        bootstrapped: true,
        lastActiveId: null,
        workspaces: [],
      };
      this.persist();
      const reason = err instanceof Error ? err.message : String(err);
      return {
        target: null,
        openInitialFile: null,
        snapshot: this.buildSnapshot(null),
        notice: `Could not create default workspace directory at ${this.defaultWorkspacesDir}: ${reason}`,
      };
    }

    const defaultTarget = path.join(this.defaultWorkspacesDir, this.defaultWorkspaceName);
    let createdNewDir = false;

    if (fs.existsSync(defaultTarget)) {
      if (!isExistingDirectory(defaultTarget)) {
        this.state = {
          version: WORKSPACE_REGISTRY_VERSION,
          bootstrapped: true,
          lastActiveId: null,
          workspaces: [],
        };
        this.persist();
        return {
          target: null,
          openInitialFile: null,
          snapshot: this.buildSnapshot(null),
          notice: `Default workspace path ${defaultTarget} already exists and is not a folder. Create a workspace or open an existing folder to continue.`,
        };
      }
    } else {
      try {
        fs.mkdirSync(defaultTarget, { recursive: true });
        createdNewDir = true;
      } catch (err) {
        this.state = {
          version: WORKSPACE_REGISTRY_VERSION,
          bootstrapped: true,
          lastActiveId: null,
          workspaces: [],
        };
        this.persist();
        const reason = err instanceof Error ? err.message : String(err);
        return {
          target: null,
          openInitialFile: null,
          snapshot: this.buildSnapshot(null),
          notice: `Could not create default workspace at ${defaultTarget}: ${reason}`,
        };
      }
    }

    const canonicalTarget = normalizeWorkspacePath(defaultTarget);
    let openInitialFile: string | null = null;

    // Seed Welcome.md only when the default workspace was newly created or is completely empty.
    const isEmptyDir = createdNewDir || this.isDirectoryEmpty(canonicalTarget);
    if (isEmptyDir) {
      const welcomePath = path.join(canonicalTarget, WELCOME_FILE_NAME);
      if (!fs.existsSync(welcomePath)) {
        writeFileAtomicallyInDir(welcomePath, WELCOME_FILE_CONTENT);
      }
      openInitialFile = WELCOME_FILE_NAME;
    }

    const now = this.nowFn();
    const targetKey = workspacePathComparisonKey(canonicalTarget, this.platform);
    const existing = this.state.workspaces.find(
      (item) => workspacePathComparisonKey(item.path, this.platform) === targetKey,
    );

    const entry: WorkspaceEntry = existing
      ? {
          ...existing,
          path: canonicalTarget,
          kind: "managed",
          lastOpenedAt: now,
        }
      : {
          id: randomUUID(),
          name: this.defaultWorkspaceName,
          path: canonicalTarget,
          kind: "managed",
          createdAt: now,
          lastOpenedAt: now,
        };

    this.state = {
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: entry.id,
      workspaces: existing
        ? this.state.workspaces.map((item) => (item.id === existing.id ? entry : item))
        : [...this.state.workspaces, entry],
    };
    this.persist();

    const snapshot = this.buildSnapshot(entry.id);
    const listItem = snapshot.workspaces.find((item) => item.id === entry.id) ?? this.toListItem(entry);
    return {
      target: listItem,
      openInitialFile,
      snapshot,
      notice: null,
    };
  }

  private loadFromDisk(): LoadedRegistryState {
    let raw: string;
    try {
      raw = fs.readFileSync(this.registryFilePath, "utf8");
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        return {
          state: {
            version: WORKSPACE_REGISTRY_VERSION,
            bootstrapped: false,
            lastActiveId: null,
            workspaces: [],
          },
          fileExisted: false,
          recoveredFromCorruption: false,
        };
      }
      throw WorkspaceError.io(this.registryFilePath, err);
    }

    const parsed = parseRegistryFile(raw);
    if (parsed !== null) {
      return {
        state: parsed,
        fileExisted: true,
        recoveredFromCorruption: false,
      };
    }

    // Back up malformed registry so user data is preserved and main process never crashes.
    const corruptBackupPath = `${this.registryFilePath}.corrupt`;
    try {
      fs.renameSync(this.registryFilePath, corruptBackupPath);
    } catch {
      try {
        fs.copyFileSync(this.registryFilePath, corruptBackupPath);
      } catch {
        // Best-effort backup before writing a fresh recovered registry.
      }
    }

    const recovered: WorkspaceRegistryFile = {
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: null,
      workspaces: [],
    };
    writeFileAtomicallyInDir(this.registryFilePath, `${JSON.stringify(recovered, null, 2)}\n`);

    return {
      state: recovered,
      fileExisted: true,
      recoveredFromCorruption: true,
    };
  }

  private syncFromDiskIfLoadedNeeded(): void {
    if (!this.state.bootstrapped && fs.existsSync(this.registryFilePath)) {
      const loaded = this.loadFromDisk();
      this.state = loaded.state;
    }
  }

  private persist(): void {
    writeFileAtomicallyInDir(this.registryFilePath, `${JSON.stringify(this.state, null, 2)}\n`);
  }

  private toListItem(entry: WorkspaceEntry): WorkspaceListItem {
    return {
      ...entry,
      exists: isExistingDirectory(entry.path),
    };
  }

  private computeListItems(): WorkspaceListItem[] {
    return this.state.workspaces.map((entry) => this.toListItem(entry));
  }

  private buildSnapshot(
    activeWorkspaceId: string | null,
    precomputedItems?: readonly WorkspaceListItem[],
  ): WorkspaceRegistrySnapshot {
    const items = precomputedItems ?? this.computeListItems();
    const resolvedActiveId =
      activeWorkspaceId && items.some((item) => item.id === activeWorkspaceId)
        ? activeWorkspaceId
        : null;
    return {
      workspaces: items,
      activeWorkspaceId: resolvedActiveId,
      defaultWorkspacesDir: this.defaultWorkspacesDir,
    };
  }

  private pickMostRecentValid(
    items: readonly WorkspaceListItem[],
    excludeId?: string,
  ): WorkspaceListItem | null {
    const candidates = items.filter((item) => item.exists && item.id !== excludeId);
    if (candidates.length === 0) {
      return null;
    }
    candidates.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
    return candidates[0] ?? null;
  }

  private isDirectoryEmpty(dirPath: string): boolean {
    try {
      const entries = fs.readdirSync(dirPath);
      return entries.length === 0;
    } catch {
      return false;
    }
  }

  private pathExistsInParent(canonicalParent: string, name: string, targetPath: string): boolean {
    try {
      fs.lstatSync(targetPath);
      return true;
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") {
        throw WorkspaceError.io(targetPath, err);
      }
    }

    if (this.platform === "darwin" || this.platform === "win32") {
      try {
        const lower = name.toLowerCase();
        const entries = fs.readdirSync(canonicalParent);
        return entries.some((entry) => entry.toLowerCase() === lower);
      } catch {
        return false;
      }
    }

    return false;
  }
}
