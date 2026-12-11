import type {
  DiffLine,
  PendingChange,
  ProposalActor,
  ProposalHistoryKind,
  ProposalHistorySummary,
  ProposalSource,
} from "@shared/ipc";
import type { FileTreeNode } from "../types";

interface MutableFileEntry {
  readonly kind: "file";
  readonly name: string;
  readonly path: string;
  isVirtual: boolean;
  pendingProposalId?: string;
}

interface MutableFolderNode {
  readonly kind: "folder";
  readonly name: string;
  readonly path: string;
  isVirtual: boolean;
  pendingProposalId?: string;
  readonly folders: Map<string, MutableFolderNode>;
  readonly files: Map<string, MutableFileEntry>;
}

function createFolderNode(name: string, path: string, isVirtual: boolean): MutableFolderNode {
  return {
    kind: "folder",
    name,
    path,
    isVirtual,
    folders: new Map(),
    files: new Map(),
  };
}

function finalizeFolder(folder: MutableFolderNode): readonly FileTreeNode[] {
  const sortedFolders: FileTreeNode[] = Array.from(folder.folders.values())
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    .map((child) => ({
      kind: "folder",
      name: child.name,
      path: child.path,
      isVirtual: child.isVirtual,
      ...(child.pendingProposalId !== undefined
        ? { pendingProposalId: child.pendingProposalId }
        : {}),
      children: finalizeFolder(child),
    }));

  const sortedFiles: FileTreeNode[] = Array.from(folder.files.values())
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    .map((file) => ({
      kind: "file",
      name: file.name,
      path: file.path,
      isVirtual: file.isVirtual,
      ...(file.pendingProposalId !== undefined
        ? { pendingProposalId: file.pendingProposalId }
        : {}),
    }));

  return [...sortedFolders, ...sortedFiles];
}

/**
 * Converts flat forward-slash relative file and folder paths (plus any pending
 * `create_file` / `create_folder` proposals) into a sorted nested tree, preserving
 * empty folders and synthesizing locked virtual ancestor folders for nested proposals.
 */
export function buildFileTree(
  files: readonly string[],
  folders: readonly string[] = [],
  proposals: readonly PendingChange[] = [],
): readonly FileTreeNode[] {
  const root = createFolderNode("", "", false);

  const ensureFolder = (segments: readonly string[], isVirtual: boolean): MutableFolderNode => {
    let current = root;
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i]!;
      const folderPath = segments.slice(0, i + 1).join("/");
      let next = current.folders.get(segment);
      if (!next) {
        next = createFolderNode(segment, folderPath, isVirtual);
        current.folders.set(segment, next);
      } else if (!isVirtual) {
        next.isVirtual = false;
      }
      current = next;
    }
    return current;
  };

  for (const relFolder of folders) {
    const segments = relFolder.split("/").filter(Boolean);
    if (segments.length > 0) {
      ensureFolder(segments, false);
    }
  }

  for (const relPath of files) {
    const segments = relPath.split("/").filter(Boolean);
    if (segments.length === 0) {
      continue;
    }

    const parent = ensureFolder(segments.slice(0, -1), false);
    const fileName = segments[segments.length - 1]!;
    parent.files.set(fileName, {
      kind: "file",
      name: fileName,
      path: relPath,
      isVirtual: false,
    });
  }

  for (const proposal of proposals) {
    if (proposal.kind === "create_folder") {
      const segments = proposal.path.split("/").filter(Boolean);
      if (segments.length === 0) {
        continue;
      }
      const node = ensureFolder(segments, true);
      node.pendingProposalId = proposal.id;
    } else if (proposal.kind === "create_file") {
      const segments = proposal.path.split("/").filter(Boolean);
      if (segments.length === 0) {
        continue;
      }
      const parent = ensureFolder(segments.slice(0, -1), true);
      const fileName = segments[segments.length - 1]!;
      const existing = parent.files.get(fileName);
      if (existing) {
        existing.pendingProposalId = proposal.id;
      } else {
        parent.files.set(fileName, {
          kind: "file",
          name: fileName,
          path: proposal.path,
          isVirtual: true,
          pendingProposalId: proposal.id,
        });
      }
    }
  }

  return finalizeFolder(root);
}

