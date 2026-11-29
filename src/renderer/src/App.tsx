import { useEffect, useState } from "react";
import {
  AcceptAllNoticeBanner,
  ExternalConflictBanner,
  StaleProposalConflictBanner,
} from "./components/ConflictBanner";
import { DiffView } from "./components/DiffView";
import { MarkdownEditor } from "./components/MarkdownEditor";
import { ProposalBanner } from "./components/ProposalBanner";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Titlebar } from "./components/Titlebar";
import { UnsavedChangesDialog } from "./components/UnsavedChangesDialog";
import { useWorkspace } from "./hooks/useWorkspace";
import type { CursorPosition } from "./types";

export default function App() {
  const workspace = useWorkspace();
  const [cursor, setCursor] = useState<CursorPosition>({ line: 1, column: 1 });
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const {
    openFile,
    activeProposal,
    proposalViewMode,
    unsavedSwitchGuard,
    proposalBusy,
    saveFile,
    acceptProposal,
    rejectProposal,
  } = workspace;

  // Global keyboard shortcuts: Cmd/Ctrl+S to save; Cmd/Ctrl+Enter & Cmd/Ctrl+Backspace in diff view.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (unsavedSwitchGuard) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "s" && openFile) {
        event.preventDefault();
        void saveFile();
        return;
      }

      if (activeProposal && proposalViewMode === "diff" && !proposalBusy) {
        if (event.key === "Enter") {
          event.preventDefault();
          void acceptProposal(activeProposal.id);
          return;
        }
        if (event.key === "Backspace") {
          const target = event.target as HTMLElement | null;
          const isEditable =
            target?.tagName === "TEXTAREA" ||
            target?.tagName === "INPUT" ||
            target?.isContentEditable;
          if (!isEditable) {
            event.preventDefault();
            void rejectProposal(activeProposal.id);
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    openFile,
    activeProposal,
    proposalViewMode,
    unsavedSwitchGuard,
    proposalBusy,
    saveFile,
    acceptProposal,
    rejectProposal,
  ]);

  const showDiffView = Boolean(activeProposal && proposalViewMode === "diff");
  const activeExternalConflict =
    openFile && (openFile.hasExternalConflict || workspace.externalConflict?.path === openFile.path)
      ? workspace.externalConflict ?? { path: openFile.path, deletedOnDisk: false }
      : null;

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-surface text-text-primary">
      <Titlebar
        workspaceRoot={workspace.workspaceRoot}
        openFile={workspace.openFile}
        pendingCount={workspace.proposals.length}
        conflictCount={workspace.staleConflicts.size}
        proposalBusy={workspace.proposalBusy}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
        onJumpToNextPending={() => void workspace.jumpToNextPending()}
        onAcceptAll={() => void workspace.acceptAllProposals()}
      />

      <div className="flex min-h-0 grow">
        {workspace.workspaceRoot && sidebarOpen && (
          <Sidebar
            workspaceRoot={workspace.workspaceRoot}
            files={workspace.files}
            activePath={workspace.openFile?.path ?? null}
            proposalsByPath={workspace.proposalsByPath}
            staleConflicts={workspace.staleConflicts}
            onSelectFile={(path) => void workspace.selectFile(path)}
            onOpenFolder={() => void workspace.openFolder()}
          />
        )}

        <main className="flex min-h-0 min-w-0 grow flex-col bg-surface">
          {workspace.errorMessage && (
            <div
              role="alert"
              className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-danger-bg px-4 py-2 text-xs/4 text-danger-text sm:px-6"
            >
              <span>{workspace.errorMessage}</span>
              <button
                type="button"
                onClick={workspace.clearError}
                aria-label="Dismiss error"
                className="rounded px-1.5 py-0.5 text-danger transition-colors duration-150 hover:bg-danger-bg-hover"
              >
                ×
              </button>
            </div>
          )}

          {workspace.acceptAllNotice && (
            <AcceptAllNoticeBanner
              notice={workspace.acceptAllNotice}
              onSelectFile={(path) => void workspace.selectFile(path)}
              onDismiss={workspace.dismissAcceptAllNotice}
            />
          )}

          {activeExternalConflict && (
            <ExternalConflictBanner
              conflict={activeExternalConflict}
              onReloadFromDisk={() => void workspace.reloadFileFromDisk()}
              onKeepLocal={() => void workspace.saveFile({ force: true })}
              onCloseAndDiscard={() => void workspace.closeFile({ discardDirty: true })}
            />
          )}

          {workspace.activeProposal && (
            <ProposalBanner
              proposal={workspace.activeProposal}
              viewMode={workspace.proposalViewMode}
              hasStaleConflict={workspace.activeStaleConflict !== null}
              busy={workspace.proposalBusy}
              onToggleViewMode={workspace.setProposalViewMode}
              onAccept={() => void workspace.acceptProposal(workspace.activeProposal!.id)}
              onReject={() => void workspace.rejectProposal(workspace.activeProposal!.id)}
            />
          )}

          {workspace.activeProposal && workspace.activeStaleConflict && (
            <StaleProposalConflictBanner
              conflict={workspace.activeStaleConflict}
              busy={workspace.proposalBusy}
              onKeepMyEdits={() => void workspace.rejectProposal(workspace.activeProposal!.id)}
              onOverwriteWithProposal={() =>
                void workspace.acceptProposal(workspace.activeProposal!.id, true)
              }
            />
          )}

          {workspace.openFile ? (
            showDiffView && workspace.activeProposal ? (
              <DiffView diffLines={workspace.activeProposal.diffLines} />
            ) : (
              <MarkdownEditor
                filePath={workspace.openFile.path}
                content={workspace.openFile.content}
                onChange={workspace.updateContent}
                onCursorChange={setCursor}
              />
            )
          ) : (
            <div className="flex min-h-0 grow flex-col items-center justify-center px-8 text-center">
              {!workspace.workspaceRoot ? (
                <>
                  <h1 className="text-base font-medium tracking-tight text-text-primary">
                    Saphren
                  </h1>
                  <p className="mt-1.5 max-w-sm text-xs/5 text-text-muted">
                    A calm local-first Markdown workspace where agents propose edits and you
                    decide.
                  </p>
                  <button
                    type="button"
                    onClick={() => void workspace.openFolder()}
                    className="mt-4 rounded-[5px] bg-accent px-3.5 py-1.5 text-xs/4 font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover"
                  >
                    Open folder
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm text-text-secondary">
                    Select a file from the sidebar to start editing.
                  </p>
                  {workspace.proposals.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void workspace.jumpToNextPending()}
                      className="mt-3 flex items-center gap-1.5 rounded-[5px] border border-border-control px-3 py-1.5 text-xs/4 text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover"
                    >
                      <span className="size-1.5 rounded-full bg-accent" />
                      <span>Review {workspace.proposals.length} pending</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </main>
      </div>

      <StatusBar
        mcpStatus={workspace.mcpStatus}
        mcpBusy={workspace.mcpBusy}
        openFile={workspace.openFile}
        hasActiveProposal={workspace.activeProposal !== null}
        proposalViewMode={workspace.proposalViewMode}
        hasActiveStaleConflict={workspace.activeStaleConflict !== null}
        cursor={cursor}
        onToggleMcp={() => void workspace.toggleMcp()}
      />

      {workspace.unsavedSwitchGuard && workspace.openFile && (
        <UnsavedChangesDialog
          activePath={workspace.openFile.path}
          targetPath={workspace.unsavedSwitchGuard.targetPath}
          onCancel={workspace.cancelUnsavedSwitch}
          onDiscard={() => void workspace.confirmDiscardAndSwitch()}
          onSaveAndSwitch={() => void workspace.confirmSaveAndSwitch()}
        />
      )}
    </div>
  );
}
