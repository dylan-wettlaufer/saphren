import * as fs from "node:fs";
import * as path from "node:path";
import { getWorkspaceFileKind, type WorkspaceFileKind } from "@shared/workspace-types";
import { getErrnoCode } from "./errno";
import { WorkspaceError } from "./error";

const MAX_SYMLINK_HOPS = 16;

/** Returns true if `target` is equal to `root` or strictly nested inside `root`. */
export function isInsideRoot(root: string, target: string): boolean {
  if (target === root) {
    return true;
  }
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target.startsWith(prefix);
}

/**
 * Lexically normalizes a workspace-relative path, rejecting absolute paths and
 * any `..` traversal that would ascend above the workspace root.
 */
export function normalizeRelative(relPath: string): string {
  if (
    path.isAbsolute(relPath) ||
    relPath.startsWith("/") ||
    relPath.startsWith("\\") ||
    /^[A-Za-z]:/.test(relPath)
  ) {
    throw WorkspaceError.pathOutsideRoot(relPath);
  }

  const stack: string[] = [];
  for (const segment of relPath.split(/[\\/]/)) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (stack.length === 0) {
        throw WorkspaceError.pathOutsideRoot(relPath);
      }
      stack.pop();
    } else {
      stack.push(segment);
    }
  }

  return stack.join(path.sep);
}

/**
 * Resolves an existing path relative to `root`, canonicalizing it and verifying
 * it remains inside `root`.
 */
export function resolveExisting(root: string, relPath: string): string {
  const normalized = normalizeRelative(relPath);
  const candidate = normalized ? path.join(root, normalized) : root;

  try {
    const canonical = fs.realpathSync(candidate);
    if (!isInsideRoot(root, canonical)) {
      throw WorkspaceError.pathOutsideRoot(relPath);
    }
    return canonical;
  } catch (err) {
    if (err instanceof WorkspaceError) {
      throw err;
    }
    const code = getErrnoCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") {
      // Verify no intermediate or dangling symlink escapes `root` before
      // reporting NotFound/NotADirectory, preventing escape probes.
      verifyAncestorsWithinRoot(root, candidate, relPath);
      if (code === "ENOTDIR") {
        throw WorkspaceError.notADirectory(relPath);
      }
      throw WorkspaceError.notFound(relPath);
    }
    throw WorkspaceError.io(candidate, err);
  }
}

/**
 * Resolves a target path for writing (which may not exist yet), ensuring the
 * target and its existing ancestors stay inside `root` and no symlink escapes.
 */
export function resolveForWrite(root: string, relPath: string): string {
  const normalized = normalizeRelative(relPath);
  const candidate = normalized ? path.join(root, normalized) : root;

  try {
    const canonical = fs.realpathSync(candidate);
    if (!isInsideRoot(root, canonical)) {
      throw WorkspaceError.pathOutsideRoot(relPath);
    }
    return canonical;
  } catch (err) {
    if (err instanceof WorkspaceError) {
      throw err;
    }
    const code = getErrnoCode(err);
    if (code === "ENOENT") {
      const { canonicalAncestor, tail } = verifyAncestorsWithinRoot(root, candidate, relPath);
      return path.join(canonicalAncestor, ...tail.reverse());
    }
    if (code === "ENOTDIR") {
      verifyAncestorsWithinRoot(root, candidate, relPath);
      throw WorkspaceError.notADirectory(relPath);
    }
    throw WorkspaceError.io(candidate, err);
  }
}

function verifyAncestorsWithinRoot(
  root: string,
  candidate: string,
  originalRel: string,
): { canonicalAncestor: string; tail: string[] } {
  let current = candidate;
  const tail: string[] = [];

  for (;;) {
    try {
      const canonical = fs.realpathSync(current);
      if (!isInsideRoot(root, canonical)) {
        throw WorkspaceError.pathOutsideRoot(originalRel);
      }
      return { canonicalAncestor: canonical, tail };
    } catch (err) {
      if (err instanceof WorkspaceError) {
        throw err;
      }
      const code = getErrnoCode(err);
      if (code === "ENOENT" || code === "ENOTDIR") {
        try {
          const stat = fs.lstatSync(current);
          if (stat.isSymbolicLink() && danglingSymlinkEscapesRoot(root, current)) {
            throw WorkspaceError.pathOutsideRoot(originalRel);
          }
        } catch (lstatErr) {
          if (lstatErr instanceof WorkspaceError) {
            throw lstatErr;
          }
        }

        const parent = path.dirname(current);
        if (parent === current) {
          throw WorkspaceError.pathOutsideRoot(originalRel);
        }
        tail.push(path.basename(current));
        current = parent;
        continue;
      }
      throw WorkspaceError.io(current, err);
    }
  }
}

