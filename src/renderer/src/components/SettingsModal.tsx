import { useEffect, useState } from "react";
import Plug01Icon from "@hugeicons/core-free-icons/Plug01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type {
  McpAgentsSnapshot,
  McpInstallableAgentId,
  McpStatus,
  ThemeSource,
} from "@shared/ipc";
import type { ResolvedTheme } from "../hooks/useTheme";
import type { InstallMcpAgentOutcome } from "../hooks/useWorkspace";
import { AppearanceSettingsTab } from "./AppearanceSettingsTab";
import { McpSettingsTab } from "./McpSettingsTab";

type SettingsTabId = "appearance" | "mcp";

interface SettingsTabMeta {
  readonly id: SettingsTabId;
  readonly label: string;
}

const SETTINGS_TABS: readonly SettingsTabMeta[] = [
  { id: "appearance", label: "Appearance" },
  { id: "mcp", label: "MCP" },
];

interface SettingsModalProps {
  themePreference: ThemeSource;
  systemTheme: ResolvedTheme;
  onChangeTheme: (next: ThemeSource) => void;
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

function AppearanceTabIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

export function SettingsModal({
  themePreference,
  systemTheme,
  onChangeTheme,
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
  const [activeTab, setActiveTab] = useState<SettingsTabId>("appearance");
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
      <div className="flex h-[min(680px,86vh)] w-full max-w-[820px] flex-col overflow-hidden rounded-xl border border-border-control bg-surface-elevated shadow-2xl sm:flex-row">
        {/* Left Settings sidebar */}
        <div className="flex shrink-0 flex-col border-b border-border bg-surface-sidebar sm:w-48 sm:border-r sm:border-b-0">
          <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
            <h2
              id="settings-modal-title"
              className="text-[15px]/6 font-semibold tracking-[-0.01em] text-text-primary"
            >
              Settings
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings modal"
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary sm:hidden"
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

          <nav
            role="tablist"
            aria-label="Settings sections"
            className="flex shrink-0 flex-row gap-1 overflow-x-auto px-2.5 pb-3 sm:flex-col sm:overflow-x-visible sm:overflow-y-auto"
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
                      : "flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px]/5 text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                  }
                >
                  <span
                    className={
                      isSelected
                        ? "flex size-4.5 shrink-0 items-center justify-center text-text-primary"
                        : "flex size-4.5 shrink-0 items-center justify-center text-text-muted"
                    }
                  >
                    {tab.id === "appearance" ? (
                      <AppearanceTabIcon />
                    ) : (
                      <HugeiconsIcon icon={Plug01Icon} size={16} strokeWidth={1.6} />
                    )}
                  </span>
                  <span className="min-w-0 grow truncate">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Right main Settings panel */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-elevated">
          <div className="hidden shrink-0 justify-end px-4 pt-3 pb-0 sm:flex">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings modal"
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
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

          <div
            id={`settings-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pt-2 pb-4"
          >
            {activeTab === "appearance" && (
              <AppearanceSettingsTab
                themePreference={themePreference}
                systemTheme={systemTheme}
                onChangeTheme={onChangeTheme}
              />
            )}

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

          {/* Footer */}
          <div
            className={`flex shrink-0 items-center gap-3 px-6 pt-2 pb-4 ${
              copyError ? "justify-between" : "justify-end"
            }`}
          >
            {copyError && (
              <span role="alert" className="text-xs/4 text-danger-text">
                {copyError}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-8.5 rounded-[7px] bg-text-primary px-4 text-[13px]/4 font-medium text-surface transition-opacity duration-150 hover:opacity-90"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
