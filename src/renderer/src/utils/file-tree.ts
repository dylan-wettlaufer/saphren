import {
  getWorkspaceFileKind,
  stripWorkspaceFileExtension,
  type ProposalActor,
  type ProposalHistoryKind,
  type ProposalHistorySummary,
  type ProposalSource,
  type WorkspaceFileKind,
  type WorkspaceFileNode,
} from "@shared/ipc";
import type { FileTreeNode } from "../types";

interface MutableFileEntry {
  readonly kind: WorkspaceFileKind;
  readonly name: string;
  readonly path: string;
}

interface MutableFolderNode {
  readonly kind: "folder";
  readonly name: string;
  readonly path: string;
  readonly folders: Map<string, MutableFolderNode>;
  readonly files: Map<string, MutableFileEntry>;
}

function createFolderNode(name: string, path: string): MutableFolderNode {
  return {
    kind: "folder",
    name,
    path,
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
      children: finalizeFolder(child),
    }));

  const sortedFiles: FileTreeNode[] = Array.from(folder.files.values())
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    .map((file) => ({
      kind: file.kind,
      name: file.name,
      path: file.path,
    }));

  return [...sortedFolders, ...sortedFiles];
}

/**
 * Converts flat forward-slash relative file and folder paths into a sorted nested tree,
 * preserving empty folders and attaching each file's document kind (`"markdown"` or `"board"`).
 */
export function buildFileTree(
  files: readonly string[],
  folders: readonly string[] = [],
  fileNodes?: readonly WorkspaceFileNode[],
): readonly FileTreeNode[] {
  const root = createFolderNode("", "");
  const kindByPath = new Map<string, WorkspaceFileKind>();
  if (fileNodes) {
    for (const node of fileNodes) {
      kindByPath.set(node.path, node.kind);
    }
  }

  const ensureFolder = (segments: readonly string[]): MutableFolderNode => {
    let current = root;
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i]!;
      const folderPath = segments.slice(0, i + 1).join("/");
      let next = current.folders.get(segment);
      if (!next) {
        next = createFolderNode(segment, folderPath);
        current.folders.set(segment, next);
      }
      current = next;
    }
    return current;
  };

  for (const relFolder of folders) {
    const segments = relFolder.split("/").filter(Boolean);
    if (segments.length > 0) {
      ensureFolder(segments);
    }
  }

  for (const relPath of files) {
    const segments = relPath.split("/").filter(Boolean);
    if (segments.length === 0) {
      continue;
    }

    const parent = ensureFolder(segments.slice(0, -1));
    const fileName = segments[segments.length - 1]!;
    const fileKind = kindByPath.get(relPath) ?? getWorkspaceFileKind(relPath) ?? "markdown";
    parent.files.set(fileName, {
      kind: fileKind,
      name: fileName,
      path: relPath,
    });
  }

  return finalizeFolder(root);
}

/** Strips a trailing `.md` or `.excalidraw` extension for display while keeping the real filename on disk. */
export function stripMdExtension(name: string): string {
  return stripWorkspaceFileExtension(name);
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

/** Formats an agent edit's protocol source and actor into compact display text and a detailed tooltip. */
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
    ? `Applied via ${sourceLabel} by ${actorLabel}${versionSuffix}`
    : `Applied via ${sourceLabel}`;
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

/** Returns a concise tooltip describing what reverting an edit history entry will do. */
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

/** Returns human-readable labels for edit history kinds. */
export function formatHistoryKindLabel(kind: ProposalHistoryKind): {
  readonly compact: string;
  readonly heading: string;
} {
  switch (kind) {
    case "edit":
      return { compact: "Edited", heading: "Edited file" };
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
