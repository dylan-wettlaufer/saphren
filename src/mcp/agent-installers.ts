import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeFileAtomically } from "@core/index";
import { formatCodexMcpSnippet, inspectCodexMcpConfig, upsertCodexMcpConfig } from "./codex-toml";

const CONFIG_FILE_MODE = 0o600;

/** Ordered list of MCP client agents supported by Saphren's one-click installers. */
export const INSTALLABLE_MCP_AGENT_IDS = [
  "claude-code",
  "cursor",
  "codex",
  "vscode",
  "antigravity",
] as const;

/** Identifier for a supported installable MCP client agent. */
export type InstallableMcpAgentId = (typeof INSTALLABLE_MCP_AGENT_IDS)[number];

/** Connection coordinates for Saphren's local Streamable HTTP MCP server. */
export interface McpConnectionTarget {
  readonly url: string | null;
  readonly token: string | null;
}

/** Concrete connection coordinates required when writing agent configuration files. */
export interface ResolvedMcpConnectionTarget {
  readonly url: string;
  readonly token: string;
}

/**
 * Injectable filesystem/environment overrides for deterministic unit tests.
 *
 * When `homeDir` is overridden without specifying `pathEnv` or `applicationPaths`,
 * host-global `PATH` and `/Applications` checks are skipped so tests remain isolated.
 */
export interface McpAgentEnvironmentOptions {
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly appDataDir?: string;
  readonly pathEnv?: string;
  readonly applicationPaths?: readonly string[];
}

/** Manual setup snippet metadata generated for an agent. */
export interface McpAgentManualSnippet {
  readonly format: "json" | "toml";
  readonly configPathDisplay: string;
  readonly configSnippet: string;
  readonly cliCommand: string | null;
}

/** Detection and config-sync status for one supported agent. */
interface McpAgentDetectionStatus {
  readonly id: InstallableMcpAgentId;
  readonly name: string;
  readonly installed: boolean;
  readonly configured: boolean;
  readonly upToDate: boolean;
  readonly stale: boolean;
  readonly format: "json" | "toml";
  readonly configPathDisplay: string;
  readonly configError: string | null;
  readonly manual: McpAgentManualSnippet;
}

/** Full agent detection snapshot returned to the main controller and UI. */
export interface McpAgentsDetectionSnapshot {
  readonly url: string | null;
  readonly token: string | null;
  readonly genericJsonConfig: string | null;
  readonly agents: readonly McpAgentDetectionStatus[];
}

/** Result returned by `installMcpAgentConfig`. */
export interface McpAgentInstallOutcome {
  readonly agentId: InstallableMcpAgentId;
  readonly action: "added" | "updated" | "unchanged";
  readonly configPathDisplay: string;
}

interface ResolvedEnvironment {
  readonly homeDir: string;
  readonly platform: NodeJS.Platform;
  readonly appDataDir: string;
  readonly pathDirs: readonly string[];
  readonly applicationPaths: readonly string[];
}

interface AgentPathSpec {
  readonly configPath: string;
  readonly configPathDisplay: string;
  readonly presenceDirs: readonly string[];
  readonly appNames: readonly string[];
  readonly cliCommands: readonly string[];
}

interface JsonAgentDescriptor {
  readonly kind: "json";
  readonly id: Exclude<InstallableMcpAgentId, "codex">;
  readonly name: string;
  readonly rootKey: "mcpServers" | "servers";
  readonly urlKey: "url" | "serverUrl";
  readonly includeTypeHttp: boolean;
  readonly hasClaudeCli: boolean;
}

interface CodexAgentDescriptor {
  readonly kind: "toml";
  readonly id: "codex";
  readonly name: string;
}

type AgentDescriptor = JsonAgentDescriptor | CodexAgentDescriptor;

const AGENT_DESCRIPTORS: readonly AgentDescriptor[] = [
  {
    kind: "json",
    id: "claude-code",
    name: "Claude Code",
    rootKey: "mcpServers",
    urlKey: "url",
    includeTypeHttp: true,
    hasClaudeCli: true,
  },
  {
    kind: "json",
    id: "cursor",
    name: "Cursor",
    rootKey: "mcpServers",
    urlKey: "url",
    includeTypeHttp: false,
    hasClaudeCli: false,
  },
  {
    kind: "toml",
    id: "codex",
    name: "Codex",
  },
  {
    kind: "json",
    id: "vscode",
    name: "VS Code",
    rootKey: "servers",
    urlKey: "url",
    includeTypeHttp: true,
    hasClaudeCli: false,
  },
  {
    kind: "json",
    id: "antigravity",
    name: "Antigravity",
    rootKey: "mcpServers",
    urlKey: "serverUrl",
    includeTypeHttp: false,
    hasClaudeCli: false,
  },
];

