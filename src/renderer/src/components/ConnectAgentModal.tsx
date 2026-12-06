import { useEffect, useMemo, useRef, useState } from "react";
import type {
  McpAgentId,
  McpAgentStatus,
  McpAgentsSnapshot,
  McpInstallableAgentId,
  McpStatus,
} from "@shared/ipc";
import type { InstallMcpAgentOutcome } from "../hooks/useWorkspace";
import { AgentLogo } from "./AgentLogos";

interface ConnectAgentModalProps {
  mcpStatus: McpStatus;
  mcpBusy: boolean;
  mcpAgents: McpAgentsSnapshot | null;
  mcpAgentsLoading: boolean;
  installingAgentId: McpInstallableAgentId | null;
  workspaceFiles: readonly string[];
  onToggleMcp: () => Promise<void>;
  onRetryMcp: () => Promise<void>;
  onRegenerateMcpToken: () => Promise<void>;
  onRefreshAgents: () => Promise<void>;
  onInstallAgent: (agentId: McpInstallableAgentId) => Promise<InstallMcpAgentOutcome>;
  onClose: () => void;
}

interface RailFallbackMeta {
  readonly id: McpInstallableAgentId;
  readonly name: string;
}

const CORE_WAVE_AGENTS: readonly RailFallbackMeta[] = [
  { id: "claude-code", name: "Claude Code" },
  { id: "cursor", name: "Cursor" },
  { id: "codex", name: "Codex" },
  { id: "vscode", name: "VS Code" },
  { id: "antigravity", name: "Antigravity" },
];

