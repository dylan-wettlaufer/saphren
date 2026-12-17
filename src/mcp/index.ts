/**
 * Local Streamable HTTP MCP server module for Saphren.
 *
 * Exposes workspace tools over `@modelcontextprotocol/sdk` and depends only on `src/core`.
 */

import {
  buildAgentManualSnippet,
  buildGenericMcpJsonConfig,
  detectMcpAgents,
  INSTALLABLE_MCP_AGENT_IDS,
  installMcpAgentConfig,
  isInstallableMcpAgentId,
  type InstallableMcpAgentId,
  type McpAgentEnvironmentOptions,
} from "./agent-installers";
import {
  BoardConversionError,
  type BoardConversionResult,
  type BoardConverter,
} from "./board-converter";
import {
  DEFAULT_BIND_ADDR,
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  generateMcpToken,
  MCP_PATH,
  McpConfigStore,
} from "./config-store";
import {
  McpPortInUseError,
  SaphrenMcpServer,
  type McpServerStatus,
  type SaphrenMcpServerOptions,
} from "./server";
import type { McpMutationExecutor } from "./tools";

export {
  BoardConversionError,
  DEFAULT_BIND_ADDR,
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  INSTALLABLE_MCP_AGENT_IDS,
  MCP_PATH,
  McpConfigStore,
  McpPortInUseError,
  SaphrenMcpServer,
  buildAgentManualSnippet,
  buildGenericMcpJsonConfig,
  detectMcpAgents,
  generateMcpToken,
  installMcpAgentConfig,
  isInstallableMcpAgentId,
  type BoardConversionResult,
  type BoardConverter,
  type InstallableMcpAgentId,
  type McpAgentEnvironmentOptions,
  type McpMutationExecutor,
  type McpServerStatus,
  type SaphrenMcpServerOptions,
};
