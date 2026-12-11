import type { OpenFileBuffer, ProposalKind } from "@shared/ipc";
import type { CursorPosition, EditorMode, ProposalViewMode } from "../types";

interface StatusBarProps {
  openFile: OpenFileBuffer | null;
  saveError: string | null;
  hasActiveProposal: boolean;
  activeProposalKind?: ProposalKind | null;
  isReviewingCreation?: boolean;
  isViewingHistory?: boolean;
  proposalViewMode: ProposalViewMode;
  hasActiveStaleConflict: boolean;
  editorMode: EditorMode;
  cursor: CursorPosition;
  onToggleEditorMode: () => void;
}

export function StatusBar({
  openFile,
  saveError,
  hasActiveProposal,
  activeProposalKind = null,
  isReviewingCreation = false,
  isViewingHistory = false,
  proposalViewMode,
  hasActiveStaleConflict,
  editorMode,
  cursor,
  onToggleEditorMode,
}: StatusBarProps) {
  let statusLabel = "";
  let statusColor = "text-text-secondary";
  let statusTitle: string | undefined;
  if (isViewingHistory) {
    statusLabel = "Viewing history";
    statusColor = "text-text-secondary";
  } else if (isReviewingCreation) {
    if (hasActiveStaleConflict) {
      statusLabel = "Conflict";
      statusColor = "text-conflict";
    } else if (activeProposalKind === "delete") {
      statusLabel = "Reviewing delete";
      statusColor = "text-danger";
    } else if (activeProposalKind === "move") {
      statusLabel = "Reviewing move";
      statusColor = "text-accent";
    } else if (activeProposalKind === "create_folder") {
      statusLabel = "Reviewing new folder";
      statusColor = "text-accent";
    } else {
      statusLabel = "Reviewing new file";
      statusColor = "text-accent";
    }
  } else if (openFile) {
    if (openFile.hasExternalConflict || hasActiveStaleConflict) {
      statusLabel = "Conflict";
      statusColor = "text-conflict";
    } else if (saveError) {
      statusLabel = "Save error";
      statusColor = "text-danger";
      statusTitle = saveError;
    } else if (hasActiveProposal && activeProposalKind === "delete") {
      statusLabel = "Reviewing delete";
      statusColor = "text-danger";
    } else if (hasActiveProposal && activeProposalKind === "move") {
      statusLabel = "Reviewing move";
      statusColor = "text-accent";
    } else if (hasActiveProposal && proposalViewMode === "diff") {
      statusLabel = "Reviewing diff";
      statusColor = "text-accent";
    }
  }

  return (
    <footer className="relative flex h-7 shrink-0 items-center justify-end border-t border-border bg-surface px-4 text-xs/4 select-none">
      {/* Right editor metadata */}
      <div className="flex items-center gap-3 sm:gap-4">
        {isViewingHistory || isReviewingCreation ? (
          <span className={statusColor}>{statusLabel}</span>
        ) : (
          openFile && (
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
              {statusLabel && (
                <span title={statusTitle} className={statusColor}>
                  {statusLabel}
                </span>
              )}
            </>
          )
        )}
      </div>
    </footer>
  );
}
