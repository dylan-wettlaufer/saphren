import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceState, type ProposalHistoryRecord } from "@core/index";
import { SaphrenMcpServer, type BoardConverter } from "@mcp/index";
import { runCli } from "./commands";
import { EXIT_CONFLICT, EXIT_CONNECTION, EXIT_ERROR, EXIT_OK } from "./config";

describe("saphren CLI", () => {
  const tempDirs: string[] = [];
  const servers: SaphrenMcpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix = "saphren-cli-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function createWorkspace(files: Record<string, string>): WorkspaceState {
    const root = makeTempDir("saphren-cli-ws-");
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = path.join(root, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf8");
    }
    return WorkspaceState.open(root);
  }

  async function invoke(
    argv: string[],
    options: { stdin?: string; env?: NodeJS.ProcessEnv; homeDir?: string } = {},
  ) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      writeOut: (text) => {
        stdout += text;
      },
      writeErr: (text) => {
        stderr += text;
      },
      readStdin: async () => options.stdin ?? "",
      env: options.env ?? {},
      homeDir: options.homeDir,
    });
    return { code, stdout, stderr };
  }

  it("discovers port/token from mcp.json, executes full Markdown + replace + board flows, and records CLI provenance", async () => {
    const state = createWorkspace({ "guide.md": "# Guide\nHello world.\nLine 2.\n" });
    const records: ProposalHistoryRecord[] = [];
    const boardConverter: BoardConverter = {
      convertToBoardJson: vi.fn(async (input) => ({
        content: JSON.stringify({ type: "excalidraw", version: 2, elements: [{ id: "e1" }], mermaid: input.mermaid }) + "\n",
        elementCount: 1,
        fileCount: 0,
      })),
    };
    const server = new SaphrenMcpServer({
      getWorkspaceState: () => state,
      port: 0,
      mcpEnabled: false,
      boardConverter,
      trashItem: async (target) => fs.rmSync(target, { recursive: true, force: true }),
      onEditApplied: (_event, record) => records.push(record),
    });
    servers.push(server);
    const status = await server.start();

    const configDir = makeTempDir("saphren-cli-cfg-");
    const configPath = path.join(configDir, "mcp.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ enabled: false, port: status.port, token: status.token }),
      "utf8",
    );
    const baseFlags = ["--config", configPath, "--actor", "codex", "--actor-version", "1.0"];

    // status
    const statusRes = await invoke(["status", "--json", ...baseFlags]);
    expect(statusRes.code).toBe(EXIT_OK);
    expect(JSON.parse(statusRes.stdout)).toMatchObject({
      ok: true,
      workspaceOpen: true,
      mcpEnabled: false,
    });

    // read raw vs json
    const rawRead = await invoke(["read", "guide.md", ...baseFlags]);
    expect(rawRead.code).toBe(EXIT_OK);
    expect(rawRead.stdout).toBe("# Guide\nHello world.\nLine 2.\n");

    const jsonRead = await invoke(["read", "guide.md", "--json", ...baseFlags]);
    const readObj = JSON.parse(jsonRead.stdout) as { contentHash: string };
    expect(readObj.contentHash).toMatch(/^[a-f0-9]{64}$/);

    // replace exact match (including $& literal safety)
    const replaceRes = await invoke([
      "replace",
      "guide.md",
      "--old",
      "Hello world.",
      "--new",
      "Price: $& updated.",
      "--reason",
      "update greeting",
      "--json",
      ...baseFlags,
    ]);
    expect(replaceRes.code).toBe(EXIT_OK);
    expect(JSON.parse(replaceRes.stdout).replacements).toBe(1);
    expect(state.readFile("guide.md").content).toBe("# Guide\nPrice: $& updated.\nLine 2.\n");
    expect(records[0]).toMatchObject({
      source: "cli",
      actor: { name: "codex", version: "1.0" },
    });

    // replace missing text fails with exit 1
    const missRes = await invoke([
      "replace",
      "guide.md",
      "--old",
      "DOES NOT EXIST",
      "--new",
      "x",
      "--reason",
      "test miss",
      ...baseFlags,
    ]);
    expect(missRes.code).toBe(EXIT_ERROR);

    // edit via stdin with stale hash fails with exit 3
    const conflictRes = await invoke(
      [
        "edit",
        "guide.md",
        "--stdin",
        "--expected-base-hash",
        "stale-hash",
        "--reason",
        "test conflict",
        "--json",
        ...baseFlags,
      ],
      { stdin: "# New\n" },
    );
    expect(conflictRes.code).toBe(EXIT_CONFLICT);
    expect(JSON.parse(conflictRes.stderr).error.code).toBe("StaleBaseHash");

    // create via stdin
    const createRes = await invoke(
      ["create", "notes/new.md", "--stdin", "--reason", "create note", "--json", ...baseFlags],
      { stdin: "# New Note\n" },
    );
    expect(createRes.code).toBe(EXIT_OK);
    expect(state.readFile("notes/new.md").content).toBe("# New Note\n");

    // board create & update via stdin-mermaid
    const boardCreate = await invoke(
      [
        "board",
        "create",
        "boards/flow.excalidraw",
        "--stdin-mermaid",
        "--elbow",
        "--reason",
        "initial flow",
        "--json",
        ...baseFlags,
      ],
      { stdin: "flowchart LR\n  A --> B\n" },
    );
    expect(boardCreate.code).toBe(EXIT_OK);
    expect(JSON.parse(boardCreate.stdout).elementCount).toBe(1);

    const boardUpdate = await invoke(
      [
        "board",
        "update",
        "boards/flow.excalidraw",
        "--stdin-mermaid",
        "--mode",
        "append",
        "--reason",
        "append C",
        "--json",
        ...baseFlags,
      ],
      { stdin: "flowchart LR\n  B --> C\n" },
    );
    expect(boardUpdate.code).toBe(EXIT_OK);

    // move & delete
    const moveRes = await invoke(["move", "notes/new.md", "notes/renamed.md", "--reason", "rename", ...baseFlags]);
    expect(moveRes.code).toBe(EXIT_OK);
    const delRes = await invoke(["delete", "notes/renamed.md", "--reason", "cleanup", ...baseFlags]);
    expect(delRes.code).toBe(EXIT_OK);

    // dash-prefixed Markdown values work as two-token options
    const dashCreate = await invoke([
      "create",
      "todo.md",
      "--content",
      "---\ntitle: Tasks\n---\n- [ ] Buy milk\n",
      "--reason",
      "- add checklist",
      ...baseFlags,
    ]);
    expect(dashCreate.code).toBe(EXIT_OK);

    const dashReplace = await invoke([
      "replace",
      "todo.md",
      "--old",
      "- [ ] Buy milk",
      "--new",
      "- [x] Buy milk",
      "--reason",
      "- check off",
      ...baseFlags,
    ]);
    expect(dashReplace.code).toBe(EXIT_OK);
    expect(state.readFile("todo.md").content).toBe("---\ntitle: Tasks\n---\n- [x] Buy milk\n");
  });

  it("refuses to send the local mcp.json token to non-loopback URLs without an explicit token", async () => {
    const configDir = makeTempDir("saphren-cli-remote-cfg-");
    const configPath = path.join(configDir, "mcp.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ enabled: false, port: 4721, token: "a".repeat(64) }),
      "utf8",
    );

    const remoteRes = await invoke([
      "status",
      "--url",
      "https://example.com",
      "--config",
      configPath,
      "--json",
    ]);
    expect(remoteRes.code).toBe(EXIT_CONNECTION);
    expect(JSON.parse(remoteRes.stderr).error.code).toBe("UnsafeTokenTarget");
  });

  it("returns exit code 2 when Saphren token is missing or connection fails", async () => {
    const emptyCfg = path.join(makeTempDir("saphren-cli-nocfg-"), "mcp.json");
    const missingToken = await invoke(["status", "--config", emptyCfg]);
    expect(missingToken.code).toBe(EXIT_CONNECTION);

    const unreachable = await invoke([
      "status",
      "--url",
      "http://127.0.0.1:1",
      "--token",
      "a".repeat(64),
    ]);
    expect(unreachable.code).toBe(EXIT_CONNECTION);
  });

  it("installs skill via symlink and copy into ~/.agents and ~/.claude with conflict protection", async () => {
    const homeDir = makeTempDir("saphren-skill-home-");
    const sourceDir = makeTempDir("saphren-skill-src-");
    fs.writeFileSync(path.join(sourceDir, "SKILL.md"), "---\nname: saphren\n---\n# Test\n", "utf8");

    // Default symlink install into both ~/.agents/skills/saphren and ~/.claude/skills/saphren
    const installRes = await invoke(
      ["skill", "install", "--source", sourceDir, "--json"],
      { homeDir },
    );
    expect(installRes.code).toBe(EXIT_OK);
    const parsed = JSON.parse(installRes.stdout) as { results: Array<{ action: string; path: string; mode: string }> };
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results[0]).toMatchObject({ action: "installed", mode: "symlink" });
    expect(parsed.results[1]).toMatchObject({ action: "installed", mode: "symlink" });
    expect(fs.lstatSync(path.join(homeDir, ".agents", "skills", "saphren")).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(homeDir, ".claude", "skills", "saphren")).isSymbolicLink()).toBe(true);

    // Re-run is idempotent (unchanged)
    const rerun = await invoke(["skill", "install", "--source", sourceDir, "--json"], { homeDir });
    expect(rerun.code).toBe(EXIT_OK);
    expect((JSON.parse(rerun.stdout) as { results: Array<{ action: string }> }).results.every((r) => r.action === "unchanged")).toBe(true);

    // Status reports up to date
    const statusRes = await invoke(["skill", "status", "--source", sourceDir, "--json"], { homeDir });
    expect(statusRes.code).toBe(EXIT_OK);
    expect((JSON.parse(statusRes.stdout) as { targets: Array<{ pointsToSource: boolean }> }).targets.every((t) => t.pointsToSource)).toBe(true);

    // Conflicting real directory fails with exit 3 unless --force is passed
    const customDir = path.join(homeDir, "custom-skill");
    fs.mkdirSync(customDir, { recursive: true });
    fs.writeFileSync(path.join(customDir, "SKILL.md"), "different\n", "utf8");

    const conflict = await invoke(
      ["skill", "install", "--source", sourceDir, "--dir", customDir, "--copy"],
      { homeDir },
    );
    expect(conflict.code).toBe(EXIT_CONFLICT);

    const forced = await invoke(
      ["skill", "install", "--source", sourceDir, "--dir", customDir, "--copy", "--force", "--json"],
      { homeDir },
    );
    expect(forced.code).toBe(EXIT_OK);
    expect(fs.lstatSync(customDir).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(customDir, "SKILL.md"), "utf8")).toContain("name: saphren");
  });
});
