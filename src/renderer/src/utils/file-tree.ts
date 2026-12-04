import type { DiffLine } from "@shared/ipc";
import type { FileTreeNode } from "../types";

interface MutableFolderNode {
  readonly kind: "folder";
  readonly name: string;
  readonly path: string;
  readonly folders: Map<string, MutableFolderNode>;
  readonly files: Array<{ readonly kind: "file"; readonly name: string; readonly path: string }>;
}

function createFolderNode(name: string, path: string): MutableFolderNode {
  return {
    kind: "folder",
    name,
    path,
    folders: new Map(),
    files: [],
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

  const sortedFiles: FileTreeNode[] = [...folder.files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );

  return [...sortedFolders, ...sortedFiles];
}

/**
 * Converts flat forward-slash relative file and folder paths into a sorted nested
 * folder/file tree, preserving empty folders alongside populated ones.
 */
export function buildFileTree(
  files: readonly string[],
  folders: readonly string[] = [],
): readonly FileTreeNode[] {
  const root = createFolderNode("", "");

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
    parent.files.push({
      kind: "file",
      name: fileName,
      path: relPath,
    });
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
  if (typeof navigator === "undefined") {
    return true;
  }
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}
