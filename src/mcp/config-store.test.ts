import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_BIND_PORT, McpConfigStore } from "./index";

describe("McpConfigStore", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeConfigPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "saphren-mcp-config-"));
    tempDirs.push(dir);
    return path.join(dir, "mcp.json");
  }

  it("creates mcp.json with defaults and 0600 permissions on first launch, then reuses it across restarts", () => {
    const configFilePath = makeConfigPath();
    const storeA = new McpConfigStore({ configFilePath });

    const first = storeA.getConfig();
    expect(first.enabled).toBe(true);
    expect(first.port).toBe(DEFAULT_BIND_PORT);
    expect(first.token).toMatch(/^[a-f0-9]{64}$/);
    expect(fs.existsSync(configFilePath)).toBe(true);

    if (process.platform !== "win32") {
      const mode = fs.statSync(configFilePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Reopening from a fresh store instance returns the exact persisted config.
    const storeB = new McpConfigStore({ configFilePath });
    expect(storeB.getConfig()).toEqual(first);
  });

  it("persists enabled toggles and token rotation atomically with 0600 permissions", () => {
    const configFilePath = makeConfigPath();
    const store = new McpConfigStore({ configFilePath });

    const initial = store.getConfig();
    const disabled = store.setEnabled(false);
    expect(disabled).toEqual({ ...initial, enabled: false });

    const rotated = store.regenerateToken();
    expect(rotated.enabled).toBe(false);
    expect(rotated.port).toBe(DEFAULT_BIND_PORT);
    expect(rotated.token).toMatch(/^[a-f0-9]{64}$/);
    expect(rotated.token).not.toBe(initial.token);

    if (process.platform !== "win32") {
      const mode = fs.statSync(configFilePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    const reloaded = new McpConfigStore({ configFilePath }).getConfig();
    expect(reloaded).toEqual(rotated);
  });

  it("backs up corrupt mcp.json and recovers cleanly with fresh defaults", () => {
    const configFilePath = makeConfigPath();
    fs.writeFileSync(configFilePath, "{ not valid json", "utf8");

    const store = new McpConfigStore({ configFilePath });
    const recovered = store.getConfig();
    expect(recovered.enabled).toBe(true);
    expect(recovered.port).toBe(DEFAULT_BIND_PORT);
    expect(recovered.token).toMatch(/^[a-f0-9]{64}$/);
    expect(fs.readFileSync(`${configFilePath}.corrupt`, "utf8")).toBe("{ not valid json");
  });

  it("tightens overly permissive existing mcp.json permissions to 0600 on load", () => {
    if (process.platform === "win32") {
      return;
    }
    const configFilePath = makeConfigPath();
    fs.writeFileSync(
      configFilePath,
      JSON.stringify({ enabled: true, port: 4721, token: "a".repeat(64) }),
      { encoding: "utf8", mode: 0o644 },
    );
    fs.chmodSync(configFilePath, 0o644);

    const store = new McpConfigStore({ configFilePath });
    expect(store.getConfig().token).toBe("a".repeat(64));
    expect(fs.statSync(configFilePath).mode & 0o777).toBe(0o600);
  });
});
