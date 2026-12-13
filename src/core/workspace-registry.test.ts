import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceError } from "./error";
import {
  DEFAULT_WORKSPACE_NAME,
  isSameWorkspacePath,
  validateWorkspaceName,
  WELCOME_FILE_NAME,
  WORKSPACE_REGISTRY_VERSION,
  WorkspaceRegistry,
  type WorkspaceRegistryFile,
} from "./workspace-registry";

function makeTempDir(prefix = "saphren-registry-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("WorkspaceRegistry", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupEnv(options?: {
    platform?: NodeJS.Platform;
    clockStartMs?: number;
  }): {
    userDataDir: string;
    registryFilePath: string;
    defaultWorkspacesDir: string;
    createRegistry: () => WorkspaceRegistry;
  } {
    const base = makeTempDir();
    tempDirs.push(base);
    const userDataDir = path.join(base, "userData");
    const registryFilePath = path.join(userDataDir, "workspaces.json");
    const defaultWorkspacesDir = path.join(base, "Saphren");

    let tick = options?.clockStartMs ?? Date.parse("2026-01-01T00:00:00.000Z");
    const now = () => {
      tick += 1000;
      return new Date(tick).toISOString();
    };

    const createRegistry = () =>
      new WorkspaceRegistry({
        registryFilePath,
        defaultWorkspacesDir,
        platform: options?.platform,
        now,
      });

    return { userDataDir, registryFilePath, defaultWorkspacesDir, createRegistry };
  }

  it("bootstraps ~/Saphren/Personal with Welcome.md on first launch without dotfiles inside the workspace", () => {
    const { registryFilePath, defaultWorkspacesDir, createRegistry } = setupEnv();
    const registry = createRegistry();

    const plan = registry.bootstrap();

    expect(plan.notice).toBeNull();
    expect(plan.openInitialFile).toBe(WELCOME_FILE_NAME);
    expect(plan.target).not.toBeNull();
    expect(plan.target!.name).toBe(DEFAULT_WORKSPACE_NAME);
    expect(plan.target!.kind).toBe("managed");
    expect(plan.target!.exists).toBe(true);
    expect(plan.target!.path).toBe(
      fs.realpathSync(path.join(defaultWorkspacesDir, DEFAULT_WORKSPACE_NAME)),
    );

    const workspaceEntries = fs.readdirSync(plan.target!.path);
    expect(workspaceEntries).toEqual([WELCOME_FILE_NAME]);

    const welcomeContent = fs.readFileSync(path.join(plan.target!.path, WELCOME_FILE_NAME), "utf8");
    expect(welcomeContent.startsWith("# ")).toBe(false);
    expect(welcomeContent).toContain("Settings → MCP");
    expect(welcomeContent).toContain("top of the sidebar");

    const persisted = JSON.parse(fs.readFileSync(registryFilePath, "utf8")) as WorkspaceRegistryFile;
    expect(persisted.version).toBe(WORKSPACE_REGISTRY_VERSION);
    expect(persisted.bootstrapped).toBe(true);
    expect(persisted.lastActiveId).toBe(plan.target!.id);
    expect(persisted.workspaces).toHaveLength(1);
  });

  it("reuses pre-existing ~/Saphren/Personal without overwriting user files on first launch", () => {
    const { defaultWorkspacesDir, createRegistry } = setupEnv();
    const personalDir = path.join(defaultWorkspacesDir, DEFAULT_WORKSPACE_NAME);
    fs.mkdirSync(personalDir, { recursive: true });
    fs.writeFileSync(path.join(personalDir, "existing.md"), "# Keep me\n", "utf8");

    const plan = createRegistry().bootstrap();

    expect(plan.target).not.toBeNull();
    expect(plan.openInitialFile).toBeNull();
    expect(fs.readdirSync(personalDir)).toEqual(["existing.md"]);
    expect(fs.readFileSync(path.join(personalDir, "existing.md"), "utf8")).toBe("# Keep me\n");
  });

  it("does not recreate Personal on next launch after the user intentionally removes all workspaces", () => {
    const { createRegistry } = setupEnv();

    const first = createRegistry();
    const initialPlan = first.bootstrap();
    expect(initialPlan.target).not.toBeNull();
    const personalPath = initialPlan.target!.path;

    const removal = first.removeWorkspace(initialPlan.target!.id);
    expect(removal.wasActive).toBe(true);
    expect(removal.nextValid).toBeNull();
    expect(removal.snapshot.workspaces).toEqual([]);
    // Non-destructive: files remain intact on disk.
    expect(fs.existsSync(path.join(personalPath, WELCOME_FILE_NAME))).toBe(true);

    // Simulate app restart with a fresh WorkspaceRegistry instance.
    const second = createRegistry();
    const restartPlan = second.bootstrap();
    expect(restartPlan.target).toBeNull();
    expect(restartPlan.notice).toBeNull();
    expect(restartPlan.snapshot.workspaces).toEqual([]);
  });

  it("reopens lastActiveId on subsequent launch and falls back when a folder goes missing", () => {
    const { createRegistry } = setupEnv();
    const registry = createRegistry();
    const firstPlan = registry.bootstrap();
    const personal = firstPlan.target!;

    const { entry: work } = registry.createManagedWorkspace("Work");
    expect(work.kind).toBe("managed");
    expect(fs.readdirSync(work.path)).toEqual([]);

    // Next launch reopens Work (most recently active).
    const secondLaunch = createRegistry().bootstrap();
    expect(secondLaunch.target?.id).toBe(work.id);
    expect(secondLaunch.notice).toBeNull();

    // Delete Work on disk; next launch flags Work as missing and falls back to Personal.
    fs.rmSync(work.path, { recursive: true, force: true });
    const thirdLaunch = createRegistry().bootstrap();
    expect(thirdLaunch.target?.id).toBe(personal.id);
    expect(thirdLaunch.notice).toMatch(/Work.*could not be found/i);

    const workItem = thirdLaunch.snapshot.workspaces.find((w) => w.id === work.id);
    expect(workItem?.exists).toBe(false);

    // Delete Personal too; next launch falls back to empty state with a notice.
    fs.rmSync(personal.path, { recursive: true, force: true });
    const fourthLaunch = createRegistry().bootstrap();
    expect(fourthLaunch.target).toBeNull();
    expect(fourthLaunch.notice).toMatch(/Personal.*could not be found/i);
    expect(fourthLaunch.snapshot.workspaces.every((w) => !w.exists)).toBe(true);
  });

  it("backs up corrupt workspaces.json to workspaces.json.corrupt and falls back cleanly", () => {
    const { userDataDir, registryFilePath, createRegistry } = setupEnv();
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(registryFilePath, "{ not valid json", "utf8");

    const plan = createRegistry().bootstrap();

    expect(plan.target).toBeNull();
    expect(plan.snapshot.workspaces).toEqual([]);
    expect(plan.notice).toMatch(/workspaces\.json\.corrupt/);

    const backupPath = `${registryFilePath}.corrupt`;
    expect(fs.existsSync(backupPath)).toBe(true);
    expect(fs.readFileSync(backupPath, "utf8")).toBe("{ not valid json");

    const recovered = JSON.parse(fs.readFileSync(registryFilePath, "utf8")) as WorkspaceRegistryFile;
    expect(recovered).toEqual({
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: null,
      workspaces: [],
    });
  });

  it("deduplicates symlinked, trailing-slash, and case-variant paths when registering folders", () => {
    const { createRegistry } = setupEnv({ platform: "darwin" });
    const registry = createRegistry();
    const initial = registry.bootstrap();
    const personal = initial.target!;

    // Re-opening Personal via trailing slash reuses the managed entry instead of duplicating.
    const reopenedTrailing = registry.registerFolder(`${personal.path}${path.sep}`);
    expect(reopenedTrailing.isNew).toBe(false);
    expect(reopenedTrailing.entry.id).toBe(personal.id);
    expect(reopenedTrailing.entry.kind).toBe("managed");
    expect(reopenedTrailing.snapshot.workspaces).toHaveLength(1);

    // Opening via a symlink to the same directory also deduplicates.
    const symlinkDir = makeTempDir("saphren-symlink-parent-");
    tempDirs.push(symlinkDir);
    const linkPath = path.join(symlinkDir, "personal-link");
    fs.symlinkSync(personal.path, linkPath);

    const reopenedSymlink = registry.registerFolder(linkPath);
    expect(reopenedSymlink.isNew).toBe(false);
    expect(reopenedSymlink.entry.id).toBe(personal.id);
    expect(reopenedSymlink.snapshot.workspaces).toHaveLength(1);

    expect(isSameWorkspacePath("/Users/Test/Notes/", "/users/test/notes", "darwin")).toBe(true);
    expect(isSameWorkspacePath("/home/test/Notes", "/home/test/notes", "linux")).toBe(false);
  });

  it("validates workspace names and rejects collisions when creating managed workspaces", () => {
    const { defaultWorkspacesDir, createRegistry } = setupEnv();
    const registry = createRegistry();
    registry.bootstrap();

    expect(() => validateWorkspaceName("")).toThrow(WorkspaceError);
    expect(() => validateWorkspaceName("   ")).toThrow(WorkspaceError);
    expect(() => validateWorkspaceName(".")).toThrow(WorkspaceError);
    expect(() => validateWorkspaceName("..")).toThrow(WorkspaceError);
    expect(() => validateWorkspaceName(".hidden")).toThrow(WorkspaceError);
    expect(() => validateWorkspaceName("a/b")).toThrow(WorkspaceError);
    expect(() => validateWorkspaceName("a\\b")).toThrow(WorkspaceError);

    // Collision with Personal in default location fails with AlreadyExists.
    expect(() => registry.createManagedWorkspace("Personal")).toThrowError(
      expect.objectContaining({ code: "AlreadyExists" }),
    );

    // Custom parent directory works and creates an empty folder.
    const customParent = makeTempDir("saphren-custom-parent-");
    tempDirs.push(customParent);
    const { entry } = registry.createManagedWorkspace("Research", customParent);
    expect(entry.kind).toBe("managed");
    expect(entry.path).toBe(fs.realpathSync(path.join(customParent, "Research")));
    expect(fs.readdirSync(entry.path)).toEqual([]);

    // Default workspaces dir remains clean with only Personal.
    expect(fs.readdirSync(defaultWorkspacesDir)).toEqual([DEFAULT_WORKSPACE_NAME]);
  });

  it("re-checks missing folder status on demand during listWorkspaces() and activateWorkspace()", () => {
    const { createRegistry } = setupEnv();
    const registry = createRegistry();
    registry.bootstrap();

    const { entry: scratch } = registry.createManagedWorkspace("Scratch");
    expect(registry.listWorkspaces().workspaces.find((w) => w.id === scratch.id)?.exists).toBe(true);

    // Folder removed externally while app is running.
    fs.rmSync(scratch.path, { recursive: true, force: true });

    expect(registry.listWorkspaces().workspaces.find((w) => w.id === scratch.id)?.exists).toBe(
      false,
    );
    expect(() => registry.activateWorkspace(scratch.id)).toThrowError(
      expect.objectContaining({ code: "InvalidWorkspaceRoot" }),
    );
  });

  it("persists lastOpenFile per workspace and returns it in bootstrap() for active and fallback workspaces", () => {
    const { createRegistry } = setupEnv();
    const registry = createRegistry();
    const firstPlan = registry.bootstrap();
    const personal = firstPlan.target!;
    expect(personal.lastOpenFile).toBe(WELCOME_FILE_NAME);

    registry.setLastOpenFile(personal.id, "notes/journal.md");
    const { entry: work } = registry.createManagedWorkspace("Work");
    registry.setLastOpenFile(work.id, "roadmap.md");

    // Relaunch restores the active workspace's lastOpenFile.
    const secondLaunch = createRegistry().bootstrap();
    expect(secondLaunch.target?.id).toBe(work.id);
    expect(secondLaunch.openInitialFile).toBe("roadmap.md");

    // Clearing lastOpenFile persists null and relaunch opens with no initial file.
    const thirdRegistry = createRegistry();
    thirdRegistry.bootstrap();
    thirdRegistry.setLastOpenFile(work.id, null);
    const afterClear = createRegistry().bootstrap();
    expect(afterClear.target?.id).toBe(work.id);
    expect(afterClear.openInitialFile).toBeNull();

    // Missing active workspace falls back to Personal with Personal's lastOpenFile.
    fs.rmSync(work.path, { recursive: true, force: true });
    const fallbackLaunch = createRegistry().bootstrap();
    expect(fallbackLaunch.target?.id).toBe(personal.id);
    expect(fallbackLaunch.openInitialFile).toBe("notes/journal.md");
  });

  it("parses legacy v1 workspaces.json entries without lastOpenFile and rejects malformed values", () => {
    const { userDataDir, registryFilePath, defaultWorkspacesDir, createRegistry } = setupEnv();
    const existingDir = path.join(defaultWorkspacesDir, "Legacy");
    fs.mkdirSync(existingDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    const legacyPayload = {
      version: WORKSPACE_REGISTRY_VERSION,
      bootstrapped: true,
      lastActiveId: "ws-legacy",
      workspaces: [
        {
          id: "ws-legacy",
          name: "Legacy",
          path: existingDir,
          kind: "managed",
          createdAt: "2026-01-01T00:00:00.000Z",
          lastOpenedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    fs.writeFileSync(registryFilePath, JSON.stringify(legacyPayload, null, 2), "utf8");

    const plan = createRegistry().bootstrap();
    expect(plan.notice).toBeNull();
    expect(plan.target?.id).toBe("ws-legacy");
    expect(plan.openInitialFile).toBeNull();

    // Malformed lastOpenFile triggers normal corruption recovery.
    const corruptPayload = {
      ...legacyPayload,
      workspaces: [{ ...legacyPayload.workspaces[0], lastOpenFile: 123 }],
    };
    fs.writeFileSync(registryFilePath, JSON.stringify(corruptPayload, null, 2), "utf8");
    const recovered = createRegistry().bootstrap();
    expect(recovered.target).toBeNull();
    expect(recovered.notice).toMatch(/workspaces\.json\.corrupt/);
  });
});
