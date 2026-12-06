import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { WorkspaceError } from "./error";
import {
  computeRenamedFolderRelativePath,
  computeRenamedRelativePath,
  isMarkdownPath,
  normalizeRelative,
  validateFolderName,
  validateNewFilePath,
  validateNewFolderPath,
  validateRenameFileName,
} from "./sandbox";

function expectErrorCode(fn: () => unknown, code: WorkspaceError["code"]): void {
  try {
    fn();
    expect.fail(`Expected WorkspaceError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(WorkspaceError);
    expect((err as WorkspaceError).code).toBe(code);
  }
}

describe("sandbox path utilities", () => {
  it("normalizes clean and internal relative paths", () => {
    expect(normalizeRelative("")).toBe("");
    expect(normalizeRelative(".")).toBe("");
    expect(normalizeRelative("./notes.md")).toBe("notes.md");
    expect(normalizeRelative("a/b/../notes.md")).toBe(path.join("a", "notes.md"));
  });

  it("rejects traversal escapes and absolute paths", () => {
    expectErrorCode(() => normalizeRelative("../secret.md"), "PathOutsideRoot");
    expectErrorCode(() => normalizeRelative("a/../../secret.md"), "PathOutsideRoot");
    expectErrorCode(() => normalizeRelative(".."), "PathOutsideRoot");
    expectErrorCode(() => normalizeRelative("/etc/passwd"), "PathOutsideRoot");
  });

  it("matches .md extensions case-insensitively", () => {
    expect(isMarkdownPath("notes.md")).toBe(true);
    expect(isMarkdownPath("dir/NOTES.MD")).toBe(true);
    expect(isMarkdownPath("ReadMe.Md")).toBe(true);
    expect(isMarkdownPath("notes.txt")).toBe(false);
    expect(isMarkdownPath("notes.markdown")).toBe(false);
    expect(isMarkdownPath("README")).toBe(false);
    expect(isMarkdownPath(".md")).toBe(false);
  });

  it("validates single-segment rename filenames and rejects invalid or unsafe names", () => {
    expect(validateRenameFileName("notes.md")).toBe("notes.md");
    expect(validateRenameFileName("  saphren-v0.2-spec.md  ")).toBe("saphren-v0.2-spec.md");
    expect(validateRenameFileName("My Notes (Draft).md")).toBe("My Notes (Draft).md");

    expectErrorCode(() => validateRenameFileName(""), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("   "), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("."), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName(".."), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName(".md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName(".hidden.md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("sub/file.md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("sub\\file.md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("../escape.md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("foo:bar.md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("bad\0name.md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("bad\nname.md"), "InvalidFileName");
    expectErrorCode(() => validateRenameFileName("notes.txt"), "UnsupportedFileType");
    expectErrorCode(() => validateRenameFileName("README"), "UnsupportedFileType");

    expect(computeRenamedRelativePath("notes.md", "plan.md")).toBe("plan.md");
    expect(computeRenamedRelativePath("docs/sub/notes.md", "plan.md")).toBe("docs/sub/plan.md");
  });

  it("validates single-segment folder names and computes renamed folder paths", () => {
    expect(validateFolderName("Projects")).toBe("Projects");
    expect(validateFolderName("  2026 Notes  ")).toBe("2026 Notes");

    expectErrorCode(() => validateFolderName(""), "InvalidFileName");
    expectErrorCode(() => validateFolderName("   "), "InvalidFileName");
    expectErrorCode(() => validateFolderName("."), "InvalidFileName");
    expectErrorCode(() => validateFolderName(".."), "InvalidFileName");
    expectErrorCode(() => validateFolderName(".hidden"), "InvalidFileName");
    expectErrorCode(() => validateFolderName("a/b"), "InvalidFileName");
    expectErrorCode(() => validateFolderName("a\\b"), "InvalidFileName");
    expectErrorCode(() => validateFolderName("foo:bar"), "InvalidFileName");
    expectErrorCode(() => validateFolderName("bad\0dir"), "InvalidFileName");
    expectErrorCode(() => validateFolderName("bad\ndir"), "InvalidFileName");

    expect(computeRenamedFolderRelativePath("Projects", "Archive")).toBe("Archive");
    expect(computeRenamedFolderRelativePath("Projects/Q1", "Q2")).toBe("Projects/Q2");
    expectErrorCode(() => computeRenamedFolderRelativePath("", "Archive"), "InvalidFileName");
    expectErrorCode(() => computeRenamedFolderRelativePath(".", "Archive"), "InvalidFileName");
    expectErrorCode(() => computeRenamedFolderRelativePath("../out", "Archive"), "PathOutsideRoot");
  });

  it("validates nested creation paths for files and folders", () => {
    expect(validateNewFilePath("notes.md")).toBe("notes.md");
    expect(validateNewFilePath("./projects/q4/plan.md")).toBe("projects/q4/plan.md");
    expect(validateNewFilePath("a/b/../c/SPEC.MD")).toBe("a/c/SPEC.MD");

    expectErrorCode(() => validateNewFilePath(""), "InvalidFileName");
    expectErrorCode(() => validateNewFilePath("."), "InvalidFileName");
    expectErrorCode(() => validateNewFilePath("../escape.md"), "PathOutsideRoot");
    expectErrorCode(() => validateNewFilePath("/abs/path.md"), "PathOutsideRoot");
    expectErrorCode(() => validateNewFilePath("notes.txt"), "UnsupportedFileType");
    expectErrorCode(() => validateNewFilePath(".hidden.md"), "InvalidFileName");
    expectErrorCode(() => validateNewFilePath(".git/notes.md"), "InvalidFileName");
    expectErrorCode(() => validateNewFilePath("projects/node_modules/notes.md"), "InvalidFileName");
    expectErrorCode(() => validateNewFilePath("projects/bad:name.md"), "InvalidFileName");
    expectErrorCode(() => validateNewFilePath("projects /notes.md"), "InvalidFileName");
    expectErrorCode(() => validateNewFilePath("projects/ notes.md"), "InvalidFileName");

    expect(validateNewFolderPath("Projects")).toBe("Projects");
    expect(validateNewFolderPath("./Projects/Q4/Specs")).toBe("Projects/Q4/Specs");

    expectErrorCode(() => validateNewFolderPath(""), "InvalidFileName");
    expectErrorCode(() => validateNewFolderPath("."), "InvalidFileName");
    expectErrorCode(() => validateNewFolderPath("../outside"), "PathOutsideRoot");
    expectErrorCode(() => validateNewFolderPath("/tmp/dir"), "PathOutsideRoot");
    expectErrorCode(() => validateNewFolderPath(".hidden"), "InvalidFileName");
    expectErrorCode(() => validateNewFolderPath("a/.hidden/b"), "InvalidFileName");
    expectErrorCode(() => validateNewFolderPath("a/node_modules/b"), "InvalidFileName");
    expectErrorCode(() => validateNewFolderPath("a/foo:bar"), "InvalidFileName");
    expectErrorCode(() => validateNewFolderPath("a/ padded "), "InvalidFileName");
  });
});