/** Collects all ancestor folder paths for a relative file path (e.g. `"a/b/c.md"` -> `["a", "a/b"]`). */
export function getAncestorFolderPaths(relPath: string): string[] {
  const segments = relPath.split("/").filter(Boolean);
  const ancestors: string[] = [];
  for (let i = 0; i < segments.length - 1; i += 1) {
    ancestors.push(segments.slice(0, i + 1).join("/"));
  }
  return ancestors;
}

/** Counts added and removed lines from core-computed `DiffLine` entries. */
export function countDiffChanges(diffLines: readonly DiffLine[]): {
  added: number;
  removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const line of diffLines) {
    if (line.type === "added") {
      added += 1;
    } else if (line.type === "removed") {
      removed += 1;
    }
  }
  return { added, removed };
}

/** Formats an ISO-8601 timestamp as a compact relative age (e.g. `"12s ago"`). */
export function formatRelativeTime(isoTimestamp: string, nowMs: number): string {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) {
    return "";
  }
  const diffSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSeconds < 5) {
    return "just now";
  }
  if (diffSeconds < 60) {
    return `${diffSeconds}s ago`;
  }
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

/** Derives a compact display name and shortened path for the sidebar workspace switcher. */
export function formatWorkspaceRoot(root: string): { name: string; displayPath: string } {
  const normalized = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const segments = normalized.split("/").filter(Boolean);
  const name = segments[segments.length - 1] ?? root;

  // Compact `/Users/<name>/...` or `/home/<name>/...` to `~/...` for display only.
  const homeMatch = normalized.match(/^\/(?:Users|home)\/[^/]+(\/.*)?$/);
  const displayPath = homeMatch ? `~${homeMatch[1] ?? ""}` : normalized;

  return { name, displayPath };
}

/** Returns true when running on macOS so shortcut hints use `⌘` instead of `Ctrl+`. */
export function isMacPlatform(): boolean {
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

/** Formats a proposal's protocol source and actor into compact display text and a detailed tooltip. */
export function formatProposalOrigin(
  source: ProposalSource,
  actor: ProposalActor,
): {
  readonly badge: string;
  readonly actorLabel: string | null;
  readonly tooltip: string;
} {
  const sourceLabel = source.toUpperCase();
  const hasKnownActor = actor.name.trim().length > 0 && actor.name.toLowerCase() !== "unknown";
  const actorLabel = hasKnownActor ? actor.name : null;
  const badge = actorLabel ? `${sourceLabel} · ${actorLabel}` : sourceLabel;
  const versionSuffix = actorLabel && actor.version ? ` v${actor.version}` : "";
  const tooltip = actorLabel
    ? `Proposed via ${sourceLabel} by ${actorLabel}${versionSuffix}`
    : `Proposed via ${sourceLabel}`;
  return { badge, actorLabel, tooltip };
}

/** Formats an ISO-8601 timestamp into a localized human-readable date/time string. */
export function formatExactTimestamp(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) {
    return isoTimestamp;
  }
  return new Date(parsed).toLocaleString();
}

/** Returns a concise tooltip describing what reverting a proposal history entry will do. */
export function formatHistoryRevertTooltip(
  entry: Pick<ProposalHistorySummary, "kind" | "canRevert" | "previousPath" | "revertedAt">,
): string {
  if (entry.revertedAt) {
    return "Already reverted";
  }
  if (!entry.canRevert) {
    return entry.kind === "delete"
      ? "Deleted folders must be restored from your system Trash"
      : "This change cannot be reverted automatically";
  }
  switch (entry.kind) {
    case "edit":
      return "Revert edit";
    case "create_file":
      return "Revert created file (move to Trash)";
    case "create_folder":
      return "Revert created folder (move to Trash)";
    case "move":
      return entry.previousPath ? `Move back to ${entry.previousPath}` : "Revert move";
    case "delete":
      return "Restore deleted file";
  }
}

/** Returns human-readable labels for accepted proposal history kinds. */
export function formatHistoryKindLabel(kind: ProposalHistoryKind): {
  readonly compact: string;
  readonly heading: string;
} {
  switch (kind) {
    case "edit":
      return { compact: "Edited", heading: "Accepted edit" };
    case "create_file":
      return { compact: "New file", heading: "Created file" };
    case "create_folder":
      return { compact: "New folder", heading: "Created folder" };
    case "move":
      return { compact: "Moved", heading: "Moved entry" };
    case "delete":
      return { compact: "Deleted", heading: "Deleted entry" };
  }
}
