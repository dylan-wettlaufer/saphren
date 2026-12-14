import { describe, expect, it } from "vitest";
import {
  rankQuickSwitcherFiles,
  recordRecentFile,
  remapRecentFilesOnFileRename,
  remapRecentFilesOnFolderRename,
  splitRelativePath,
} from "./quick-switcher";

describe("splitRelativePath", () => {
  it("splits root-level and nested paths cleanly", () => {
    expect(splitRelativePath("notes.md")).toEqual({
      fileName: "notes.md",
      parentDir: "",
    });
    expect(splitRelativePath("docs/specs/v0.1.md")).toEqual({
      fileName: "v0.1.md",
      parentDir: "docs/specs",
    });
  });
});

describe("rankQuickSwitcherFiles — empty query", () => {
  it("shows recent files first and demotes the active file to the bottom", () => {
    const files = ["alpha.md", "beta.md", "docs/gamma.md", "delta.md"];
    const results = rankQuickSwitcherFiles({
      files,
      recentFiles: ["delta.md", "docs/gamma.md"],
      activePath: "delta.md",
      query: "",
    });

    // Previous note (`docs/gamma.md`) lands at index 0 so Cmd+P -> Enter toggles back immediately.
    expect(results.map((item) => item.path)).toEqual([
      "docs/gamma.md",
      "alpha.md",
      "beta.md",
      "delta.md",
    ]);
    expect(results[0]?.isRecent).toBe(true);
    expect(results[0]?.isActive).toBe(false);
    expect(results[3]?.isActive).toBe(true);
  });

  it("prunes deleted files from recentFiles and falls back to sorted workspace files", () => {
    const files = ["zebra.md", "apple.md", "notes.md"];
    const results = rankQuickSwitcherFiles({
      files,
      recentFiles: ["deleted.md", "notes.md"],
      activePath: null,
      query: "   ",
    });

    expect(results.map((item) => item.path)).toEqual(["notes.md", "apple.md", "zebra.md"]);
  });

  it("puts the previous note first in a two-file workspace when Untitled.md is active", () => {
    const results = rankQuickSwitcherFiles({
      files: ["Untitled.md", "Welcome.md"],
      recentFiles: ["Untitled.md", "Welcome.md"],
      activePath: "Untitled.md",
      query: "",
    });

    expect(results.map((item) => item.path)).toEqual(["Welcome.md", "Untitled.md"]);
    expect(results[0]?.isActive).toBe(false);
    expect(results[1]?.isActive).toBe(true);
  });

  it("keeps the active file visible when it is the only file in the workspace", () => {
    const results = rankQuickSwitcherFiles({
      files: ["Welcome.md"],
      recentFiles: ["Welcome.md"],
      activePath: "Welcome.md",
      query: "",
    });

    expect(results.map((item) => item.path)).toEqual(["Welcome.md"]);
    expect(results[0]?.isActive).toBe(true);
  });
});

