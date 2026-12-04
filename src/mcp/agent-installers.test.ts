import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildAgentManualSnippet,
  buildGenericMcpJsonConfig,
  detectMcpAgents,
  INSTALLABLE_MCP_AGENT_IDS,
  installMcpAgentConfig,
  isInstallableMcpAgentId,
  type InstallableMcpAgentId,
  type McpAgentEnvironmentOptions,
} from "./index";

describe("MCP agent detection, snippets, and one-click installers", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeEnv(overrides?: Partial<McpAgentEnvironmentOptions>): {
    homeDir: string;
    env: McpAgentEnvironmentOptions;
  } {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "saphren-agents-"));
    tempDirs.push(homeDir);
    return {
      homeDir,
      env: {
        homeDir,
        platform: "darwin",
        ...overrides,
      },
    };
  }

  const targetA = {
    url: "http://127.0.0.1:4721/mcp",
    token: "a".repeat(64),
  };

  const targetB = {
    url: "http://127.0.0.1:4721/mcp",
    token: "b".repeat(64),
  };

  it("validates allowlisted agent IDs and rejects arbitrary or non-installable IDs", () => {
    for (const id of INSTALLABLE_MCP_AGENT_IDS) {
      expect(isInstallableMcpAgentId(id)).toBe(true);
    }
    expect(isInstallableMcpAgentId("other")).toBe(false);
    expect(isInstallableMcpAgentId("../etc/passwd")).toBe(false);
    expect(isInstallableMcpAgentId("")).toBe(false);
    expect(isInstallableMcpAgentId(null)).toBe(false);

    const { env } = makeEnv();
    expect(() =>
      installMcpAgentConfig("other" as InstallableMcpAgentId, targetA, env),
    ).toThrow(/Unsupported MCP agent/);
    expect(() =>
      installMcpAgentConfig("../escape" as InstallableMcpAgentId, targetA, env),
    ).toThrow(/Unsupported MCP agent/);
  });

  it("generates accurate manual config and CLI snippets for all agents and generic HTTP", () => {
    const claude = buildAgentManualSnippet("claude-code", targetA, { platform: "darwin" });
    expect(claude.format).toBe("json");
    expect(claude.configPathDisplay).toBe("~/.claude.json");
    expect(claude.cliCommand).toBe(
      `claude mcp add --transport http saphren ${targetA.url} --header "Authorization: Bearer ${targetA.token}"`,
    );
    expect(JSON.parse(claude.configSnippet)).toEqual({
      mcpServers: {
        saphren: {
          type: "http",
          url: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    const cursor = buildAgentManualSnippet("cursor", targetA, { platform: "darwin" });
    expect(cursor.format).toBe("json");
    expect(cursor.configPathDisplay).toBe("~/.cursor/mcp.json");
    expect(cursor.cliCommand).toBeNull();
    expect(JSON.parse(cursor.configSnippet)).toEqual({
      mcpServers: {
        saphren: {
          url: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    const codex = buildAgentManualSnippet("codex", targetA, { platform: "darwin" });
    expect(codex.format).toBe("toml");
    expect(codex.configPathDisplay).toBe("~/.codex/config.toml");
    expect(codex.cliCommand).toBeNull();
    expect(codex.configSnippet).toBe(
      [
        "[mcp_servers.saphren]",
        `url = "${targetA.url}"`,
        `http_headers = { Authorization = "Bearer ${targetA.token}" }`,
      ].join("\n"),
    );

    const vscodeMac = buildAgentManualSnippet("vscode", targetA, { platform: "darwin" });
    expect(vscodeMac.configPathDisplay).toBe("~/Library/Application Support/Code/User/mcp.json");
    expect(JSON.parse(vscodeMac.configSnippet)).toEqual({
      servers: {
        saphren: {
          type: "http",
          url: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    const vscodeWin = buildAgentManualSnippet("vscode", targetA, { platform: "win32" });
    expect(vscodeWin.configPathDisplay).toBe("%APPDATA%/Code/User/mcp.json");

    const vscodeLinux = buildAgentManualSnippet("vscode", targetA, { platform: "linux" });
    expect(vscodeLinux.configPathDisplay).toBe("~/.config/Code/User/mcp.json");

    const antigravity = buildAgentManualSnippet("antigravity", targetA, { platform: "darwin" });
    expect(antigravity.format).toBe("json");
    expect(antigravity.configPathDisplay).toBe("~/.gemini/config/mcp_config.json");
    expect(JSON.parse(antigravity.configSnippet)).toEqual({
      mcpServers: {
        saphren: {
          serverUrl: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    const generic = buildGenericMcpJsonConfig(targetA);
    expect(generic).not.toBeNull();
    expect(JSON.parse(generic!)).toEqual({
      mcpServers: {
        saphren: {
          type: "http",
          url: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });
    expect(buildGenericMcpJsonConfig({ url: null, token: targetA.token })).toBeNull();
  });

  it("detects installed state from config dirs, app bundles, and PATH executables", () => {
    const { homeDir, env } = makeEnv();

    const emptySnap = detectMcpAgents(targetA, env);
    expect(emptySnap.agents.every((a) => !a.installed && !a.configured && !a.stale)).toBe(true);

    // Presence dirs mark Claude Code & Antigravity installed.
    fs.mkdirSync(path.join(homeDir, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(homeDir, ".gemini", "antigravity"), { recursive: true });

    // App bundle marks Cursor installed.
    const appsDir = path.join(homeDir, "Applications");
    fs.mkdirSync(path.join(appsDir, "Cursor.app"), { recursive: true });

    // Executable in PATH marks Codex installed.
    const binDir = path.join(homeDir, "bin");
    fs.mkdirSync(binDir, { recursive: true });
    const codexBin = path.join(binDir, "codex");
    fs.writeFileSync(codexBin, "#!/bin/sh\n", { mode: 0o755 });
    fs.chmodSync(codexBin, 0o755);

    const detected = detectMcpAgents(targetA, {
      ...env,
      applicationPaths: [appsDir],
      pathEnv: binDir,
    });
    const byId = new Map(detected.agents.map((a) => [a.id, a]));
    expect(byId.get("claude-code")?.installed).toBe(true);
    expect(byId.get("cursor")?.installed).toBe(true);
    expect(byId.get("codex")?.installed).toBe(true);
    expect(byId.get("antigravity")?.installed).toBe(true);
    expect(byId.get("vscode")?.installed).toBe(false);
  });

  it("atomically merges JSON configs while preserving existing keys and sibling MCP servers", () => {
    const { homeDir, env } = makeEnv();

    // Seed existing configs for all 4 JSON-based agents.
    const claudePath = path.join(homeDir, ".claude.json");
    fs.writeFileSync(
      claudePath,
      JSON.stringify({
        numStartups: 42,
        projects: { "/tmp/demo": { allowedTools: ["Read"] } },
        mcpServers: {
          github: { command: "npx", args: ["-y", "github-mcp"] },
        },
      }),
      "utf8",
    );

    const cursorPath = path.join(homeDir, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
    fs.writeFileSync(
      cursorPath,
      JSON.stringify({
        mcpServers: {
          linear: { url: "https://mcp.linear.app/mcp" },
        },
      }),
      "utf8",
    );

    const vscodePath = path.join(homeDir, "Library", "Application Support", "Code", "User", "mcp.json");
    fs.mkdirSync(path.dirname(vscodePath), { recursive: true });
    fs.writeFileSync(
      vscodePath,
      JSON.stringify({
        inputs: [{ id: "api", type: "promptString" }],
        servers: {
          postgres: { command: "mcp-postgres" },
        },
      }),
      "utf8",
    );

    const antigravityPath = path.join(homeDir, ".gemini", "config", "mcp_config.json");
    fs.mkdirSync(path.dirname(antigravityPath), { recursive: true });
    fs.writeFileSync(antigravityPath, "   \n", "utf8"); // Empty file treated cleanly as {}

    expect(installMcpAgentConfig("claude-code", targetA, env).action).toBe("added");
    expect(installMcpAgentConfig("cursor", targetA, env).action).toBe("added");
    expect(installMcpAgentConfig("vscode", targetA, env).action).toBe("added");
    expect(installMcpAgentConfig("antigravity", targetA, env).action).toBe("added");

    expect(JSON.parse(fs.readFileSync(claudePath, "utf8"))).toEqual({
      numStartups: 42,
      projects: { "/tmp/demo": { allowedTools: ["Read"] } },
      mcpServers: {
        github: { command: "npx", args: ["-y", "github-mcp"] },
        saphren: {
          type: "http",
          url: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    expect(JSON.parse(fs.readFileSync(cursorPath, "utf8"))).toEqual({
      mcpServers: {
        linear: { url: "https://mcp.linear.app/mcp" },
        saphren: {
          url: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    expect(JSON.parse(fs.readFileSync(vscodePath, "utf8"))).toEqual({
      inputs: [{ id: "api", type: "promptString" }],
      servers: {
        postgres: { command: "mcp-postgres" },
        saphren: {
          type: "http",
          url: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    expect(JSON.parse(fs.readFileSync(antigravityPath, "utf8"))).toEqual({
      mcpServers: {
        saphren: {
          serverUrl: targetA.url,
          headers: { Authorization: `Bearer ${targetA.token}` },
        },
      },
    });

    if (process.platform !== "win32") {
      expect(fs.statSync(claudePath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(cursorPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(vscodePath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(antigravityPath).mode & 0o777).toBe(0o600);
    }

    // Re-running with same URL and token is idempotent.
    expect(installMcpAgentConfig("claude-code", targetA, env).action).toBe("unchanged");
  });

  it("writes VS Code config to OS-specific paths on Windows and Linux", () => {
    const winEnv = makeEnv({
      platform: "win32",
      appDataDir: undefined,
    });
    const winAppData = path.join(winEnv.homeDir, "CustomAppData");
    const winOutcome = installMcpAgentConfig("vscode", targetA, {
      ...winEnv.env,
      appDataDir: winAppData,
    });
    expect(winOutcome.configPathDisplay).toBe("%APPDATA%/Code/User/mcp.json");
    expect(fs.existsSync(path.join(winAppData, "Code", "User", "mcp.json"))).toBe(true);

    const linuxEnv = makeEnv({ platform: "linux" });
    const linuxOutcome = installMcpAgentConfig("vscode", targetA, linuxEnv.env);
    expect(linuxOutcome.configPathDisplay).toBe("~/.config/Code/User/mcp.json");
    expect(
      fs.existsSync(path.join(linuxEnv.homeDir, ".config", "Code", "User", "mcp.json")),
    ).toBe(true);
  });

  it("refuses to overwrite corrupt JSON files and surfaces parse errors safely", () => {
    const { homeDir, env } = makeEnv();

    const claudePath = path.join(homeDir, ".claude.json");
    const corruptRaw = "{ invalid json trailing";
    fs.writeFileSync(claudePath, corruptRaw, "utf8");

    const cursorPath = path.join(homeDir, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
    const arrayRaw = "[]";
    fs.writeFileSync(cursorPath, arrayRaw, "utf8");

    const vscodePath = path.join(homeDir, "Library", "Application Support", "Code", "User", "mcp.json");
    fs.mkdirSync(path.dirname(vscodePath), { recursive: true });
    const badServersRaw = JSON.stringify({ servers: "should-be-object" });
    fs.writeFileSync(vscodePath, badServersRaw, "utf8");

    const snap = detectMcpAgents(targetA, env);
    const byId = new Map(snap.agents.map((a) => [a.id, a]));
    expect(byId.get("claude-code")?.configError).toMatch(/Could not parse ~\/\.claude\.json/);
    expect(byId.get("cursor")?.configError).toMatch(/top-level JSON object/);
    expect(byId.get("vscode")?.configError).toMatch(/Expected "servers"/);

    expect(() => installMcpAgentConfig("claude-code", targetA, env)).toThrow(/Could not parse/);
    expect(() => installMcpAgentConfig("cursor", targetA, env)).toThrow(/top-level JSON object/);
    expect(() => installMcpAgentConfig("vscode", targetA, env)).toThrow(/Expected "servers"/);

    // Corrupt files remain completely untouched on disk.
    expect(fs.readFileSync(claudePath, "utf8")).toBe(corruptRaw);
    expect(fs.readFileSync(cursorPath, "utf8")).toBe(arrayRaw);
    expect(fs.readFileSync(vscodePath, "utf8")).toBe(badServersRaw);
  });

  it("upserts Codex TOML section while preserving comments, sibling sections, multiline strings, and custom keys", () => {
    const { homeDir, env } = makeEnv();
    const codexPath = path.join(homeDir, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexPath), { recursive: true });

    const initialToml = [
      "# Top-level Codex config",
      'model = "gpt-5"',
      "",
      "[profiles.notes]",
      'instructions = """',
      "Do not treat this literal block as a section:",
      "[mcp_servers.saphren]",
      'url = "http://fake.example/mcp"',
      '"""',
      "",
      "[mcp_servers.saphren_dev]",
      'url = "http://127.0.0.1:9999/mcp"',
      "",
      "[mcp_servers.github]",
      'command = "npx"',
      'args = ["-y", "github-mcp"]',
      "",
    ].join("\n");
    fs.writeFileSync(codexPath, initialToml, "utf8");

    // Multiline string containing [mcp_servers.saphren] and sibling saphren_dev must not count as configured.
    const beforeSnap = detectMcpAgents(targetA, env).agents.find((a) => a.id === "codex")!;
    expect(beforeSnap.configured).toBe(false);
    expect(beforeSnap.stale).toBe(false);

    expect(installMcpAgentConfig("codex", targetA, env).action).toBe("added");

    const afterAdd = fs.readFileSync(codexPath, "utf8");
    expect(afterAdd).toBe(
      `${initialToml}\n[mcp_servers.saphren]\nurl = "${targetA.url}"\nhttp_headers = { Authorization = "Bearer ${targetA.token}" }\n`,
    );

    const midSnap = detectMcpAgents(targetA, env).agents.find((a) => a.id === "codex")!;
    expect(midSnap.configured).toBe(true);
    expect(midSnap.upToDate).toBe(true);
    expect(midSnap.stale).toBe(false);

    // Add user-customized keys and custom header inside the real [mcp_servers.saphren] section, then rotate token.
    const realSectionIdx = afterAdd.lastIndexOf("[mcp_servers.saphren]\n");
    const customizedToml =
      afterAdd.slice(0, realSectionIdx) +
      afterAdd
        .slice(realSectionIdx)
        .replace(
          "[mcp_servers.saphren]\n",
          "[mcp_servers.saphren]\n# Keep my custom timeout\nstartup_timeout_sec = 30\n",
        )
        .replace(
          `http_headers = { Authorization = "Bearer ${targetA.token}" }`,
          `http_headers = { "X-Custom" = "yes", Authorization = "Bearer ${targetA.token}" }`,
        );
    fs.writeFileSync(codexPath, customizedToml, "utf8");

    const staleSnap = detectMcpAgents(targetB, env).agents.find((a) => a.id === "codex")!;
    expect(staleSnap.configured).toBe(true);
    expect(staleSnap.upToDate).toBe(false);
    expect(staleSnap.stale).toBe(true);

    expect(installMcpAgentConfig("codex", targetB, env).action).toBe("updated");
    const afterUpdate = fs.readFileSync(codexPath, "utf8");
    expect(afterUpdate).toContain("# Keep my custom timeout");
    expect(afterUpdate).toContain("startup_timeout_sec = 30");
    expect(afterUpdate).toContain(`X-Custom = "yes"`);
    expect(afterUpdate).toContain(`Authorization = "Bearer ${targetB.token}"`);
    expect(afterUpdate).toContain('[mcp_servers.saphren_dev]\nurl = "http://127.0.0.1:9999/mcp"');
    expect(afterUpdate).toContain('[mcp_servers.github]\ncommand = "npx"');
  });

  it("supports Codex [mcp_servers.saphren.http_headers] subtable updates and rejects corrupt TOML", () => {
    const { homeDir, env } = makeEnv();
    const codexPath = path.join(homeDir, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexPath), { recursive: true });

    fs.writeFileSync(
      codexPath,
      [
        '[mcp_servers."saphren"]',
        `url = "${targetA.url}"`,
        "",
        "[mcp_servers.saphren.http_headers]",
        `Authorization = "Bearer ${targetA.token}"`,
        'X-Client = "codex"',
        "",
      ].join("\n"),
      "utf8",
    );

    const okSnap = detectMcpAgents(targetA, env).agents.find((a) => a.id === "codex")!;
    expect(okSnap.configured).toBe(true);
    expect(okSnap.upToDate).toBe(true);

    const staleSnap = detectMcpAgents(targetB, env).agents.find((a) => a.id === "codex")!;
    expect(staleSnap.stale).toBe(true);

    expect(installMcpAgentConfig("codex", targetB, env).action).toBe("updated");
    const updated = fs.readFileSync(codexPath, "utf8");
    expect(updated).toContain(`[mcp_servers."saphren"]`);
    expect(updated).toContain(`Authorization = "Bearer ${targetB.token}"`);
    expect(updated).toContain('X-Client = "codex"');
    expect(updated).not.toContain("http_headers = {");

    // Corrupt TOML refuses to overwrite.
    const corruptToml = "[mcp_servers.saphren\nurl = \"unclosed";
    fs.writeFileSync(codexPath, corruptToml, "utf8");
    const errSnap = detectMcpAgents(targetB, env).agents.find((a) => a.id === "codex")!;
    expect(errSnap.configError).toMatch(/Malformed TOML/);
    expect(() => installMcpAgentConfig("codex", targetB, env)).toThrow(/Could not parse ~\/\.codex\/config\.toml/);
    expect(fs.readFileSync(codexPath, "utf8")).toBe(corruptToml);
  });

  it("flags stale configs after token rotation, port change, or missing http transport type", () => {
    const { homeDir, env } = makeEnv();

    for (const id of INSTALLABLE_MCP_AGENT_IDS) {
      expect(installMcpAgentConfig(id, targetA, env).action).toBe("added");
    }

    const fresh = detectMcpAgents(targetA, env);
    expect(fresh.agents.every((a) => a.configured && a.upToDate && !a.stale)).toBe(true);

    // Token rotation marks all 5 agents stale.
    const afterRotate = detectMcpAgents(targetB, env);
    expect(afterRotate.agents.every((a) => a.configured && !a.upToDate && a.stale)).toBe(true);

    // Port / URL change marks all 5 stale relative to targetA as well.
    const portChanged = detectMcpAgents(
      { url: "http://127.0.0.1:4722/mcp", token: targetA.token },
      env,
    );
    expect(portChanged.agents.every((a) => a.configured && !a.upToDate && a.stale)).toBe(true);

    // Re-installing updates stale entries and clears stale state.
    for (const id of INSTALLABLE_MCP_AGENT_IDS) {
      expect(installMcpAgentConfig(id, targetB, env).action).toBe("updated");
    }
    const updated = detectMcpAgents(targetB, env);
    expect(updated.agents.every((a) => a.configured && a.upToDate && !a.stale)).toBe(true);

    // Missing `type: "http"` in Claude Code or VS Code is flagged stale and fixed on update.
    const claudePath = path.join(homeDir, ".claude.json");
    fs.writeFileSync(
      claudePath,
      JSON.stringify({
        mcpServers: {
          saphren: { url: targetB.url, headers: { Authorization: `Bearer ${targetB.token}` } },
        },
      }),
      "utf8",
    );
    const missingType = detectMcpAgents(targetB, env).agents.find((a) => a.id === "claude-code")!;
    expect(missingType.configured).toBe(true);
    expect(missingType.upToDate).toBe(false);
    expect(missingType.stale).toBe(true);

    expect(installMcpAgentConfig("claude-code", targetB, env).action).toBe("updated");
    expect(JSON.parse(fs.readFileSync(claudePath, "utf8")).mcpServers.saphren.type).toBe("http");
  });
});