function canonicalizeBestEffort(targetPath: string): string | null {
  let cur = targetPath;
  const suffix: string[] = [];

  for (;;) {
    try {
      const canon = fs.realpathSync(cur);
      return suffix.length === 0 ? canon : path.join(canon, ...suffix.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) {
        return null;
      }
      suffix.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Follows a dangling symlink chain (up to `MAX_SYMLINK_HOPS`) to verify whether
 * its target escapes `root`. Returns `true` on escape, cycle, or unreadable link.
 */
function danglingSymlinkEscapesRoot(root: string, linkPath: string): boolean {
  let current = linkPath;

  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop += 1) {
    let target: string;
    try {
      target = fs.readlinkSync(current);
    } catch {
      return true;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return true;
    }
    const canonicalParent = canonicalizeBestEffort(parent);
    if (!canonicalParent || !isInsideRoot(root, canonicalParent)) {
      return true;
    }

    const joined = path.isAbsolute(target) ? target : path.join(canonicalParent, target);
    const normalized = path.normalize(joined);
    const resolved = canonicalizeBestEffort(normalized);
    if (!resolved || !isInsideRoot(root, resolved)) {
      return true;
    }

    try {
      const stat = fs.lstatSync(resolved);
      if (stat.isSymbolicLink()) {
        current = resolved;
        continue;
      }
      try {
        return !isInsideRoot(root, fs.realpathSync(resolved));
      } catch {
        return true;
      }
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        return false;
      }
      return true;
    }
  }

  return true;
}

/** Returns `true` if `filePath` has a `.md` extension (case-insensitive). */
export function isMarkdownPath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === ".md";
}

/** Returns `true` if `filePath` has an `.excalidraw` extension (case-insensitive). */
export function isExcalidrawPath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === ".excalidraw";
}

/** Ensures `filePath` has a `.excalidraw` extension, throwing `UnsupportedFileType` otherwise. */
export function ensureExcalidrawPath(filePath: string, originalRel: string = filePath): void {
  if (!isExcalidrawPath(filePath)) {
    throw WorkspaceError.unsupportedFileType(originalRel);
  }
}

/** Returns the workspace file kind (`"markdown"` or `"board"`) for `filePath`, or `null` if unsupported. */
export function getFileKind(filePath: string): WorkspaceFileKind | null {
  return getWorkspaceFileKind(filePath);
}

/** Returns `true` if `filePath` has a supported workspace extension (`.md` or `.excalidraw`, case-insensitive). */
export function isSupportedFilePath(filePath: string): boolean {
  return getWorkspaceFileKind(filePath) !== null;
}

function ensureSupportedFilePath(filePath: string, originalRel: string): void {
  if (!isSupportedFilePath(filePath)) {
    throw WorkspaceError.unsupportedFileType(originalRel);
  }
}

/**
 * Validates that both `entryPath` and its resolved `canonicalPath` are supported
 * workspace files of the same kind (preventing a `.md` symlink from targeting a `.excalidraw` file or vice versa).
 */
export function ensureMatchingSupportedFilePaths(
  entryPath: string,
  canonicalPath: string,
  originalRel: string,
): WorkspaceFileKind {
  const entryKind = getFileKind(entryPath);
  const canonicalKind = getFileKind(canonicalPath);
  if (entryKind === null || canonicalKind === null || entryKind !== canonicalKind) {
    throw WorkspaceError.unsupportedFileType(originalRel);
  }
  return entryKind;
}

/**
 * Validates a single-segment `.md` or `.excalidraw` filename for an in-place rename.
 *
 * Rejects empty/whitespace names, `.`, `..`, hidden dotfiles (including bare `.md` or `.excalidraw`),
 * path separators, colons, NUL bytes, ASCII control characters, and unsupported extensions.
 */
