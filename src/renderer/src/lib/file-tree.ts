export interface FolderTreeNode {
  readonly kind: "folder";
  readonly name: string;
  readonly path: string;
  readonly children: readonly FileTreeNode[];
}

export interface FileLeafNode {
  readonly kind: "file";
  readonly name: string;
  readonly path: string;
}

export type FileTreeNode = FolderTreeNode | FileLeafNode;

interface MutableFolderNode {
  readonly name: string;
  readonly path: string;
  readonly folders: Map<string, MutableFolderNode>;
  readonly files: FileLeafNode[];
}

function compareNames(a: string, b: string): number {
  const insensitive = a.localeCompare(b, undefined, { sensitivity: "base" });
  return insensitive !== 0 ? insensitive : a.localeCompare(b);
}

function finalizeFolder(folder: MutableFolderNode): readonly FileTreeNode[] {
  const sortedFolders: FolderTreeNode[] = Array.from(folder.folders.values())
    .sort((a, b) => compareNames(a.name, b.name))
    .map((child) => ({
      kind: "folder",
      name: child.name,
      path: child.path,
      children: finalizeFolder(child),
    }));

  const sortedFiles = [...folder.files].sort((a, b) => compareNames(a.name, b.name));
  return [...sortedFolders, ...sortedFiles];
}

export function buildFileTree(relativePaths: readonly string[]): readonly FileTreeNode[] {
  const root: MutableFolderNode = {
    name: "",
    path: "",
    folders: new Map(),
    files: [],
  };

  for (const relPath of relativePaths) {
    const segments = relPath.split("/").filter((segment) => segment.length > 0);
    if (segments.length === 0) {
      continue;
    }

    let current = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const folderName = segments[i]!;
      const folderPath = current.path ? `${current.path}/${folderName}` : folderName;
      let existing = current.folders.get(folderName);
      if (!existing) {
        existing = {
          name: folderName,
          path: folderPath,
          folders: new Map(),
          files: [],
        };
        current.folders.set(folderName, existing);
      }
      current = existing;
    }

    const fileName = segments[segments.length - 1]!;
    current.files.push({
      kind: "file",
      name: fileName,
      path: relPath,
    });
  }

  return finalizeFolder(root);
}

export function getWorkspaceName(rootPath: string): string {
  const trimmed = rootPath.replace(/[\\/]+$/, "");
  if (!trimmed) {
    return rootPath;
  }
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

export function getFileName(relPath: string): string {
  const parts = relPath.split("/");
  return parts[parts.length - 1] || relPath;
}
