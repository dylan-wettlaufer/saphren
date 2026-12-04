import { useEffect, useRef, useState } from "react";
import type { McpStatus, OpenFileBuffer } from "@shared/ipc";
import type { CursorPosition, EditorMode, ProposalViewMode } from "../types";

interface StatusBarProps {
  mcpStatus: McpStatus;
  mcpBusy: boolean;
  openFile: OpenFileBuffer | null;
  hasActiveProposal: boolean;
  proposalViewMode: ProposalViewMode;
  hasActiveStaleConflict: boolean;
  editorMode: EditorMode;
  cursor: CursorPosition;
  onToggleMcp: () => void;
  onRegenerateMcpToken: () => void;
  onToggleEditorMode: () => void;
}

export function StatusBar({
  mcpStatus,
  mcpBusy,
  openFile,
  hasActiveProposal,
  proposalViewMode,
  hasActiveStaleConflict,
  editorMode,
  cursor,
  onToggleMcp,
  onRegenerateMcpToken,
  onToggleEditorMode,
}: StatusBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [copiedField, setCopiedField] = useState<"url" | "token" | "config" | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) {
      return;
    }
    const handleClickOutside = (event: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [popoverOpen]);

  const copyText = (field: "url" | "token" | "config", value: string) => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1500);
    });
  };

  const connectedLabel = mcpStatus.running
    ? `${mcpStatus.connectedClients} ${
        mcpStatus.connectedClients === 1 ? "client" : "clients"
      } connected`
    : mcpStatus.error?.code === "PortInUse"
      ? `Port ${mcpStatus.error.port ?? mcpStatus.configuredPort} busy`
      : mcpStatus.error
        ? "Error"
        : "Off";

  const statusDotClass = mcpStatus.running
    ? "bg-diff-add"
    : mcpStatus.error
      ? "bg-conflict"
      : "bg-text-faint";

  const mcpClientConfig =
    mcpStatus.running && mcpStatus.url && mcpStatus.token
      ? JSON.stringify(
          {
            mcpServers: {
              saphren: {
                url: mcpStatus.url,
                headers: {
                  Authorization: `Bearer ${mcpStatus.token}`,
                },
              },
            },
          },
          null,
          2,
        )
      : null;

  let statusLabel = "";
  let statusColor = "text-text-secondary";
  if (openFile) {
    if (openFile.hasExternalConflict || hasActiveStaleConflict) {
      statusLabel = "Conflict";
      statusColor = "text-conflict";
    } else if (hasActiveProposal && proposalViewMode === "diff") {
      statusLabel = "Reviewing diff";
      statusColor = "text-accent";
    } else if (openFile.isDirty) {
      statusLabel = "Unsaved";
      statusColor = "text-text-primary";
    } else {
      statusLabel = "Saved";
      statusColor = "text-text-secondary";
    }
  }

  return (
    <footer className="relative flex h-7 shrink-0 items-center justify-between border-t border-border bg-surface px-4 text-xs/4 select-none">
      {/* Left MCP server status & popover */}
      <div ref={popoverRef} className="relative flex items-center gap-4">
        <button
          type="button"
          onClick={() => setPopoverOpen((prev) => !prev)}
          className="flex items-center gap-1.5 rounded-sm px-1 py-0.5 transition-colors duration-150 hover:bg-surface-sidebar"
        >
          <span className={`size-1.5 shrink-0 rounded-full ${statusDotClass}`} />
          <span className="text-text-secondary">MCP</span>
          <span className={mcpStatus.error && !mcpStatus.running ? "text-conflict" : "text-text-muted"}>
            {connectedLabel}
          </span>
        </button>

        {popoverOpen && (
          <div className="absolute bottom-8 left-0 z-30 w-80 max-w-[calc(100vw-2rem)] rounded-md border border-border-control bg-surface-elevated p-3.5 text-xs shadow-xl sm:w-88">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className={`size-2 rounded-full ${statusDotClass}`} />
                <span className="font-medium text-text-primary">Local MCP server</span>
              </div>
              <button
                type="button"
                onClick={onToggleMcp}
                disabled={mcpBusy}
                className={
                  mcpStatus.running
                    ? "rounded-[5px] border border-border-control px-2.5 py-1 text-xs font-medium text-text-body transition-colors duration-150 hover:bg-surface-sidebar-hover disabled:opacity-50"
                    : "rounded-[5px] bg-accent px-2.5 py-1 text-xs font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover disabled:opacity-50"
                }
              >
                {mcpBusy
                  ? "Working…"
                  : mcpStatus.running
                    ? "Stop"
                    : mcpStatus.error
                      ? "Retry"
                      : "Start"}
              </button>
            </div>

            {mcpStatus.running && mcpStatus.url && mcpStatus.token ? (
              <div className="mt-3 space-y-2.5">
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] text-text-muted">
                    <span>Endpoint</span>
                    <button
                      type="button"
                      onClick={() => copyText("url", mcpStatus.url!)}
                      className="text-text-secondary hover:text-text-primary"
                    >
                      {copiedField === "url" ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <div className="truncate rounded border border-border bg-surface px-2 py-1 font-mono text-[11px] text-text-body select-all">
                    {mcpStatus.url}
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] text-text-muted">
                    <span>Bearer token</span>
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        disabled={mcpBusy}
                        onClick={onRegenerateMcpToken}
                        className="text-text-secondary hover:text-text-primary disabled:opacity-50"
                      >
                        Regenerate
                      </button>
                      <button
                        type="button"
                        onClick={() => copyText("token", mcpStatus.token!)}
                        className="text-text-secondary hover:text-text-primary"
                      >
                        {copiedField === "token" ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>
                  <div className="truncate rounded border border-border bg-surface px-2 py-1 font-mono text-[11px] text-text-body select-all">
                    {mcpStatus.token}
                  </div>
                </div>

                {mcpClientConfig && (
                  <button
                    type="button"
                    onClick={() => copyText("config", mcpClientConfig)}
                    className="w-full rounded-[5px] border border-border-control bg-surface-sidebar-hover py-1.5 text-center text-xs font-medium text-text-body transition-colors duration-150 hover:bg-surface-selected hover:text-text-primary"
                  >
                    {copiedField === "config" ? "Copied MCP JSON config" : "Copy MCP JSON config"}
                  </button>
                )}
              </div>
            ) : mcpStatus.error ? (
              <p className="mt-2.5 text-xs/5 text-conflict-text">{mcpStatus.error.message}</p>
            ) : (
              <p className="mt-2.5 text-xs/5 text-text-muted">
                Start the local Streamable HTTP server to let AI CLI agents read files and propose
                edits for review.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Right editor metadata */}
      <div className="flex items-center gap-3 sm:gap-4">
        {openFile && (
          <>
            {(!hasActiveProposal || proposalViewMode === "edit") && (
              <button
                type="button"
                onClick={onToggleEditorMode}
                title="Toggle live preview and source mode"
                className="hidden rounded-sm px-1 py-0.5 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar hover:text-text-primary sm:inline"
              >
                {editorMode === "live-preview" ? "Live preview" : "Source"}
              </button>
            )}
            <span className="hidden text-text-muted sm:inline">UTF-8</span>
            {(!hasActiveProposal || proposalViewMode === "edit") && (
              <span className="text-text-muted">
                Ln {cursor.line}, Col {cursor.column}
              </span>
            )}
            <span className={statusColor}>{statusLabel}</span>
          </>
        )}
      </div>
    </footer>
  );
}