export function validateRenameFileName(rawName: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    throw WorkspaceError.invalidFileName(rawName, "file name cannot be empty");
  }

  if (trimmed === "." || trimmed === "..") {
    throw WorkspaceError.invalidFileName(rawName, "file name cannot be '.' or '..'");
  }

  if (/[\\/:]/.test(trimmed)) {
    throw WorkspaceError.invalidFileName(rawName, "file name cannot contain '/', '\\', or ':'");
  }

  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw WorkspaceError.invalidFileName(rawName, "file name contains control characters");
  }

  if (trimmed.startsWith(".")) {
    throw WorkspaceError.invalidFileName(rawName, "file name cannot start with '.'");
  }

  ensureSupportedFilePath(trimmed, rawName);

  const extLength = path.extname(trimmed).length;
  const stem = trimmed.slice(0, -extLength).trim();
  if (stem.length === 0) {
    throw WorkspaceError.invalidFileName(rawName, "file name cannot be empty");
  }

  return trimmed;
}

/**
 * Validates a single-segment directory name for folder creation or in-place rename.
 *
 * Rejects empty/whitespace names, `.`, `..`, hidden dotfiles, path separators,
 * colons, NUL bytes, and ASCII control characters.
 */
export function validateFolderName(rawName: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    throw WorkspaceError.invalidFileName(rawName, "folder name cannot be empty");
  }

  if (trimmed === "." || trimmed === "..") {
    throw WorkspaceError.invalidFileName(rawName, "folder name cannot be '.' or '..'");
  }

  if (/[\\/:]/.test(trimmed)) {
    throw WorkspaceError.invalidFileName(rawName, "folder name cannot contain '/', '\\', or ':'");
  }

  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw WorkspaceError.invalidFileName(rawName, "folder name contains control characters");
  }

  if (trimmed.startsWith(".")) {
    throw WorkspaceError.invalidFileName(rawName, "folder name cannot start with '.'");
  }

  return trimmed;
}

const RESERVED_FOLDER_NAMES = new Set(["node_modules"]);

/**
 * Validates a workspace-relative `.md` or `.excalidraw` file path for creation (may include nested
 * parent folders that do not exist yet).
 *
 * Enforces sandbox containment, rejects dotfiles/dot-folders, `node_modules`,
 * invalid characters, leading/trailing whitespace in path segments, and unsupported extensions.
 */
export function validateNewFilePath(rawRelPath: string): string {
  const normalized = normalizeRelative(rawRelPath);
  if (normalized.length === 0) {
    throw WorkspaceError.invalidFileName(rawRelPath, "file path cannot be empty");
  }

  const segments = normalized.split(path.sep);
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i]!;
    if (segment !== segment.trim()) {
      throw WorkspaceError.invalidFileName(
        rawRelPath,
        "folder name cannot have leading or trailing whitespace",
      );
    }
    const validatedFolder = validateFolderName(segment);
    if (RESERVED_FOLDER_NAMES.has(validatedFolder.toLowerCase())) {
      throw WorkspaceError.invalidFileName(
        rawRelPath,
        `folder name '${validatedFolder}' is not allowed`,
      );
    }
  }

  const fileSegment = segments[segments.length - 1]!;
  if (fileSegment !== fileSegment.trim()) {
    throw WorkspaceError.invalidFileName(
      rawRelPath,
      "file name cannot have leading or trailing whitespace",
    );
  }
  validateRenameFileName(fileSegment);

  return segments.join("/");
}

/**
 * Validates a workspace-relative directory path for creation (may include nested
 * parent folders that do not exist yet).
 *
 * Enforces sandbox containment and rejects root/empty paths, dotfiles/dot-folders,
 * `node_modules`, invalid characters, and leading/trailing whitespace in segments.
 */