const AGENT_BY_ID = new Map<InstallableMcpAgentId, AgentDescriptor>(
  AGENT_DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor]),
);

/** Returns true when `value` is one of Saphren's allowlisted installable agent IDs. */
export function isInstallableMcpAgentId(value: unknown): value is InstallableMcpAgentId {
  return typeof value === "string" && AGENT_BY_ID.has(value as InstallableMcpAgentId);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveEnvironment(options?: McpAgentEnvironmentOptions): ResolvedEnvironment {
  const homeDir = options?.homeDir ?? os.homedir();
  const platform = options?.platform ?? process.platform;
  const isolatedTestEnv = options?.homeDir !== undefined;
  const appDataDir =
    options?.appDataDir ??
    (isolatedTestEnv ? path.join(homeDir, "AppData", "Roaming") : (process.env["APPDATA"] ?? ""));
  const rawPathEnv =
    options?.pathEnv ?? (isolatedTestEnv ? "" : (process.env["PATH"] ?? ""));
  const pathDirs = rawPathEnv
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const applicationPaths =
    options?.applicationPaths ??
    (isolatedTestEnv || platform !== "darwin"
      ? []
      : ["/Applications", path.join(homeDir, "Applications")]);

  return {
    homeDir,
    platform,
    appDataDir,
    pathDirs,
    applicationPaths,
  };
}

function resolveAllowlistedAgentPaths(
  agentId: InstallableMcpAgentId,
  env: ResolvedEnvironment,
): AgentPathSpec {
  switch (agentId) {
    case "claude-code":
      return {
        configPath: path.join(env.homeDir, ".claude.json"),
        configPathDisplay: "~/.claude.json",
        presenceDirs: [path.join(env.homeDir, ".claude")],
        appNames: [],
        cliCommands: ["claude"],
      };
    case "cursor":
      return {
        configPath: path.join(env.homeDir, ".cursor", "mcp.json"),
        configPathDisplay: "~/.cursor/mcp.json",
        presenceDirs: [path.join(env.homeDir, ".cursor")],
        appNames: ["Cursor.app"],
        cliCommands: ["cursor"],
      };
    case "codex":
      return {
        configPath: path.join(env.homeDir, ".codex", "config.toml"),
        configPathDisplay: "~/.codex/config.toml",
        presenceDirs: [path.join(env.homeDir, ".codex")],
        appNames: [],
        cliCommands: ["codex"],
      };
    case "vscode": {
      if (env.platform === "darwin") {
        const userDir = path.join(env.homeDir, "Library", "Application Support", "Code", "User");
        return {
          configPath: path.join(userDir, "mcp.json"),
          configPathDisplay: "~/Library/Application Support/Code/User/mcp.json",
          presenceDirs: [path.dirname(userDir), path.join(env.homeDir, ".vscode")],
          appNames: ["Visual Studio Code.app"],
          cliCommands: ["code"],
        };
      }
      if (env.platform === "win32") {
        const base = env.appDataDir || path.join(env.homeDir, "AppData", "Roaming");
        const userDir = path.join(base, "Code", "User");
        return {
          configPath: path.join(userDir, "mcp.json"),
          configPathDisplay: "%APPDATA%/Code/User/mcp.json",
          presenceDirs: [path.dirname(userDir), path.join(env.homeDir, ".vscode")],
          appNames: [],
          cliCommands: ["code.cmd", "code.exe", "code"],
        };
      }
      const userDir = path.join(env.homeDir, ".config", "Code", "User");
      return {
        configPath: path.join(userDir, "mcp.json"),
        configPathDisplay: "~/.config/Code/User/mcp.json",
        presenceDirs: [path.dirname(userDir), path.join(env.homeDir, ".vscode")],
        appNames: [],
        cliCommands: ["code"],
      };
    }
    case "antigravity": {
      const configDir = path.join(env.homeDir, ".gemini", "config");
      return {
        configPath: path.join(configDir, "mcp_config.json"),
        configPathDisplay: "~/.gemini/config/mcp_config.json",
        presenceDirs: [
          configDir,
          path.join(env.homeDir, ".gemini", "antigravity"),
          path.join(env.homeDir, ".gemini", "antigravity-cli"),
        ],
        appNames: ["Antigravity.app"],
        cliCommands: ["agy", "antigravity"],
      };
    }
  }
}

function fileOrDirExists(targetPath: string): boolean {
  try {
    fs.statSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function hasExecutableInPath(commands: readonly string[], pathDirs: readonly string[], platform: NodeJS.Platform): boolean {
  if (commands.length === 0 || pathDirs.length === 0) {
    return false;
  }
  for (const dir of pathDirs) {
    for (const command of commands) {
      const candidate = path.join(dir, command);
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) {
          continue;
        }
        if (platform !== "win32") {
          fs.accessSync(candidate, fs.constants.X_OK);
        }
        return true;
      } catch {
        // Continue scanning PATH candidates.
      }
    }
  }
  return false;
}

function detectAgentInstalled(pathSpec: AgentPathSpec, env: ResolvedEnvironment): boolean {
  if (fileOrDirExists(pathSpec.configPath)) {
    return true;
  }
  if (pathSpec.presenceDirs.some((dir) => fileOrDirExists(dir))) {
    return true;
  }
  for (const appRoot of env.applicationPaths) {
    for (const appName of pathSpec.appNames) {
      if (fileOrDirExists(path.join(appRoot, appName))) {
        return true;
      }
    }
  }
  return hasExecutableInPath(pathSpec.cliCommands, env.pathDirs, env.platform);
}

function readExistingFile(filePath: string): { readonly exists: boolean; readonly content: string | null; readonly error: string | null } {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    return { exists: true, content, error: null };
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") {
      return { exists: false, content: null, error: null };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return { exists: true, content: null, error: detail };
  }
}