function CopyIcon({ copied }: { copied: boolean }) {
  if (copied) {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className="shrink-0 text-diff-add"
        aria-hidden="true"
      >
        <path
          d="M3.5 8.5 6.5 11.5 12.5 4.5"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      className="shrink-0 text-text-muted transition-colors duration-150 group-hover:text-text-secondary"
      aria-hidden="true"
    >
      <rect
        x="5.5"
        y="5.5"
        width="8"
        height="8"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

function StepBadge({
  step,
  state,
}: {
  step: 1 | 2 | 3;
  state: "complete" | "warning" | "default";
}) {
  if (state === "complete") {
    return (
      <span className="flex size-5.5 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3.5 8.5 6.5 11.5 12.5 4.5"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  return (
    <span
      className={
        state === "warning"
          ? "flex size-5.5 shrink-0 items-center justify-center rounded-full bg-conflict text-[12px] font-semibold text-accent-ink"
          : "flex size-5.5 shrink-0 items-center justify-center rounded-full bg-text-secondary text-[12px] font-semibold text-surface"
      }
    >
      {step}
    </span>
  );
}

function pickInitialAgentId(snapshot: McpAgentsSnapshot | null): McpAgentId {
  if (!snapshot) {
    return "claude-code";
  }
  const stale = snapshot.agents.find((agent) => agent.stale || agent.configError);
  if (stale) {
    return stale.id;
  }
  const configured = snapshot.agents.find((agent) => agent.configured);
  if (configured) {
    return configured.id;
  }
  const installed = snapshot.agents.find((agent) => agent.installed);
  return installed?.id ?? "claude-code";
}

function maskToken(token: string): string {
  if (token.length <= 12) {
    return "•".repeat(token.length);
  }
  return `${token.slice(0, 6)}••••••••••••••••${token.slice(-6)}`;
}

export function ConnectAgentModal({
  mcpStatus,
  mcpBusy,
  mcpAgents,
  mcpAgentsLoading,
  installingAgentId,
  workspaceFiles,
  onToggleMcp,
  onRetryMcp,
  onRegenerateMcpToken,
  onRefreshAgents,
  onInstallAgent,
  onClose,
}: ConnectAgentModalProps) {
  const [userSelectedAgentId, setUserSelectedAgentId] = useState<McpAgentId | null>(null);
  const selectedAgentId: McpAgentId = userSelectedAgentId ?? pickInitialAgentId(mcpAgents);
  const [manualExpanded, setManualExpanded] = useState(false);
  const [showOtherToken, setShowOtherToken] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [tokenRotatedNotice, setTokenRotatedNotice] = useState(false);
  const [installNotice, setInstallNotice] = useState<{
    readonly agentId: McpInstallableAgentId;
    readonly message: string;
  } | null>(null);
  const [installError, setInstallError] = useState<{
    readonly agentId: McpInstallableAgentId;
    readonly message: string;
  } | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const tokenNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void onRefreshAgents();
  }, [onRefreshAgents]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (tokenNoticeTimerRef.current !== null) {
        window.clearTimeout(tokenNoticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const copyValue = (key: string, value: string) => {
    setCopyError(null);
    if (!navigator.clipboard?.writeText) {
      setCopyError("Could not copy to clipboard: clipboard API is unavailable.");
      return;
    }
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopiedKey(key);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedKey((current) => (current === key ? null : current));
        }, 1500);
      })
      .catch((err: unknown) => {
        setCopiedKey((current) => (current === key ? null : current));
        const detail = err instanceof Error && err.message ? `: ${err.message}` : "";
        setCopyError(`Could not copy to clipboard${detail}.`);
      });
  };

  const agentsById = useMemo(() => {
    const map = new Map<McpInstallableAgentId, McpAgentStatus>();
    if (mcpAgents) {
      for (const agent of mcpAgents.agents) {
        map.set(agent.id, agent);
      }
    }
    return map;
  }, [mcpAgents]);

  const selectedInstallableAgent =
    selectedAgentId === "other" ? null : (agentsById.get(selectedAgentId) ?? null);
  const selectedFallbackName =
    selectedAgentId === "other"
      ? "Other agents"
      : (CORE_WAVE_AGENTS.find((a) => a.id === selectedAgentId)?.name ?? "Agent");
  const selectedAgentName = selectedInstallableAgent?.name ?? selectedFallbackName;

  const sampleFile = workspaceFiles[0] ?? "notes.md";
  const examplePrompts = useMemo(
    () => [
      {
        id: "prompt-list",
        prompt: "List the Markdown files in my Saphren workspace",
      },
      {
        id: "prompt-summary",
        prompt: `Read ${sampleFile} in Saphren and summarize the key points`,
      },
      {
        id: "prompt-edit",
        prompt: `Propose an edit to tighten the intro of ${sampleFile} in Saphren`,
      },
    ],
    [sampleFile],
  );

  const handleRegenerateToken = async () => {
    setUserSelectedAgentId(selectedAgentId);
    setInstallNotice(null);
    setInstallError(null);
    await onRegenerateMcpToken();
    setTokenRotatedNotice(true);
    if (tokenNoticeTimerRef.current !== null) {
      window.clearTimeout(tokenNoticeTimerRef.current);
    }
    tokenNoticeTimerRef.current = window.setTimeout(() => {
      setTokenRotatedNotice(false);
    }, 2500);
  };

  const handleInstallClick = async (agent: McpAgentStatus) => {
    setUserSelectedAgentId(agent.id);
    setInstallNotice(null);
    setInstallError(null);
    const outcome = await onInstallAgent(agent.id);
    if (!outcome.ok) {
      setInstallError({ agentId: agent.id, message: outcome.error });
      return;
    }

    const actionMessage =
      outcome.result.action === "added"
        ? `Added to ${outcome.result.configPathDisplay}`
        : outcome.result.action === "updated"
          ? `Updated ${outcome.result.configPathDisplay}`
          : "Already up to date";
    setInstallNotice({ agentId: agent.id, message: actionMessage });
  };

  const activeEndpointUrl =
    mcpStatus.url ?? mcpAgents?.url ?? `http://127.0.0.1:${mcpStatus.configuredPort}/mcp`;
  const activeBearerToken = mcpStatus.token ?? mcpAgents?.token ?? null;
  const connectionReady = Boolean(mcpAgents?.url && mcpAgents?.token);

  const step1State: "complete" | "warning" | "default" = mcpStatus.running
    ? "complete"
    : mcpStatus.error
      ? "warning"
      : "default";

  const step2State: "complete" | "warning" | "default" = selectedInstallableAgent
    ? selectedInstallableAgent.configError || selectedInstallableAgent.stale
      ? "warning"
      : selectedInstallableAgent.upToDate
        ? "complete"
        : "default"
    : "default";

  const visibleInstallNotice =
    installNotice && installNotice.agentId === selectedAgentId ? installNotice.message : null;
  const visibleInstallError =
    installError && installError.agentId === selectedAgentId ? installError.message : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-agent-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim p-4"
    >
      <div className="flex max-h-[86vh] w-full max-w-[780px] flex-col overflow-hidden rounded-xl border border-border-control bg-surface-elevated shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-white/[0.08] px-5 py-3.5">
          <h2 id="connect-agent-title" className="text-[16px]/6 font-medium text-text-primary">
            Connect your agent
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Connect your agent modal"
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-150 hover:bg-white/[0.07] hover:text-text-primary"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M4 4l8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        {/* Body: Left agent rail + Right 3-step setup */}
        <div className="flex min-h-0 grow flex-col sm:flex-row">
          {/* Left agent rail */}
          <nav
            aria-label="Supported agents"
            className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-white/[0.08] p-2.5 sm:w-48 sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0"
          >
            {CORE_WAVE_AGENTS.map((meta) => {
              const agent = agentsById.get(meta.id);
              const isSelected = selectedAgentId === meta.id;

              let indicatorClass: string | null = null;
              let indicatorTitle = "";
              if (agent?.configError) {
                indicatorClass = "bg-conflict";
                indicatorTitle = "Config file needs attention";
              } else if (agent?.stale) {
                indicatorClass = "bg-conflict";
                indicatorTitle = "Config needs update";
              } else if (agent?.upToDate) {
                indicatorClass = "bg-diff-add";
                indicatorTitle = "Configured";
              } else if (agent?.installed) {
                indicatorClass = "bg-white/30";
                indicatorTitle = "Installed";
              }

              return (
                <button
                  key={meta.id}
                  type="button"
                  onClick={() => {
                    setUserSelectedAgentId(meta.id);
                    setInstallNotice(null);
                    setInstallError(null);
                  }}
                  aria-current={isSelected ? "page" : undefined}
                  className={
                    isSelected
                      ? "flex h-9 shrink-0 items-center gap-2.5 rounded-lg bg-white/[0.07] px-2.5 text-left text-[13.5px]/5 font-medium text-text-primary"
                      : "flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px]/5 text-text-secondary transition-colors duration-150 hover:bg-white/[0.04] hover:text-text-primary"
                  }
                >
                  <span
                    className={
                      isSelected
                        ? "flex size-4.5 shrink-0 items-center justify-center text-text-primary"
                        : "flex size-4.5 shrink-0 items-center justify-center text-text-muted"
                    }
                  >
                    <AgentLogo agentId={meta.id} size={16} />
                  </span>
                  <span className="min-w-0 grow truncate">{agent?.name ?? meta.name}</span>
                  {indicatorClass && (
                    <span
                      title={indicatorTitle}
                      aria-label={indicatorTitle}
                      className={`size-1.5 shrink-0 rounded-full ${indicatorClass}`}
                    />
                  )}
                </button>
              );
            })}

            <div className="my-1.5 hidden border-t border-white/[0.08] sm:block" />

            <button
              type="button"
              onClick={() => {
                setUserSelectedAgentId("other");
                setInstallNotice(null);
                setInstallError(null);
              }}
              aria-current={selectedAgentId === "other" ? "page" : undefined}
              className={
                selectedAgentId === "other"
                  ? "flex h-9 shrink-0 items-center gap-2.5 rounded-lg bg-white/[0.07] px-2.5 text-left text-[13.5px]/5 font-medium text-text-primary"
                  : "flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px]/5 text-text-secondary transition-colors duration-150 hover:bg-white/[0.04] hover:text-text-primary"
              }
            >
              <span
                className={
                  selectedAgentId === "other"
                    ? "flex size-4.5 shrink-0 items-center justify-center text-text-primary"
                    : "flex size-4.5 shrink-0 items-center justify-center text-text-muted"
                }
              >
                <AgentLogo agentId="other" size={16} />
              </span>
              <span className="min-w-0 grow truncate">Other agents</span>
            </button>
          </nav>

          {/* Right 3-step pane */}
          <div className="min-h-0 min-w-0 grow space-y-6 overflow-y-auto px-6 py-5">
            {/* Step 1: Server status */}
            <section aria-labelledby="mcp-step-1-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <StepBadge step={1} state={step1State} />
                  <h3 id="mcp-step-1-title" className="text-[14px]/5 font-medium text-text-primary">
                    {mcpStatus.running
                      ? "Saphren MCP server running"
                      : mcpStatus.error
                        ? "Start Saphren MCP server"
                        : "Saphren MCP server stopped"}
                  </h3>
                </div>

                {mcpStatus.running && mcpStatus.url && (
                  <div className="flex items-center gap-3 text-xs/4 text-text-muted">
                    <button
                      type="button"
                      onClick={() => copyValue("step1-url", mcpStatus.url!)}
                      title="Copy MCP endpoint URL"
                      className="font-mono text-[11.5px]/4 text-text-secondary transition-colors duration-150 hover:text-text-primary"
                    >
                      {copiedKey === "step1-url"
                        ? "Copied URL"
                        : `127.0.0.1:${mcpStatus.port ?? mcpStatus.configuredPort}`}
                    </button>
                    <button
                      type="button"
                      disabled={mcpBusy}
                      onClick={() => void handleRegenerateToken()}
                      className="transition-colors duration-150 hover:text-text-primary disabled:opacity-50"
                    >
                      Regenerate token
                    </button>
                    <button
                      type="button"
                      disabled={mcpBusy}
                      onClick={() => void onToggleMcp()}
                      className="transition-colors duration-150 hover:text-text-primary disabled:opacity-50"
                    >
                      {mcpBusy ? "Working…" : "Stop"}
                    </button>
                  </div>
                )}
              </div>

              {mcpStatus.running && (
                <div className="mt-1 pl-8 text-xs/4 text-text-muted">
                  {mcpStatus.connectedClients}{" "}
                  {mcpStatus.connectedClients === 1 ? "client" : "clients"} connected
                  {tokenRotatedNotice && (
                    <span className="ml-2 text-conflict-title">
                      Token rotated — update configured agents below.
                    </span>
                  )}
                </div>
              )}

              {!mcpStatus.running && mcpStatus.error && (
                <div className="mt-3 rounded-[10px] border border-conflict/25 bg-conflict-bg px-4 py-3">
                  <p className="text-xs/4.5 text-conflict-text">{mcpStatus.error.message}</p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={mcpBusy}
                      onClick={() => void onRetryMcp()}
                      className="h-7.5 rounded-[7px] border border-white/[0.14] bg-white/[0.08] px-3 text-xs/4 font-medium text-text-primary transition-colors duration-150 hover:bg-white/[0.14] disabled:opacity-50"
                    >
                      {mcpBusy ? "Retrying…" : "Retry"}
                    </button>
                    <button
                      type="button"
                      disabled={mcpBusy}
                      onClick={() => void handleRegenerateToken()}
                      className="text-xs/4 text-text-secondary transition-colors duration-150 hover:text-text-primary disabled:opacity-50"
                    >
                      Regenerate token
                    </button>
                  </div>
                </div>
              )}

              {!mcpStatus.running && !mcpStatus.error && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-white/[0.055] px-4 py-3">
                  <span className="text-[13px]/5 text-text-secondary">
                    Start local server on{" "}
                    <code className="font-mono text-xs text-text-primary">
                      127.0.0.1:{mcpStatus.configuredPort}
                    </code>
                  </span>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      disabled={mcpBusy}
                      onClick={() => void handleRegenerateToken()}
                      className="text-xs/4 text-text-muted transition-colors duration-150 hover:text-text-primary disabled:opacity-50"
                    >
                      Regenerate token
                    </button>
                    <button
                      type="button"
                      disabled={mcpBusy}
                      onClick={() => void onToggleMcp()}
                      className="h-8 rounded-[7px] border border-white/[0.12] bg-white/[0.08] px-3 text-[13px]/4 font-medium text-text-primary transition-colors duration-150 hover:bg-white/[0.14] disabled:opacity-50"
                    >
                      {mcpBusy ? "Starting…" : "Start"}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Step 2: Connect to selected agent */}
            <section aria-labelledby="mcp-step-2-title">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <StepBadge step={2} state={step2State} />
                  <h3 id="mcp-step-2-title" className="text-[14px]/5 font-medium text-text-primary">
                    {selectedAgentId === "other"
                      ? "Connect other agents"
                      : `Connect to ${selectedAgentName}`}
                  </h3>
                </div>

                {selectedInstallableAgent && (
                  <span
                    className={
                      selectedInstallableAgent.configError || selectedInstallableAgent.stale
                        ? "text-xs/4 text-conflict-title"
                        : selectedInstallableAgent.upToDate
                          ? "text-xs/4 text-diff-add"
                          : "text-xs/4 text-text-muted"
                    }
                  >
                    {selectedInstallableAgent.configError
                      ? "Config error"
                      : selectedInstallableAgent.stale
                        ? "Update needed"
                        : selectedInstallableAgent.upToDate
                          ? "Configured"
                          : selectedInstallableAgent.installed
                            ? "Installed"
                            : "Not detected"}
                  </span>
                )}
              </div>

              {selectedAgentId === "other" ? (
                <div className="mt-3 space-y-3.5 rounded-[10px] bg-white/[0.055] p-4">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs/4 text-text-secondary">
                      <span>Server URL</span>
                      <button
                        type="button"
                        onClick={() => copyValue("other-url", activeEndpointUrl)}
                        className="text-text-muted transition-colors duration-150 hover:text-text-primary"
                      >
                        {copiedKey === "other-url" ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <div className="truncate rounded-lg border border-white/[0.07] bg-black/25 px-3 py-2 font-mono text-xs/4 text-text-primary select-all">
                      {activeEndpointUrl}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs/4 text-text-secondary">
                      <span>Bearer token</span>
                      <div className="flex items-center gap-3">
                        {activeBearerToken && (
                          <button
                            type="button"
                            onClick={() => setShowOtherToken((prev) => !prev)}
                            className="text-text-muted transition-colors duration-150 hover:text-text-primary"
                          >
                            {showOtherToken ? "Hide" : "Reveal"}
                          </button>
                        )}
                        {activeBearerToken && (
                          <button
                            type="button"
                            onClick={() => copyValue("other-token", activeBearerToken)}
                            className="text-text-muted transition-colors duration-150 hover:text-text-primary"
                          >
                            {copiedKey === "other-token" ? "Copied" : "Copy"}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="truncate rounded-lg border border-white/[0.07] bg-black/25 px-3 py-2 font-mono text-xs/4 text-text-primary">
                      {activeBearerToken
                        ? showOtherToken
                          ? activeBearerToken
                          : maskToken(activeBearerToken)
                        : "Start the MCP server to generate a token."}
                    </div>
                  </div>

                  {mcpAgents?.genericJsonConfig && (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs/4 text-text-secondary">
                        <span>Streamable HTTP JSON config</span>
                        <button
                          type="button"
                          onClick={() => copyValue("other-json", mcpAgents.genericJsonConfig!)}
                          className="text-text-muted transition-colors duration-150 hover:text-text-primary"
                        >
                          {copiedKey === "other-json" ? "Copied" : "Copy"}
                        </button>
                      </div>
                      <pre className="overflow-x-auto rounded-lg border border-white/[0.07] bg-black/25 p-3 font-mono text-xs/5 text-text-body">
                        <code>{mcpAgents.genericJsonConfig}</code>
                      </pre>
                    </div>
                  )}
                </div>
              ) : selectedInstallableAgent ? (
                <div className="mt-3 space-y-2.5">
                  {/* Primary elevated horizontal card */}
                  <div className="rounded-[10px] bg-white/[0.055] px-4 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[13.5px]/5 text-text-primary">
                          {selectedInstallableAgent.stale
                            ? `Update Saphren config for ${selectedInstallableAgent.name}`
                            : selectedInstallableAgent.upToDate
                              ? `Saphren is added to ${selectedInstallableAgent.name}`
                              : `Add Saphren to ${selectedInstallableAgent.name}`}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[11.5px]/4 text-text-muted">
                          {selectedInstallableAgent.configPathDisplay}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={
                          installingAgentId !== null ||
                          Boolean(selectedInstallableAgent.configError) ||
                          !connectionReady
                        }
                        onClick={() => void handleInstallClick(selectedInstallableAgent)}
                        className="inline-flex h-8.5 shrink-0 items-center gap-2 rounded-[7px] border border-white/[0.12] bg-white/[0.07] px-3 text-[13px]/4 font-medium text-text-primary transition-colors duration-150 hover:border-white/[0.2] hover:bg-white/[0.13] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <AgentLogo agentId={selectedInstallableAgent.id} size={14} />
                        <span>
                          {installingAgentId === selectedInstallableAgent.id
                            ? selectedInstallableAgent.configured
                              ? "Updating…"
                              : "Adding…"
                            : selectedInstallableAgent.configured
                              ? `Update ${selectedInstallableAgent.name} config`
                              : `Add to ${selectedInstallableAgent.name}`}
                        </span>
                      </button>
                    </div>

                    {selectedInstallableAgent.stale && !visibleInstallNotice && (
                      <p className="mt-2 text-xs/4 text-conflict-title">
                        Token or endpoint changed since this config was written.
                      </p>
                    )}

                    {visibleInstallNotice && (
                      <p className="mt-2 text-xs/4 text-diff-add">{visibleInstallNotice}</p>
                    )}

                    {selectedInstallableAgent.configError && (
                      <p
                        role="alert"
                        className="mt-2.5 rounded-lg border border-conflict/25 bg-conflict-bg px-3 py-2 text-xs/4.5 text-conflict-text"
                      >
                        {selectedInstallableAgent.configError}
                      </p>
                    )}

                    {visibleInstallError && (
                      <p
                        role="alert"
                        className="mt-2.5 rounded-lg border border-danger-border bg-danger-bg px-3 py-2 text-xs/4.5 text-danger-text"
                      >
                        {visibleInstallError}
                      </p>
                    )}
                  </div>

                  {/* Expandable "Or, install manually" container */}
                  <div className="overflow-hidden rounded-[10px] border border-white/[0.09]">
                    <button
                      type="button"
                      aria-expanded={manualExpanded}
                      onClick={() => setManualExpanded((prev) => !prev)}
                      className="flex w-full items-center justify-between px-4 py-3 text-left text-[13.5px]/5 text-text-secondary transition-colors duration-150 hover:bg-white/[0.03] hover:text-text-primary"
                    >
                      <span>Or, install manually</span>
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                        className="shrink-0 text-text-muted"
                      >
                        <path
                          d="M3.5 8h9"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                        />
                        {!manualExpanded && (
                          <path
                            d="M8 3.5v9"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinecap="round"
                          />
                        )}
                      </svg>
                    </button>

                    {manualExpanded && (
                      <div className="space-y-3 border-t border-white/[0.08] bg-white/[0.025] px-4 py-3.5">
                        {selectedInstallableAgent.manual.cliCommand && (
                          <div>
                            <div className="mb-1.5 flex items-center justify-between text-xs/4 text-text-secondary">
                              <span>CLI command</span>
                              <button
                                type="button"
                                onClick={() =>
                                  copyValue(
                                    `cli-${selectedInstallableAgent.id}`,
                                    selectedInstallableAgent.manual.cliCommand!,
                                  )
                                }
                                className="text-text-muted transition-colors duration-150 hover:text-text-primary"
                              >
                                {copiedKey === `cli-${selectedInstallableAgent.id}`
                                  ? "Copied"
                                  : "Copy"}
                              </button>
                            </div>
                            <pre className="overflow-x-auto rounded-lg border border-white/[0.07] bg-black/25 p-3 font-mono text-xs/5 text-text-body">
                              <code>{selectedInstallableAgent.manual.cliCommand}</code>
                            </pre>
                          </div>
                        )}

                        <div>
                          <div className="mb-1.5 flex items-center justify-between text-xs/4 text-text-secondary">
                            <span>
                              Add to {selectedInstallableAgent.manual.configPathDisplay} (
                              {selectedInstallableAgent.manual.format.toUpperCase()})
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                copyValue(
                                  `snippet-${selectedInstallableAgent.id}`,
                                  selectedInstallableAgent.manual.configSnippet,
                                )
                              }
                              className="text-text-muted transition-colors duration-150 hover:text-text-primary"
                            >
                              {copiedKey === `snippet-${selectedInstallableAgent.id}`
                                ? "Copied"
                                : "Copy"}
                            </button>
                          </div>
                          <pre className="overflow-x-auto rounded-lg border border-white/[0.07] bg-black/25 p-3 font-mono text-xs/5 text-text-body">
                            <code>{selectedInstallableAgent.manual.configSnippet}</code>
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-3 rounded-[10px] bg-white/[0.055] px-4 py-3.5 text-xs/5 text-text-muted">
                  {mcpAgentsLoading
                    ? "Checking local agent configurations…"
                    : "Agent configuration details are unavailable."}
                </div>
              )}
            </section>

            {/* Step 3: Run your first prompt */}
            <section aria-labelledby="mcp-step-3-title">
              <div className="flex items-center gap-2.5">
                <StepBadge step={3} state="default" />
                <h3 id="mcp-step-3-title" className="text-[14px]/5 font-medium text-text-primary">
                  Run your first prompt
                </h3>
              </div>
              <p className="mt-2.5 text-[13px]/5 text-text-secondary">
                Run one of these example prompts in {selectedAgentName} to test the connection:
              </p>

              <div className="mt-3 flex flex-col items-start gap-2">
                {examplePrompts.map((item) => {
                  const isCopied = copiedKey === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => copyValue(item.id, item.prompt)}
                      className="group inline-flex max-w-full items-center gap-2.5 rounded-full border border-white/[0.08] bg-white/[0.045] px-3.5 py-2 text-left text-[13px]/4.5 text-text-body transition-colors duration-150 hover:border-white/[0.15] hover:bg-white/[0.09] hover:text-text-primary"
                    >
                      <CopyIcon copied={isCopied} />
                      <span className="min-w-0 truncate">{item.prompt}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] px-5 py-3.5">
          {copyError ? (
            <span role="alert" className="text-xs/4 text-danger-text">
              {copyError}
            </span>
          ) : (
            <span className="text-xs/4 text-text-muted">
              Agent edits always stage as proposals for your review.
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="h-8.5 rounded-[8px] bg-text-primary px-4 text-[13px]/4 font-medium text-surface transition-colors duration-150 hover:bg-white"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