describe("rankQuickSwitcherFiles — fuzzy search", () => {
  it("ranks filename matches strictly higher than folder-only matches", () => {
    const files = [
      "notes/archive.md",
      "notes/summary.md",
      "docs/notes.md",
      "docs/meeting-notes.md",
    ];

    const results = rankQuickSwitcherFiles({
      files,
      recentFiles: ["notes/archive.md"],
      activePath: null,
      query: "notes",
    });

    expect(results.map((item) => item.path)).toEqual([
      "docs/notes.md",
      "docs/meeting-notes.md",
      "notes/archive.md",
      "notes/summary.md",
    ]);
    // Exact stem filename match highlights `notes` in `notes.md`.
    expect(results[0]?.fileNameMatches).toEqual([0, 1, 2, 3, 4]);
    expect(results[0]?.parentDirMatches).toEqual([]);
    // Folder-only match highlights `notes` in `parentDir`.
    expect(results[2]?.parentDirMatches).toEqual([0, 1, 2, 3, 4]);
    expect(results[2]?.fileNameMatches).toEqual([]);
  });

  it("supports fuzzy subsequence matching across folder and filename with match indices", () => {
    const files = ["docs/architecture.md", "journal/daily.md"];
    const results = rankQuickSwitcherFiles({
      files,
      recentFiles: [],
      activePath: null,
      query: "docarch",
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.path).toBe("docs/architecture.md");
    expect(results[0]?.parentDirMatches).toEqual([0, 1, 2]);
    expect(results[0]?.fileNameMatches).toEqual([0, 1, 2, 3]);
  });

  it("supports space-separated tokens matching across path separators", () => {
    const files = ["docs/saphren-spec.md", "README.md"];
    const results = rankQuickSwitcherFiles({
      files,
      recentFiles: [],
      activePath: null,
      query: "docs spec",
    });

    expect(results.map((item) => item.path)).toEqual(["docs/saphren-spec.md"]);
    expect(results[0]?.parentDirMatches).toEqual([0, 1, 2, 3]);
    expect(results[0]?.fileNameMatches).toEqual([8, 9, 10, 11]);
  });

  it("prefers contiguous and word-boundary matches over scattered characters", () => {
    const files = ["a-x-b-x-c.md", "docs/abc-guide.md", "super-abc.md"];
    const results = rankQuickSwitcherFiles({
      files,
      recentFiles: [],
      activePath: null,
      query: "abc",
    });

    expect(results[0]?.path).toBe("docs/abc-guide.md");
    expect(results[1]?.path).toBe("super-abc.md");
    expect(results[2]?.path).toBe("a-x-b-x-c.md");
  });

  it("highlights the optimal contiguous run rather than greedy earlier characters", () => {
    const results = rankQuickSwitcherFiles({
      files: ["a_b_ab.md"],
      recentFiles: [],
      activePath: null,
      query: "ab",
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.fileNameMatches).toEqual([4, 5]);
  });

  it("uses recency to break ties between identical filename matches", () => {
    const files = ["alpha/notes.md", "zeta/notes.md"];
    const results = rankQuickSwitcherFiles({
      files,
      recentFiles: ["zeta/notes.md"],
      activePath: null,
      query: "notes",
    });

    expect(results.map((item) => item.path)).toEqual(["zeta/notes.md", "alpha/notes.md"]);
  });

  it("returns an empty list when nothing matches", () => {
    const results = rankQuickSwitcherFiles({
      files: ["notes.md", "docs/spec.md"],
      recentFiles: [],
      activePath: null,
      query: "zzzz",
    });

    expect(results).toEqual([]);
  });

  it("applies exact stem ranking for .excalidraw boards alongside .md files", () => {
    const results = rankQuickSwitcherFiles({
      files: ["boards/arch-notes.excalidraw", "boards/arch.excalidraw", "docs/arch-overview.md"],
      recentFiles: [],
      activePath: null,
      query: "arch",
    });

    expect(results[0]?.path).toBe("boards/arch.excalidraw");
  });
});

describe("recent file list helpers", () => {
  it("records files at the front, deduplicates, and respects limit", () => {
    let recent = recordRecentFile([], "a.md", 3);
    recent = recordRecentFile(recent, "b.md", 3);
    recent = recordRecentFile(recent, "c.md", 3);
    recent = recordRecentFile(recent, "a.md", 3);
    expect(recent).toEqual(["a.md", "c.md", "b.md"]);

    recent = recordRecentFile(recent, "d.md", 3);
    expect(recent).toEqual(["d.md", "a.md", "c.md"]);
  });

  it("remaps paths on file rename and deduplicates", () => {
    expect(
      remapRecentFilesOnFileRename(["docs/old.md", "notes.md", "docs/new.md"], "docs/old.md", "docs/new.md"),
    ).toEqual(["docs/new.md", "notes.md"]);
  });

  it("remaps nested paths on folder rename without touching sibling prefixes", () => {
    expect(
      remapRecentFilesOnFolderRename(
        ["docs/a.md", "docs-extra/b.md", "docs/sub/c.md"],
        "docs",
        "guides",
      ),
    ).toEqual(["guides/a.md", "docs-extra/b.md", "guides/sub/c.md"]);
  });
});