function extractBearerHeader(headers: unknown): string | null {
  if (!isPlainObject(headers)) {
    return null;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "authorization" && typeof value === "string") {
      return value;
    }
  }
  return null;
}

function buildJsonServerEntry(
  descriptor: JsonAgentDescriptor,
  url: string,
  token: string,
): Record<string, unknown> {
  const entry: Record<string, unknown> = {};
  if (descriptor.includeTypeHttp) {
    entry["type"] = "http";
  }
  entry[descriptor.urlKey] = url;
  entry["headers"] = {
    Authorization: `Bearer ${token}`,
  };
  return entry;
}

function parseJsonConfigObject(
  raw: string | null,
  displayPath: string,
  rootKey: "mcpServers" | "servers",
): { readonly root: Record<string, unknown> } | { readonly error: string } {
  if (raw === null || raw.trim().length === 0) {
    return { root: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      error: `Could not parse ${displayPath} (${detail}). Fix the JSON syntax or update it manually.`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      error: `${displayPath} must contain a top-level JSON object before Saphren can update it safely.`,
    };
  }

  const section = parsed[rootKey];
  if (section !== undefined && !isPlainObject(section)) {
    return {
      error: `Expected "${rootKey}" in ${displayPath} to be a JSON object.`,
    };
  }

  return { root: parsed };
}

function inspectJsonAgentConfig(
  descriptor: JsonAgentDescriptor,
  pathSpec: AgentPathSpec,
  target: McpConnectionTarget,
): {
  readonly installedFromFile: boolean;
  readonly configured: boolean;
  readonly upToDate: boolean;
  readonly stale: boolean;
  readonly configError: string | null;
} {
  const existing = readExistingFile(pathSpec.configPath);
  if (!existing.exists) {
    return {
      installedFromFile: false,
      configured: false,
      upToDate: false,
      stale: false,
      configError: null,
    };
  }
  if (existing.error !== null) {
    return {
      installedFromFile: true,
      configured: false,
      upToDate: false,
      stale: false,
      configError: `Could not read ${pathSpec.configPathDisplay}: ${existing.error}`,
    };
  }

  const parsed = parseJsonConfigObject(existing.content, pathSpec.configPathDisplay, descriptor.rootKey);
  if ("error" in parsed) {
    return {
      installedFromFile: true,
      configured: false,
      upToDate: false,
      stale: false,
      configError: parsed.error,
    };
  }

  const servers = parsed.root[descriptor.rootKey];
  if (!isPlainObject(servers) || !Object.prototype.hasOwnProperty.call(servers, "saphren")) {
    return {
      installedFromFile: true,
      configured: false,
      upToDate: false,
      stale: false,
      configError: null,
    };
  }

  const entry = servers["saphren"];
  if (!isPlainObject(entry)) {
    return {
      installedFromFile: true,
      configured: true,
      upToDate: false,
      stale: true,
      configError: null,
    };
  }

  if (target.url === null || target.token === null) {
    return {
      installedFromFile: true,
      configured: true,
      upToDate: false,
      stale: false,
      configError: null,
    };
  }

  const expectedAuth = `Bearer ${target.token}`;
  const typeMatches = !descriptor.includeTypeHttp || entry["type"] === "http";
  const urlMatches =
    entry[descriptor.urlKey] === target.url ||
    (descriptor.id === "antigravity" && entry["url"] === target.url);
  const authMatches = extractBearerHeader(entry["headers"]) === expectedAuth;
  const upToDate = typeMatches && urlMatches && authMatches;

  return {
    installedFromFile: true,
    configured: true,
    upToDate,
    stale: !upToDate,
    configError: null,
  };
}

