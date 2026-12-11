import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { AgentEditToast } from "./components/AgentEditToast";
import { ExternalConflictBanner } from "./components/ConflictBanner";
import { DeleteConfirmDialog } from "./components/DeleteConfirmDialog";
import { DiffView } from "./components/DiffView";
import { EmptyWorkspace } from "./components/EmptyWorkspace";
import { MarkdownEditor } from "./components/MarkdownEditor";
import { NewWorkspaceModal } from "./components/NewWorkspaceModal";
import { ProposalHistoryBanner } from "./components/ProposalHistoryBanner";
import { ProposalHistoryPanel } from "./components/ProposalHistoryPanel";
import { QuickSwitcherModal } from "./components/QuickSwitcherModal";
import { RevertConflictDialog } from "./components/RevertConflictDialog";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { Titlebar } from "./components/Titlebar";
import { UnsavedChangesDialog } from "./components/UnsavedChangesDialog";
import { WorkspaceSearchPanel } from "./components/WorkspaceSearchPanel";
import { useSidebarWidth } from "./hooks/useSidebarWidth";
import { useTheme } from "./hooks/useTheme";
import { useWorkspace } from "./hooks/useWorkspace";
import type { EditorMode, UtilityPanelMode } from "./types";
import { isMacPlatform } from "./utils/file-tree";

const EDITOR_MODE_STORAGE_KEY = "saphren:editor-mode";

function loadInitialEditorMode(): EditorMode {
  try {
    const stored = window.localStorage.getItem(EDITOR_MODE_STORAGE_KEY);
    if (stored === "source" || stored === "live-preview") {
      return stored;
    }
  } catch {
    // Ignore storage access errors and fall back to Live Preview.
  }
  return "live-preview";
}

