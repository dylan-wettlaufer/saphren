/**
 * Local Streamable HTTP MCP server module for Saphren.
 *
 * Exposes workspace tools over `@modelcontextprotocol/sdk` and depends only on `src/core`.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CORE_VERSION } from "@core/index";
import {
  DEFAULT_BIND_ADDR,
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  generateMcpToken,
  MCP_PATH,
  McpConfigStore,
  type McpConfig,
  type McpConfigStoreOptions,
} from "./config-store";
import {
  McpPortInUseError,
  SaphrenMcpServer,
  type McpServerStatus,
  type SaphrenMcpServerOptions,
} from "./server";
import {
  registerSaphrenTools,
  type RegisterSaphrenToolsOptions,
  type WorkspaceStateGetter,
} from "./tools";

export {
  DEFAULT_BIND_ADDR,
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  MCP_PATH,
  McpConfigStore,
  McpPortInUseError,
  SaphrenMcpServer,
  generateMcpToken,
  registerSaphrenTools,
  type McpConfig,
  type McpConfigStoreOptions,
  type McpServerStatus,
  type RegisterSaphrenToolsOptions,
  type SaphrenMcpServerOptions,
  type WorkspaceStateGetter,
};

/** Returns the underlying core version coupled to this MCP module. */
export function coreVersion(): string {
  return CORE_VERSION;
}

/**
 * Builds a configured `McpServer` instance for Saphren.
 *
 * When `options` are provided, registers all v0.1 workspace tools on the server.
 */
export function createMcpServer(options?: RegisterSaphrenToolsOptions): McpServer {
  const server = new McpServer({
    name: "saphren",
    version: CORE_VERSION,
  });
  if (options) {
    registerSaphrenTools(server, options);
  }
  return server;
}