function inspectCodexAgentConfig(
  pathSpec: AgentPathSpec,
  target: McpConnectionTarget,
): {
  readonly installedFromFile: boolean;
  readonly configured: boolean;
  readonly upToDate: boolean;
  readonly stale: boolean;
  readonly configError: string | null;
} {
  const existing = readExistingFile(pathSpec.configPath);
  if (!existing.exists) {
    return {
      installedFromFile: false,
      configured: false,
      upToDate: false,
      stale: false,
      configError: null,
    };
  }
  if (existing.error !== null) {
    return {
      installedFromFile: true,
      configured: false,
      upToDate: false,
      stale: false,
      configError: `Could not read ${pathSpec.configPathDisplay}: ${existing.error}`,
    };
  }

  const inspected = inspectCodexMcpConfig(existing.content);
  if (inspected.error !== null) {
    return {
      installedFromFile: true,
      configured: false,
      upToDate: false,
      stale: false,
      configError: `Could not parse ${pathSpec.configPathDisplay}: ${inspected.error}`,
    };
  }

  if (!inspected.configured) {
    return {
      installedFromFile: true,
      configured: false,
      upToDate: false,
      stale: false,
      configError: null,
    };
  }

  if (target.url === null || target.token === null) {
    return {
      installedFromFile: true,
      configured: true,
      upToDate: false,
      stale: false,
      configError: null,
    };
  }

  const expectedAuth = `Bearer ${target.token}`;
  const upToDate = inspected.url === target.url && inspected.authorization === expectedAuth;

  return {
    installedFromFile: true,
    configured: true,
    upToDate,
    stale: !upToDate,
    configError: null,
  };
}