export function validateNewFolderPath(rawRelPath: string): string {
  const normalized = normalizeRelative(rawRelPath);
  if (normalized.length === 0) {
    throw WorkspaceError.invalidFileName(rawRelPath, "folder path cannot be empty");
  }

  const segments = normalized.split(path.sep);
  for (const segment of segments) {
    if (segment !== segment.trim()) {
      throw WorkspaceError.invalidFileName(
        rawRelPath,
        "folder name cannot have leading or trailing whitespace",
      );
    }
    const validatedFolder = validateFolderName(segment);
    if (RESERVED_FOLDER_NAMES.has(validatedFolder.toLowerCase())) {
      throw WorkspaceError.invalidFileName(
        rawRelPath,
        `folder name '${validatedFolder}' is not allowed`,
      );
    }
  }

  return segments.join("/");
}

/**
 * Validates that a workspace-relative path targets a non-root visible entry
 * (rejecting workspace root, dotfiles/dot-folders like `.git`, and `node_modules`).
 */
export function validateVisibleEntryPath(rawRelPath: string): string {
  const normalized = normalizeRelative(rawRelPath);
  if (normalized.length === 0) {
    throw WorkspaceError.invalidFileName(rawRelPath, "path cannot be empty or workspace root");
  }

  const segments = normalized.split(path.sep);
  for (const segment of segments) {
    if (segment.startsWith(".")) {
      throw WorkspaceError.invalidFileName(rawRelPath, "hidden files and folders are not allowed");
    }
    if (RESERVED_FOLDER_NAMES.has(segment.toLowerCase())) {
      throw WorkspaceError.invalidFileName(
        rawRelPath,
        `folder name '${segment}' is not allowed`,
      );
    }
  }

  return segments.join("/");
}

/**
 * Computes the forward-slash workspace-relative path resulting from an in-place
 * rename of `oldRelPath` to `newFileName`, validating both inputs.
 */
export function computeRenamedRelativePath(oldRelPath: string, newFileName: string): string {
  const normalizedOld = normalizeRelative(oldRelPath).split(path.sep).join("/");
  const validatedName = validateRenameFileName(newFileName);
  const slashIndex = normalizedOld.lastIndexOf("/");
  if (slashIndex === -1) {
    return validatedName;
  }
  return `${normalizedOld.slice(0, slashIndex)}/${validatedName}`;
}

/**
 * Computes the forward-slash workspace-relative path resulting from an in-place
 * rename of directory `oldRelDir` to `newFolderName`, validating both inputs.
 */
export function computeRenamedFolderRelativePath(
  oldRelDir: string,
  newFolderName: string,
): string {
  const normalizedOld = normalizeRelative(oldRelDir).split(path.sep).join("/");
  if (normalizedOld.length === 0) {
    throw WorkspaceError.invalidFileName(oldRelDir, "cannot rename workspace root");
  }
  const validatedName = validateFolderName(newFolderName);
  const slashIndex = normalizedOld.lastIndexOf("/");
  if (slashIndex === -1) {
    return validatedName;
  }
  return `${normalizedOld.slice(0, slashIndex)}/${validatedName}`;
}

/**
 * Computes the forward-slash workspace-relative path resulting from moving
 * `oldRelPath` into `destParentDir` (`""` or `"."` for workspace root).
 */
export function computeMovedRelativePath(oldRelPath: string, destParentDir = ""): string {
  const normalizedOld = normalizeRelative(oldRelPath).split(path.sep).join("/");
  if (normalizedOld.length === 0) {
    throw WorkspaceError.invalidMove(oldRelPath, "cannot move workspace root");
  }
  const slashIndex = normalizedOld.lastIndexOf("/");
  const baseName = slashIndex === -1 ? normalizedOld : normalizedOld.slice(slashIndex + 1);
  const normalizedDest =
    !destParentDir || destParentDir === "."
      ? ""
      : normalizeRelative(destParentDir).split(path.sep).join("/");
  return normalizedDest ? `${normalizedDest}/${baseName}` : baseName;
}

/**
 * Computes the forward-slash workspace-relative path resulting from moving
 * directory `oldRelDir` into `destParentDir` (`""` or `"."` for workspace root).
 */
export function computeMovedFolderRelativePath(oldRelDir: string, destParentDir = ""): string {
  return computeMovedRelativePath(oldRelDir, destParentDir);
}

/** Formats a path inside `root` as a forward-slash workspace-relative string. */
export function toRelativeString(root: string, targetPath: string): string | null {
  if (!isInsideRoot(root, targetPath)) {
    return null;
  }
  const rel = path.relative(root, targetPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join("/");
}
