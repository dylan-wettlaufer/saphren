import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4721;

/** Exit codes returned by the `saphren` CLI. */
export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_CONNECTION = 2;
export const EXIT_CONFLICT = 3;

export type CliExitCode =
  | typeof EXIT_OK
  | typeof EXIT_ERROR
  | typeof EXIT_CONNECTION
  | typeof EXIT_CONFLICT;

/** Typed error thrown by the `saphren` CLI with a deterministic process exit code. */
export class CliError extends Error {
  readonly code: string;
  readonly exitCode: CliExitCode;

  constructor(code: string, message: string, exitCode: CliExitCode = EXIT_ERROR) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** Resolved connection coordinates for contacting Saphren's local `/api/v1/*` server. */
export interface CliConnectionConfig {
  readonly baseUrl: string;
  readonly token: string;
  readonly actor: string;
  readonly actorVersion?: string;
}

/** Optional overrides supplied via CLI flags or tests. */
export interface CliConnectionOverrides {
  readonly url?: string;
  readonly token?: string;
  readonly configPath?: string;
  readonly actor?: string;
  readonly actorVersion?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
}

interface PersistedConfigFile {
  readonly port?: unknown;
  readonly token?: unknown;
}

/** Returns the default platform path to Saphren's persisted `mcp.json` config file. */
function getDefaultConfigPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  const fromEnv = env["SAPHREN_CONFIG"]?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  switch (platform) {
    case "darwin":
      return path.join(homeDir, "Library", "Application Support", "saphren", "mcp.json");
    case "win32": {
      const appData = env["APPDATA"]?.trim() || path.join(homeDir, "AppData", "Roaming");
      return path.join(appData, "saphren", "mcp.json");
    }
    default: {
      const xdg = env["XDG_CONFIG_HOME"]?.trim() || path.join(homeDir, ".config");
      return path.join(xdg, "saphren", "mcp.json");
    }
  }
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/api/v1")) {
    return trimmed;
  }
  if (trimmed.endsWith("/mcp")) {
    return `${trimmed.slice(0, -4)}/api/v1`;
  }
  return `${trimmed}/api/v1`;
}

function readConfigFile(configPath: string): { port?: number; token?: string } | null {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw new CliError(
      "ConfigReadError",
      `Could not read Saphren config at ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
      EXIT_CONNECTION,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliError(
      "InvalidConfig",
      `Saphren config at ${configPath} is not valid JSON.`,
      EXIT_CONNECTION,
    );
  }

  if (typeof parsed !== "object" || parsed === null) {
    throw new CliError(
      "InvalidConfig",
      `Saphren config at ${configPath} must be a JSON object.`,
      EXIT_CONNECTION,
    );
  }

  const obj = parsed as PersistedConfigFile;
  const port =
    typeof obj.port === "number" && Number.isInteger(obj.port) && obj.port >= 1 && obj.port <= 65535
      ? obj.port
      : undefined;
  const token = typeof obj.token === "string" && obj.token.trim().length > 0 ? obj.token.trim() : undefined;
  return { port, token };
}

function isLoopbackUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

/**
 * Resolves the local API URL, Bearer token, and actor identity using precedence:
 * CLI flags → environment variables → persisted `<userData>/mcp.json`.
 */
export function resolveConnectionConfig(
  overrides: CliConnectionOverrides = {},
): CliConnectionConfig {
  const env = overrides.env ?? process.env;
  const platform = overrides.platform ?? process.platform;
  const homeDir = overrides.homeDir ?? os.homedir();

  const explicitUrl = overrides.url?.trim() || env["SAPHREN_URL"]?.trim();
  const explicitToken = overrides.token?.trim() || env["SAPHREN_TOKEN"]?.trim();
  const configPath = overrides.configPath?.trim()
    ? path.resolve(overrides.configPath.trim())
    : getDefaultConfigPath(platform, env, homeDir);

  if (explicitUrl && !explicitToken && !isLoopbackUrl(normalizeBaseUrl(explicitUrl))) {
    throw new CliError(
      "UnsafeTokenTarget",
      `Refusing to send the local mcp.json Bearer token to non-loopback URL "${explicitUrl}". Pass --token / SAPHREN_TOKEN explicitly.`,
      EXIT_CONNECTION,
    );
  }

  const fileConfig = !explicitUrl || !explicitToken ? readConfigFile(configPath) : null;
  const port = fileConfig?.port ?? DEFAULT_PORT;
  const baseUrl = explicitUrl
    ? normalizeBaseUrl(explicitUrl)
    : `http://${DEFAULT_HOST}:${port}/api/v1`;
  const token = explicitToken ?? fileConfig?.token;

  if (!token) {
    throw new CliError(
      "MissingToken",
      `Could not find a Saphren Bearer token. Start Saphren once (or pass --token / SAPHREN_TOKEN). Looked in: ${configPath}`,
      EXIT_CONNECTION,
    );
  }

  const actor =
    overrides.actor?.trim() || env["SAPHREN_ACTOR"]?.trim() || "saphren-cli";
  const actorVersion =
    overrides.actorVersion?.trim() || env["SAPHREN_ACTOR_VERSION"]?.trim() || undefined;

  return {
    baseUrl,
    token,
    actor,
    ...(actorVersion ? { actorVersion } : {}),
  };
}