/** Builds the generic Streamable HTTP MCP JSON snippet for unsupported/custom clients. */
export function buildGenericMcpJsonConfig(target: McpConnectionTarget): string | null {
  if (!target.url || !target.token) {
    return null;
  }
  return JSON.stringify(
    {
      mcpServers: {
        saphren: {
          type: "http",
          url: target.url,
          headers: {
            Authorization: `Bearer ${target.token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

/** Generates the manual config snippet (and optional CLI command) for one agent. */
export function buildAgentManualSnippet(
  agentId: InstallableMcpAgentId,
  target: McpConnectionTarget,
  options?: McpAgentEnvironmentOptions,
): McpAgentManualSnippet {
  const descriptor = AGENT_BY_ID.get(agentId);
  if (!descriptor) {
    throw new Error(`Unsupported MCP agent: ${String(agentId)}`);
  }

  const env = resolveEnvironment(options);
  const pathSpec = resolveAllowlistedAgentPaths(agentId, env);
  const snippetUrl = target.url ?? "http://127.0.0.1:4721/mcp";
  const snippetToken = target.token ?? "<SAPHREN_MCP_TOKEN>";

  if (descriptor.kind === "toml") {
    return {
      format: "toml",
      configPathDisplay: pathSpec.configPathDisplay,
      configSnippet: formatCodexMcpSnippet({ url: snippetUrl, token: snippetToken }),
      cliCommand: null,
    };
  }

  const snippetObject = {
    [descriptor.rootKey]: {
      saphren: buildJsonServerEntry(descriptor, snippetUrl, snippetToken),
    },
  };

  return {
    format: "json",
    configPathDisplay: pathSpec.configPathDisplay,
    configSnippet: JSON.stringify(snippetObject, null, 2),
    cliCommand: descriptor.hasClaudeCli
      ? `claude mcp add --transport http saphren ${snippetUrl} --header "Authorization: Bearer ${snippetToken}"`
      : null,
  };
}

/**
 * Inspects allowlisted local agent configuration paths and installation signals
 * to report current configured/installed/stale status for every supported agent.
 */
export function detectMcpAgents(
  target: McpConnectionTarget,
  options?: McpAgentEnvironmentOptions,
): McpAgentsDetectionSnapshot {
  const env = resolveEnvironment(options);

  const agents: McpAgentDetectionStatus[] = AGENT_DESCRIPTORS.map((descriptor) => {
    const pathSpec = resolveAllowlistedAgentPaths(descriptor.id, env);
    const inspected =
      descriptor.kind === "toml"
        ? inspectCodexAgentConfig(pathSpec, target)
        : inspectJsonAgentConfig(descriptor, pathSpec, target);
    const installed = inspected.installedFromFile || detectAgentInstalled(pathSpec, env);

    return {
      id: descriptor.id,
      name: descriptor.name,
      installed,
      configured: inspected.configured,
      upToDate: inspected.upToDate,
      stale: inspected.stale,
      format: descriptor.kind === "toml" ? "toml" : "json",
      configPathDisplay: pathSpec.configPathDisplay,
      configError: inspected.configError,
      manual: buildAgentManualSnippet(descriptor.id, target, options),
    };
  });

  return {
    url: target.url,
    token: target.token,
    genericJsonConfig: buildGenericMcpJsonConfig(target),
    agents,
  };
}

/**
 * Atomically installs or updates Saphren's MCP server configuration for one allowlisted
 * agent, preserving existing settings, comments (TOML), and sibling MCP servers.
 */
export function installMcpAgentConfig(
  agentId: InstallableMcpAgentId,
  target: ResolvedMcpConnectionTarget,
  options?: McpAgentEnvironmentOptions,
): McpAgentInstallOutcome {
  if (!isInstallableMcpAgentId(agentId)) {
    throw new Error(`Unsupported MCP agent: ${String(agentId)}`);
  }
  if (target.url.trim().length === 0 || target.token.trim().length === 0) {
    throw new Error("MCP server URL and Bearer token are required to install agent config.");
  }

  const descriptor = AGENT_BY_ID.get(agentId)!;
  const env = resolveEnvironment(options);
  const pathSpec = resolveAllowlistedAgentPaths(agentId, env);

  if (descriptor.kind === "toml") {
    const inspected = inspectCodexAgentConfig(pathSpec, target);
    if (inspected.configError !== null) {
      throw new Error(inspected.configError);
    }
    if (inspected.configured && inspected.upToDate) {
      return {
        agentId,
        action: "unchanged",
        configPathDisplay: pathSpec.configPathDisplay,
      };
    }

    const existing = readExistingFile(pathSpec.configPath);
    if (existing.error !== null) {
      throw new Error(`Could not read ${pathSpec.configPathDisplay}: ${existing.error}`);
    }

    const nextToml = upsertCodexMcpConfig(existing.content, {
      url: target.url,
      token: target.token,
    });
    writeFileAtomically(pathSpec.configPath, nextToml, { mode: CONFIG_FILE_MODE });

    return {
      agentId,
      action: inspected.configured ? "updated" : "added",
      configPathDisplay: pathSpec.configPathDisplay,
    };
  }

  const inspected = inspectJsonAgentConfig(descriptor, pathSpec, target);
  if (inspected.configError !== null) {
    throw new Error(inspected.configError);
  }
  if (inspected.configured && inspected.upToDate) {
    return {
      agentId,
      action: "unchanged",
      configPathDisplay: pathSpec.configPathDisplay,
    };
  }

  const existing = readExistingFile(pathSpec.configPath);
  if (existing.error !== null) {
    throw new Error(`Could not read ${pathSpec.configPathDisplay}: ${existing.error}`);
  }

  const parsed = parseJsonConfigObject(existing.content, pathSpec.configPathDisplay, descriptor.rootKey);
  if ("error" in parsed) {
    throw new Error(parsed.error);
  }

  const existingServers = isPlainObject(parsed.root[descriptor.rootKey])
    ? (parsed.root[descriptor.rootKey] as Record<string, unknown>)
    : {};

  const nextRoot: Record<string, unknown> = {
    ...parsed.root,
    [descriptor.rootKey]: {
      ...existingServers,
      saphren: buildJsonServerEntry(descriptor, target.url, target.token),
    },
  };

  writeFileAtomically(pathSpec.configPath, `${JSON.stringify(nextRoot, null, 2)}\n`, {
    mode: CONFIG_FILE_MODE,
  });

  return {
    agentId,
    action: inspected.configured ? "updated" : "added",
    configPathDisplay: pathSpec.configPathDisplay,
  };
}
