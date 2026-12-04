import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** Default local loopback host for the Saphren MCP server. */
export const DEFAULT_BIND_HOST = "127.0.0.1";

/** Default local TCP port for the Saphren MCP server. */
export const DEFAULT_BIND_PORT = 4721;

/** Default local bind address for the Saphren MCP server. */
export const DEFAULT_BIND_ADDR = `${DEFAULT_BIND_HOST}:${DEFAULT_BIND_PORT}`;

/** HTTP path where the Streamable HTTP MCP endpoint is mounted. */
export const MCP_PATH = "/mcp";

const MCP_FILE_MODE = 0o600;
let configTempCounter = 0;

/** Persisted local MCP server configuration stored in `userData/mcp.json`. */
export interface McpConfig {
  readonly enabled: boolean;
  readonly port: number;
  readonly token: string;
}

/** Configuration options for `McpConfigStore`. */
export interface McpConfigStoreOptions {
  /** Full path to `mcp.json` (e.g. `<userData>/mcp.json`). */
  readonly configFilePath: string;
  /** Optional token generator override for deterministic tests. */
  readonly generateToken?: () => string;
}

/** Generates a cryptographically random 256-bit (64-char hex) Bearer token. */
export function generateMcpToken(): string {
  return randomBytes(32).toString("hex");
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function isValidPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function parseMcpConfigFile(raw: string): McpConfig | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj["enabled"] !== "boolean") {
    return null;
  }
  if (!isValidPort(obj["port"])) {
    return null;
  }
  if (typeof obj["token"] !== "string" || obj["token"].trim().length === 0) {
    return null;
  }

  return {
    enabled: obj["enabled"],
    port: obj["port"],
    token: obj["token"],
  };
}

function writeSecretFileAtomically(targetFilePath: string, content: string): void {
  const parent = path.dirname(targetFilePath);
  const baseName = path.basename(targetFilePath);
  fs.mkdirSync(parent, { recursive: true });

  const pid = process.pid;
  let tmpPath: string;
  let fd: number;

  for (;;) {
    const seq = configTempCounter;
    configTempCounter += 1;
    // Temp file lives in the same directory so rename never crosses devices (EXDEV).
    const candidate = path.join(parent, `${baseName}.tmp-${pid}-${seq}`);
    try {
      fd = fs.openSync(candidate, "wx", MCP_FILE_MODE);
      tmpPath = candidate;
      break;
    } catch (err) {
      if (getErrnoCode(err) === "EEXIST") {
        continue;
      }
      throw err;
    }
  }

  try {
    if (process.platform !== "win32") {
      // Enforce 0600 explicitly regardless of process umask.
      fs.fchmodSync(fd, MCP_FILE_MODE);
    }
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close failure during error cleanup.
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err;
  }

  fs.closeSync(fd);

  try {
    fs.renameSync(tmpPath, targetFilePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err;
  }
}

function enforceOwnerOnlyPermissions(filePath: string): void {
  if (process.platform === "win32") {
    return;
  }
  try {
    const stat = fs.statSync(filePath);
    if ((stat.mode & 0o777) !== MCP_FILE_MODE) {
      fs.chmodSync(filePath, MCP_FILE_MODE);
    }
  } catch {
    // Best-effort permission tightening for pre-existing config files.
  }
}

/**
 * Headless persistence store for `userData/mcp.json`.
 *
 * Persists `{ enabled, port, token }` atomically with owner-only `0600` permissions
 * so connected agents survive app restarts without reconfiguring.
 */
export class McpConfigStore {
  private readonly configFilePath: string;
  private readonly generateTokenFn: () => string;
  private cached: McpConfig | null = null;

  constructor(options: McpConfigStoreOptions) {
    this.configFilePath = options.configFilePath;
    this.generateTokenFn = options.generateToken ?? generateMcpToken;
  }

  /**
   * Returns the persisted MCP config, creating and saving a fresh default config
   * (`enabled: true`, `port: 4721`, random 256-bit hex token) on first launch or
   * after backing up a malformed file.
   */
  getConfig(): McpConfig {
    if (this.cached !== null) {
      return this.cached;
    }

    const loaded = this.loadOrInitialize();
    this.cached = loaded;
    return loaded;
  }

  /** Persists whether the local MCP server should auto-start on launch. */
  setEnabled(enabled: boolean): McpConfig {
    const current = this.getConfig();
    if (current.enabled === enabled) {
      return current;
    }
    const next: McpConfig = { ...current, enabled };
    this.persist(next);
    this.cached = next;
    return next;
  }

  /** Generates a fresh Bearer token, persists it atomically, and returns the updated config. */
  regenerateToken(): McpConfig {
    const current = this.getConfig();
    let nextToken = this.generateTokenFn();
    if (nextToken === current.token) {
      nextToken = generateMcpToken();
    }
    const next: McpConfig = { ...current, token: nextToken };
    this.persist(next);
    this.cached = next;
    return next;
  }

  private loadOrInitialize(): McpConfig {
    let raw: string;
    try {
      raw = fs.readFileSync(this.configFilePath, "utf8");
    } catch (err) {
      if (getErrnoCode(err) === "ENOENT") {
        const initial: McpConfig = {
          enabled: true,
          port: DEFAULT_BIND_PORT,
          token: this.generateTokenFn(),
        };
        this.persist(initial);
        return initial;
      }
      throw err;
    }

    const parsed = parseMcpConfigFile(raw);
    if (parsed !== null) {
      enforceOwnerOnlyPermissions(this.configFilePath);
      return parsed;
    }

    // Preserve malformed config before writing a clean replacement so startup never crashes.
    const corruptBackupPath = `${this.configFilePath}.corrupt`;
    try {
      fs.renameSync(this.configFilePath, corruptBackupPath);
    } catch {
      try {
        fs.copyFileSync(this.configFilePath, corruptBackupPath);
      } catch {
        // Best-effort backup.
      }
    }

    const recovered: McpConfig = {
      enabled: true,
      port: DEFAULT_BIND_PORT,
      token: this.generateTokenFn(),
    };
    this.persist(recovered);
    return recovered;
  }

  private persist(config: McpConfig): void {
    writeSecretFileAtomically(this.configFilePath, `${JSON.stringify(config, null, 2)}\n`);
  }
}
