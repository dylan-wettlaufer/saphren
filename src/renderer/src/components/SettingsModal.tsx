import { useEffect, useState } from "react";
import Plug01Icon from "@hugeicons/core-free-icons/Plug01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { McpAgentsSnapshot, McpInstallableAgentId, McpStatus } from "@shared/ipc";
import type { InstallMcpAgentOutcome } from "../hooks/useWorkspace";
import { McpSettingsTab } from "./McpSettingsTab";

type SettingsTabId = "mcp";

interface SettingsTabMeta {
  readonly id: SettingsTabId;
  readonly label: string;
}

const SETTINGS_TABS: readonly SettingsTabMeta[] = [{ id: "mcp", label: "MCP" }];

interface SettingsModalProps {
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

export function SettingsModal({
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
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>("mcp");
  const [copyError, setCopyError] = useState<string | null>(null);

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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim p-4"
    >
      <div className="flex max-h-[86vh] w-full max-w-[820px] flex-col overflow-hidden rounded-xl border border-border-control bg-surface-elevated shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-5 py-3.5">
          <h2 id="settings-modal-title" className="text-[16px]/6 font-medium text-text-primary">
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings modal"
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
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

        {/* Body: Left Settings nav rail + Right tab panel */}
        <div className="flex min-h-0 grow flex-col sm:flex-row">
          <nav
            role="tablist"
            aria-label="Settings sections"
            className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-border p-2.5 sm:w-44 sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0"
          >
            {SETTINGS_TABS.map((tab) => {
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`settings-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`settings-panel-${tab.id}`}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setCopyError(null);
                  }}
                  className={
                    isSelected
                      ? "flex h-9 shrink-0 items-center gap-2.5 rounded-lg bg-surface-selected px-2.5 text-left text-[13.5px]/5 font-medium text-text-primary transition-colors duration-150"
                      : "flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px]/5 text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
                  }
                >
                  <span
                    className={
                      isSelected
                        ? "flex size-4.5 shrink-0 items-center justify-center text-text-primary"
                        : "flex size-4.5 shrink-0 items-center justify-center text-text-muted"
                    }
                  >
                    <HugeiconsIcon icon={Plug01Icon} size={16} strokeWidth={1.6} />
                  </span>
                  <span className="min-w-0 grow truncate">{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <div
            id={`settings-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            className="min-h-0 min-w-0 grow overflow-y-auto px-6 py-5"
          >
            {activeTab === "mcp" && (
              <McpSettingsTab
                mcpStatus={mcpStatus}
                mcpBusy={mcpBusy}
                mcpAgents={mcpAgents}
                mcpAgentsLoading={mcpAgentsLoading}
                installingAgentId={installingAgentId}
                workspaceFiles={workspaceFiles}
                onToggleMcp={onToggleMcp}
                onRetryMcp={onRetryMcp}
                onRegenerateMcpToken={onRegenerateMcpToken}
                onRefreshAgents={onRefreshAgents}
                onInstallAgent={onInstallAgent}
                onCopyErrorChange={setCopyError}
              />
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-5 py-3.5">
          {copyError ? (
            <span role="alert" className="text-xs/4 text-danger-text">
              {copyError}
            </span>
          ) : (
            <span className="text-xs/4 text-text-muted">
              Agent edits apply immediately and can be undone from History.
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="h-8.5 rounded-[7px] bg-text-primary px-4 text-[13px]/4 font-medium text-surface transition-colors duration-150 hover:bg-white"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