export default function App() {
  const theme = useTheme();
  const workspace = useWorkspace();
  const appContainerRef = useRef<HTMLDivElement | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [utilityPanel, setUtilityPanel] = useState<UtilityPanelMode>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchFocusRequestId, setSearchFocusRequestId] = useState(0);
  const [selectedFolderPath, setSelectedFolderPath] = useState<string | null>(null);
  const [newWorkspaceModalOpen, setNewWorkspaceModalOpen] = useState(false);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [dismissedMcpError, setDismissedMcpError] = useState<typeof workspace.mcpStatus.error>(null);
  const [editorMode, setEditorMode] = useState<EditorMode>(loadInitialEditorMode);
  const sidebarResize = useSidebarWidth(
    appContainerRef,
    Boolean(workspace.workspaceRoot && sidebarOpen),
  );

  useEffect(() => {
    setSelectedFolderPath(null);
    setQuickSwitcherOpen(false);
    setUtilityPanel(null);
    setSearchQuery("");
  }, [workspace.workspaceRoot]);

  const toggleEditorMode = useCallback(() => {
    setEditorMode((prev) => {
      const next: EditorMode = prev === "live-preview" ? "source" : "live-preview";
      try {
        window.localStorage.setItem(EDITOR_MODE_STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors.
      }
      return next;
    });
  }, []);

  const toggleUtilityPanel = useCallback((panel: Exclude<UtilityPanelMode, null>) => {
    setUtilityPanel((prev) => {
      const next = prev === panel ? null : panel;
      if (next === "search") {
        setSearchFocusRequestId((id) => id + 1);
      }
      return next;
    });
  }, []);

  const handleOpenExternalLink = useCallback((url: string) => {
    void window.saphren.shell.openExternal(url);
  }, []);

  const {
    workspaceRoot,
    openFile,
    selectedHistoryEntry,
    unsavedSwitchGuard,
    deleteConfirmGuard,
    revertConflictGuard,
    openFolder,
    createFile,
    saveFile,
    closeHistoryEntry,
  } = workspace;
  const isViewingHistory = selectedHistoryEntry !== null;

  const handleCreateNewNote = useCallback(() => {
    if (!workspaceRoot) {
      return;
    }
    void createFile(selectedFolderPath ?? undefined).then((createdPath) => {
      if (createdPath) {
        setSelectedFolderPath(null);
      }
    });
  }, [workspaceRoot, selectedFolderPath, createFile]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (unsavedSwitchGuard || deleteConfirmGuard || revertConflictGuard || newWorkspaceModalOpen) {
        return;
      }

      if (
        event.key === "Escape" &&
        !quickSwitcherOpen &&
        !settingsModalOpen &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        if (isViewingHistory) {
          event.preventDefault();
          closeHistoryEntry();
          return;
        }
        if (utilityPanel !== null) {
          event.preventDefault();
          setUtilityPanel(null);
          return;
        }
      }

      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) {
        return;
      }

      const key = event.key.toLowerCase();
      const isPrimaryMod = isMacPlatform()
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;

      if (event.key === "," && isPrimaryMod && !event.shiftKey) {
        event.preventDefault();
        setQuickSwitcherOpen(false);
        setSettingsModalOpen((prev) => !prev);
        return;
      }

      if (settingsModalOpen) {
        return;
      }

      if ((key === "p" || key === "k") && isPrimaryMod && !event.shiftKey) {
        event.preventDefault();
        if (workspaceRoot) {
          setQuickSwitcherOpen((prev) => !prev);
        }
        return;
      }

      if (key === "f" && isPrimaryMod && event.shiftKey) {
        event.preventDefault();
        if (workspaceRoot) {
          setQuickSwitcherOpen(false);
          setUtilityPanel("search");
          setSearchFocusRequestId((id) => id + 1);
        }
        return;
      }

      if (key === "h" && isPrimaryMod && event.shiftKey) {
        event.preventDefault();
        if (workspaceRoot) {
          setQuickSwitcherOpen(false);
          setUtilityPanel((prev) => (prev === "history" ? null : "history"));
        }
        return;
      }

      if (quickSwitcherOpen) {
        return;
      }
      if (key === "o") {
        event.preventDefault();
        void openFolder();
        return;
      }

      if (key === "n" && !event.shiftKey && workspaceRoot) {
        event.preventDefault();
        handleCreateNewNote();
        return;
      }

      if (isViewingHistory) {
        return;
      }

      if (key === "s" && openFile) {
        event.preventDefault();
        void saveFile();
        return;
      }

      if (key === "e" && isPrimaryMod && !event.shiftKey && openFile) {
        event.preventDefault();
        toggleEditorMode();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    workspaceRoot,
    openFile,
    isViewingHistory,
    utilityPanel,
    unsavedSwitchGuard,
    deleteConfirmGuard,
    revertConflictGuard,
    newWorkspaceModalOpen,
    quickSwitcherOpen,
    settingsModalOpen,
    openFolder,
    handleCreateNewNote,
    saveFile,
    closeHistoryEntry,
    toggleEditorMode,
  ]);

  const activeExternalConflict =
    openFile &&
    (openFile.hasExternalConflict || workspace.externalConflict?.path === openFile.path)
      ? workspace.externalConflict ?? { path: openFile.path, deletedOnDisk: false }
      : null;

  return (
    <div
      ref={appContainerRef}
      style={{ "--sidebar-width": `${sidebarResize.width}px` } as CSSProperties}
      className="relative flex h-screen w-screen flex-row overflow-hidden bg-surface text-text-primary"
    >
      {workspace.workspaceRoot && sidebarOpen && (
        <Sidebar
          key={workspace.workspaceRoot}
          workspaceRoot={workspace.workspaceRoot}
          activeWorkspaceId={workspace.activeWorkspaceId}
          activeWorkspaceName={workspace.activeWorkspaceName}
          workspaces={workspace.workspaces}
          files={workspace.files}
          folders={workspace.folders}
          activePath={workspace.openFile?.path ?? null}
          selectedFolderPath={selectedFolderPath}
          sidebarResize={sidebarResize}
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
          onOpenSettings={() => setSettingsModalOpen(true)}
          onSelectFile={(path) => void workspace.selectFile(path)}
          onSelectFolder={setSelectedFolderPath}
          onCreateFile={(parentDir) => workspace.createFile(parentDir)}
          onCreateFolder={(parentDir) => workspace.createFolder(parentDir)}
          onRenameFileAtPath={workspace.renameFileAtPath}
          onRenameFolder={workspace.renameFolder}
          onMoveFile={workspace.moveFile}
          onMoveFolder={workspace.moveFolder}
          onDeleteEntry={workspace.requestDeleteEntry}
          onRefreshWorkspaces={() => void workspace.refreshWorkspaces()}
          onSwitchWorkspace={(id) => void workspace.switchWorkspace(id)}
          onNewWorkspace={() => setNewWorkspaceModalOpen(true)}
          onOpenFolder={() => void workspace.openFolder()}
          onRevealWorkspace={(id) => void workspace.revealWorkspace(id)}
          onRemoveWorkspace={(id) => void workspace.removeWorkspace(id)}
          onError={workspace.reportError}
        />
      )}

      <div className="flex min-h-0 min-w-0 grow flex-col bg-surface">
        <Titlebar
          workspaceRoot={workspace.workspaceRoot}
          workspaceName={workspace.activeWorkspaceName}
          openFile={workspace.openFile}
          historyPreviewPath={selectedHistoryEntry?.path ?? null}
          saveError={workspace.activeSaveError}
          sidebarOpen={sidebarOpen}
          editorMode={editorMode}
          activeUtilityPanel={utilityPanel}
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
          onCreateFile={handleCreateNewNote}
          onToggleUtilityPanel={toggleUtilityPanel}
          onToggleEditorMode={toggleEditorMode}
          onOpenQuickSwitcher={() => setQuickSwitcherOpen(true)}
        />

        <div className="flex min-h-0 min-w-0 grow flex-row bg-surface">
          <main className="flex min-h-0 min-w-0 grow flex-col bg-surface">
            {workspace.mcpStatus.error && workspace.mcpStatus.error !== dismissedMcpError && (
              <div
                role="status"
                className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-conflict-bg px-4 py-2 text-xs/4 text-conflict-text sm:px-6"
              >
                <span className="min-w-0">{workspace.mcpStatus.error.message}</span>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={workspace.mcpBusy}
                    onClick={() => void workspace.retryMcp()}
                    className="rounded-[5px] border border-conflict/40 px-2.5 py-0.5 text-xs font-medium text-conflict-title transition-colors duration-150 hover:bg-surface-hover disabled:opacity-50"
                  >
                    {workspace.mcpBusy ? "Retrying…" : "Retry"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDismissedMcpError(workspace.mcpStatus.error)}
                    aria-label="Dismiss MCP notice"
                    className="rounded px-1.5 py-0.5 text-conflict-title transition-colors duration-150 hover:bg-surface-hover"
                  >
                    ×
                  </button>
                </div>
              </div>
            )}

            {workspace.workspaceNotice && (
              <div
                role="status"
                className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-conflict-bg px-4 py-2 text-xs/4 text-conflict-text sm:px-6"
              >
                <span>{workspace.workspaceNotice}</span>
                <button
                  type="button"
                  onClick={workspace.dismissWorkspaceNotice}
                  aria-label="Dismiss notice"
                  className="rounded px-1.5 py-0.5 text-conflict-title transition-colors duration-150 hover:bg-surface-hover"
                >
                  ×
                </button>
              </div>
            )}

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

            {!isViewingHistory && activeExternalConflict && (
              <ExternalConflictBanner
                conflict={activeExternalConflict}
                onReloadFromDisk={() => void workspace.reloadFileFromDisk()}
                onKeepLocal={() => void workspace.saveFile({ force: true })}
                onCloseAndDiscard={() => void workspace.closeFile({ discardDirty: true })}
              />
            )}

            {selectedHistoryEntry && (
              <ProposalHistoryBanner
                entry={selectedHistoryEntry}
                fileExistsInWorkspace={workspace.files.includes(
                  selectedHistoryEntry.kind === "move" &&
                    selectedHistoryEntry.revertedAt &&
                    selectedHistoryEntry.previousPath
                    ? selectedHistoryEntry.previousPath
                    : selectedHistoryEntry.path,
                )}
                reverting={workspace.revertingHistoryId === selectedHistoryEntry.id}
                onRevert={(id) => void workspace.revertHistoryEntry(id)}
                onOpenFile={(relPath) => void workspace.selectFile(relPath)}
                onClose={workspace.closeHistoryEntry}
              />
            )}

            {selectedHistoryEntry ? (
              selectedHistoryEntry.kind === "create_folder" ? (
                <div
                  aria-label="Created folder history preview"
                  className="min-h-0 grow overflow-y-auto bg-surface px-4 pt-10 pb-16 sm:px-12"
                >
                  <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 rounded-lg border border-border bg-surface-elevated p-5">
                    <div className="flex items-center gap-2.5">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-diff-add-bg font-mono text-sm font-medium text-diff-add">
                        +
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs/4 font-medium text-text-muted">Created folder</div>
                        <div className="truncate font-mono text-sm/5 font-medium text-text-primary">
                          {selectedHistoryEntry.path}/
                        </div>
                      </div>
                    </div>
                    <p className="text-xs/5 text-text-muted">
                      {workspace.folders.includes(selectedHistoryEntry.path)
                        ? "This directory exists in the workspace."
                        : "This directory is no longer present at this path."}
                    </p>
                  </div>
                </div>
              ) : selectedHistoryEntry.kind === "move" ? (
                <div
                  aria-label="Move history preview"
                  className="min-h-0 grow overflow-y-auto bg-surface px-4 pt-10 pb-16 sm:px-12"
                >
                  <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 rounded-lg border border-border bg-surface-elevated p-5">
                    <div className="flex items-center gap-2.5">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-accent/15 font-mono text-sm font-medium text-accent">
                        →
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs/4 font-medium text-text-muted">Moved / renamed</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-sm/5">
                          {selectedHistoryEntry.previousPath && (
                            <>
                              <span className="text-text-secondary">
                                {selectedHistoryEntry.previousPath}
                              </span>
                              <span className="text-text-muted" aria-hidden="true">
                                →
                              </span>
                            </>
                          )}
                          <span className="font-medium text-text-primary">
                            {selectedHistoryEntry.path}
                          </span>
                        </div>
                      </div>
                    </div>
                    <p className="text-xs/5 text-text-muted">
                      {workspace.files.includes(selectedHistoryEntry.path) ||
                      workspace.folders.includes(selectedHistoryEntry.path)
                        ? "This entry currently exists at the destination path."
                        : "This entry is no longer present at the destination path."}
                    </p>
                  </div>
                </div>
              ) : selectedHistoryEntry.kind === "delete" &&
                selectedHistoryEntry.diffLines.length === 0 ? (
                <div
                  aria-label="Delete history preview"
                  className="min-h-0 grow overflow-y-auto bg-surface px-4 pt-10 pb-16 sm:px-12"
                >
                  <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 rounded-lg border border-border bg-surface-elevated p-5">
                    <div className="flex items-center gap-2.5">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-danger-bg font-mono text-sm font-medium text-danger">
                        ×
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs/4 font-medium text-text-muted">
                          Moved to OS Trash
                        </div>
                        <div className="truncate font-mono text-sm/5 font-medium text-text-primary line-through decoration-danger/70">
                          {selectedHistoryEntry.path}
                        </div>
                      </div>
                    </div>
                    <p className="text-xs/5 text-text-muted">
                      This entry was moved to your system Trash.
                    </p>
                  </div>
                </div>
              ) : (
                <DiffView
                  diffLines={selectedHistoryEntry.diffLines}
                  isNewFile={
                    selectedHistoryEntry.kind === "create_file" &&
                    selectedHistoryEntry.beforeContent === null
                  }
                />
              )
            ) : workspace.openFile ? (
              <MarkdownEditor
                filePath={workspace.openFile.path}
                documentId={workspace.documentId}
                content={workspace.openFile.content}
                reloadVersion={workspace.reloadVersion}
                mode={editorMode}
                resolvedTheme={theme.resolvedTheme}
                revealTarget={workspace.searchRevealTarget}
                autoFocusTitle={workspace.autoFocusTitle}
                renameDisabled={activeExternalConflict?.deletedOnDisk === true}
                onChange={workspace.updateContent}
                onSave={() => void workspace.saveFile()}
                onRename={workspace.renameFile}
                onOpenExternalLink={handleOpenExternalLink}
              />
            ) : workspace.bootstrapping ? (
              <div className="flex min-h-0 grow bg-surface" />
            ) : !workspace.workspaceRoot ? (
              <EmptyWorkspace
                workspaces={workspace.workspaces}
                onNewWorkspace={() => setNewWorkspaceModalOpen(true)}
                onOpenFolder={() => void workspace.openFolder()}
                onSwitchWorkspace={(id) => void workspace.switchWorkspace(id)}
                onRemoveWorkspace={(id) => void workspace.removeWorkspace(id)}
              />
            ) : (
              <div className="flex min-h-0 grow flex-col items-center justify-center px-8 text-center">
                <p className="text-sm text-text-secondary">
                  Select a note from the sidebar to start writing.
                </p>
              </div>
            )}
          </main>

          {/* Slide-over utility panel for Search & History */}
          {workspace.workspaceRoot && utilityPanel !== null && (
            <aside
              aria-label={utilityPanel === "search" ? "Search in notes" : "Edit history"}
              className="flex h-full w-[300px] shrink-0 flex-col border-l border-border-subtle bg-surface-sidebar select-none max-md:absolute max-md:top-[44px] max-md:right-0 max-md:bottom-0 max-md:z-20 max-md:shadow-xl"
            >
              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3">
                <span className="text-xs/4 font-semibold tracking-[-0.01em] text-text-primary">
                  {utilityPanel === "search" ? "Search" : "History"}
                </span>
                <button
                  type="button"
                  onClick={() => setUtilityPanel(null)}
                  aria-label="Close panel"
                  title="Close panel (Esc)"
                  className="flex size-6 items-center justify-center rounded-[5px] text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                >
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M4 4l8 8M12 4l-8 8"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>

              {utilityPanel === "search" ? (
                <WorkspaceSearchPanel
                  query={searchQuery}
                  caseSensitive={searchCaseSensitive}
                  focusRequestId={searchFocusRequestId}
                  files={workspace.files}
                  activePath={workspace.openFile?.path ?? null}
                  activeContentHash={workspace.openFile?.contentHash ?? null}
                  onQueryChange={setSearchQuery}
                  onCaseSensitiveChange={setSearchCaseSensitive}
                  onSelectMatch={(relPath, line, range) =>
                    void workspace.openFileAtMatch(relPath, line, range)
                  }
                  onError={workspace.reportError}
                />
              ) : (
                <ProposalHistoryPanel
                  entries={workspace.proposalHistory}
                  activePath={workspace.openFile?.path ?? null}
                  selectedHistoryId={workspace.selectedHistoryId}
                  revertingHistoryId={workspace.revertingHistoryId}
                  onSelectEntry={(id) => void workspace.selectHistoryEntry(id)}
                  onRevertEntry={(id) => void workspace.revertHistoryEntry(id)}
                  onClearHistory={workspace.clearProposalHistory}
                />
              )}
            </aside>
          )}
        </div>
      </div>

      <AgentEditToast
        toasts={workspace.agentEditToasts}
        revertingHistoryId={workspace.revertingHistoryId}
        onUndo={(entryId) => void workspace.undoAgentEditToast(entryId)}
        onDismiss={workspace.dismissAgentEditToast}
      />

      {quickSwitcherOpen && workspace.workspaceRoot && (
        <QuickSwitcherModal
          files={workspace.files}
          recentFiles={workspace.recentFiles}
          activePath={workspace.openFile?.path ?? null}
          onSelectFile={(relPath) => {
            setSelectedFolderPath(null);
            void workspace.selectFile(relPath);
          }}
          onClose={() => setQuickSwitcherOpen(false)}
        />
      )}

      {settingsModalOpen && (
        <SettingsModal
          themePreference={theme.preference}
          systemTheme={theme.systemTheme}
          onChangeTheme={theme.setPreference}
          mcpStatus={workspace.mcpStatus}
          mcpBusy={workspace.mcpBusy}
          mcpAgents={workspace.mcpAgents}
          mcpAgentsLoading={workspace.mcpAgentsLoading}
          installingAgentId={workspace.installingAgentId}
          workspaceFiles={workspace.files}
          onToggleMcp={workspace.toggleMcp}
          onRetryMcp={workspace.retryMcp}
          onRegenerateMcpToken={workspace.regenerateMcpToken}
          onRefreshAgents={workspace.refreshMcpAgents}
          onInstallAgent={workspace.installMcpAgent}
          onClose={() => setSettingsModalOpen(false)}
        />
      )}

      {newWorkspaceModalOpen && (
        <NewWorkspaceModal
          defaultWorkspacesDir={workspace.defaultWorkspacesDir}
          onPickLocation={workspace.pickFolderLocation}
          onCreate={workspace.createWorkspace}
          onClose={() => setNewWorkspaceModalOpen(false)}
        />
      )}

      {workspace.unsavedSwitchGuard && (
        <UnsavedChangesDialog
          guard={workspace.unsavedSwitchGuard}
          activePath={workspace.openFile?.path ?? null}
          onCancel={workspace.cancelUnsavedSwitch}
          onDiscard={() => void workspace.confirmDiscardAndSwitch()}
        />
      )}

      {workspace.deleteConfirmGuard && (
        <DeleteConfirmDialog
          key={`${workspace.deleteConfirmGuard.impact.path}:${workspace.deleteConfirmGuard.isClean}`}
          guard={workspace.deleteConfirmGuard}
          busy={workspace.deleteBusy}
          onCancel={workspace.cancelDeleteConfirm}
          onConfirm={(options) => void workspace.confirmDeleteEntry(options)}
        />
      )}

      {workspace.revertConflictGuard && (
        <RevertConflictDialog
          key={`${workspace.revertConflictGuard.entry.id}:${workspace.revertConflictGuard.conflictReason}`}
          conflict={workspace.revertConflictGuard}
          busy={workspace.revertingHistoryId === workspace.revertConflictGuard.entry.id}
          onCancel={workspace.cancelRevertConflict}
          onConfirmForce={() => void workspace.confirmForceRevert()}
        />
      )}
    </div>
  );
}
