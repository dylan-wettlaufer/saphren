import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { AgentEditToast } from "./components/AgentEditToast";
import { BoardView, type BoardActionsHandle, type BoardUiState } from "./components/BoardView";
import { ExternalConflictBanner } from "./components/ConflictBanner";
import { DeleteConfirmDialog } from "./components/DeleteConfirmDialog";
import { EmptyWorkspace } from "./components/EmptyWorkspace";
import { HistoryModal } from "./components/HistoryModal";
import { MarkdownEditor } from "./components/MarkdownEditor";
import { NewWorkspaceModal } from "./components/NewWorkspaceModal";
import { RevertConflictDialog } from "./components/RevertConflictDialog";
import { SearchModal } from "./components/SearchModal";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { Titlebar } from "./components/Titlebar";
import { Tooltip } from "./components/Tooltip";
import { UnsavedChangesDialog } from "./components/UnsavedChangesDialog";
import { useSidebarWidth } from "./hooks/useSidebarWidth";
import { useTheme } from "./hooks/useTheme";
import { useWorkspace } from "./hooks/useWorkspace";
import type { EditorMode } from "./types";
import { isMacPlatform } from "./utils/file-tree";

const EDITOR_MODE_STORAGE_KEY = "saphren:editor-mode";

interface SearchModalSeed {
  readonly openId: number;
  readonly initialQuery: string;
  readonly selectInitialQuery: boolean;
}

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
  const boardActionsRef = useRef<BoardActionsHandle | null>(null);
  const [boardState, setBoardState] = useState<BoardUiState>({
    gridModeEnabled: false,
    hasElements: false,
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [searchModalSeed, setSearchModalSeed] = useState<SearchModalSeed>({
    openId: 0,
    initialQuery: "",
    selectInitialQuery: false,
  });
  const [lastSearchQuery, setLastSearchQuery] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [selectedFolderPath, setSelectedFolderPath] = useState<string | null>(null);
  const [newWorkspaceModalOpen, setNewWorkspaceModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [dismissedMcpError, setDismissedMcpError] = useState<typeof workspace.mcpStatus.error>(null);
  const [editorMode, setEditorMode] = useState<EditorMode>(loadInitialEditorMode);
  const sidebarResize = useSidebarWidth(
    appContainerRef,
    Boolean(workspace.workspaceRoot && sidebarOpen),
  );

  const lastSearchQueryRef = useRef(lastSearchQuery);
  lastSearchQueryRef.current = lastSearchQuery;

  const {
    workspaceRoot,
    openFile,
    unsavedSwitchGuard,
    deleteConfirmGuard,
    revertConflictGuard,
    openFolder,
    createFile,
    saveFile,
    closeHistoryEntry,
  } = workspace;

  useEffect(() => {
    setSelectedFolderPath(null);
    setSearchModalOpen(false);
    setHistoryModalOpen(false);
    setLastSearchQuery("");
  }, [workspaceRoot]);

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

  const openSearchModal = useCallback(
    (options?: { preserveQuery?: boolean }) => {
      const preserve = Boolean(options?.preserveQuery);
      const seedQuery = preserve ? lastSearchQueryRef.current : "";
      setHistoryModalOpen(false);
      closeHistoryEntry();
      setSettingsModalOpen(false);
      setSearchModalSeed((prev) => ({
        openId: prev.openId + 1,
        initialQuery: seedQuery,
        selectInitialQuery: preserve && seedQuery.length > 0,
      }));
      setSearchModalOpen(true);
    },
    [closeHistoryEntry],
  );

  const closeHistoryModal = useCallback(() => {
    setHistoryModalOpen(false);
    closeHistoryEntry();
  }, [closeHistoryEntry]);

  const openHistoryModal = useCallback(() => {
    setSearchModalOpen(false);
    setSettingsModalOpen(false);
    setHistoryModalOpen(true);
  }, []);

  const handleOpenExternalLink = useCallback((url: string) => {
    void window.saphren.shell.openExternal(url);
  }, []);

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
        setSearchModalOpen(false);
        setHistoryModalOpen(false);
        closeHistoryEntry();
        setSettingsModalOpen((prev) => !prev);
        return;
      }

      if (settingsModalOpen) {
        return;
      }

      if ((key === "p" || key === "k") && isPrimaryMod && !event.shiftKey) {
        event.preventDefault();
        if (workspaceRoot) {
          if (searchModalOpen) {
            setSearchModalOpen(false);
          } else {
            openSearchModal({ preserveQuery: false });
          }
        }
        return;
      }

      if (key === "f" && isPrimaryMod && event.shiftKey) {
        event.preventDefault();
        if (workspaceRoot) {
          openSearchModal({ preserveQuery: true });
        }
        return;
      }

      if (key === "h" && isPrimaryMod && event.shiftKey) {
        event.preventDefault();
        if (workspaceRoot) {
          if (historyModalOpen) {
            closeHistoryModal();
          } else {
            openHistoryModal();
          }
        }
        return;
      }

      if (searchModalOpen || historyModalOpen) {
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

      if (key === "s" && openFile) {
        event.preventDefault();
        void saveFile();
        return;
      }

      if (
        key === "e" &&
        isPrimaryMod &&
        !event.shiftKey &&
        openFile &&
        openFile.kind === "markdown"
      ) {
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
    unsavedSwitchGuard,
    deleteConfirmGuard,
    revertConflictGuard,
    newWorkspaceModalOpen,
    searchModalOpen,
    historyModalOpen,
    settingsModalOpen,
    openFolder,
    handleCreateNewNote,
    saveFile,
    closeHistoryEntry,
    openSearchModal,
    openHistoryModal,
    closeHistoryModal,
    toggleEditorMode,
  ]);

  const activeExternalConflict =
    openFile &&
    (openFile.hasExternalConflict || workspace.externalConflict?.path === openFile.path)
      ? workspace.externalConflict ?? { path: openFile.path, deletedOnDisk: false }
      : null;

  const isBoardOpen = workspace.openFile?.kind === "board";
  const hasVisibleBanner = Boolean(
    (workspace.mcpStatus.error && workspace.mcpStatus.error !== dismissedMcpError) ||
      workspace.workspaceNotice ||
      workspace.errorMessage ||
      activeExternalConflict,
  );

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
          fileNodes={workspace.fileNodes}
          activePath={workspace.openFile?.path ?? null}
          selectedFolderPath={selectedFolderPath}
          sidebarResize={sidebarResize}
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
          onOpenSettings={() => setSettingsModalOpen(true)}
          onSelectFile={(path) => void workspace.selectFile(path)}
          onSelectFolder={setSelectedFolderPath}
          onCreateFile={(parentDir) => workspace.createFile(parentDir)}
          onCreateBoard={(parentDir) => workspace.createFile(parentDir, { kind: "board" })}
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

      <div className="relative isolate flex min-h-0 min-w-0 grow flex-col bg-surface">
        <Titlebar
          workspaceRoot={workspace.workspaceRoot}
          workspaceName={workspace.activeWorkspaceName}
          openFile={workspace.openFile}
          documentId={workspace.documentId}
          autoFocusTitle={workspace.autoFocusTitle}
          renameDisabled={activeExternalConflict?.deletedOnDisk === true}
          saveError={workspace.activeSaveError}
          sidebarOpen={sidebarOpen}
          editorMode={editorMode}
          boardState={boardState}
          onRenameBoard={workspace.renameFile}
          onExportBoardPng={() => void boardActionsRef.current?.exportPng()}
          onExportBoardSvg={() => void boardActionsRef.current?.exportSvg()}
          onZoomBoardToFit={() => boardActionsRef.current?.zoomToFit()}
          onToggleBoardGrid={() => boardActionsRef.current?.toggleGrid()}
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
          onOpenSearch={() => openSearchModal({ preserveQuery: false })}
          onOpenHistory={openHistoryModal}
          onToggleEditorMode={toggleEditorMode}
        />

        <main className="relative flex min-h-0 min-w-0 grow flex-col bg-surface">
          {hasVisibleBanner && (
            <div
              className={
                isBoardOpen
                  ? "relative z-10 mt-[44px] flex shrink-0 flex-col bg-surface/95 backdrop-blur-md"
                  : "flex shrink-0 flex-col"
              }
            >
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
                    <Tooltip label="Dismiss">
                      <button
                        type="button"
                        onClick={() => setDismissedMcpError(workspace.mcpStatus.error)}
                        aria-label="Dismiss MCP notice"
                        className="rounded px-1.5 py-0.5 text-conflict-title transition-colors duration-150 hover:bg-surface-hover"
                      >
                        ×
                      </button>
                    </Tooltip>
                  </div>
                </div>
              )}

              {workspace.workspaceNotice && (
                <div
                  role="status"
                  className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-conflict-bg px-4 py-2 text-xs/4 text-conflict-text sm:px-6"
                >
                  <span>{workspace.workspaceNotice}</span>
                  <Tooltip label="Dismiss">
                    <button
                      type="button"
                      onClick={workspace.dismissWorkspaceNotice}
                      aria-label="Dismiss notice"
                      className="rounded px-1.5 py-0.5 text-conflict-title transition-colors duration-150 hover:bg-surface-hover"
                    >
                      ×
                    </button>
                  </Tooltip>
                </div>
              )}

              {workspace.errorMessage && (
                <div
                  role="alert"
                  className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-danger-bg px-4 py-2 text-xs/4 text-danger-text sm:px-6"
                >
                  <span>{workspace.errorMessage}</span>
                  <Tooltip label="Dismiss">
                    <button
                      type="button"
                      onClick={workspace.clearError}
                      aria-label="Dismiss error"
                      className="rounded px-1.5 py-0.5 text-danger transition-colors duration-150 hover:bg-danger-bg-hover"
                    >
                      ×
                    </button>
                  </Tooltip>
                </div>
              )}

              {activeExternalConflict && (
                <ExternalConflictBanner
                  conflict={activeExternalConflict}
                  onReloadFromDisk={() => void workspace.reloadFileFromDisk()}
                  onKeepLocal={() => void workspace.saveFile({ force: true })}
                  onCloseAndDiscard={() => void workspace.closeFile({ discardDirty: true })}
                />
              )}
            </div>
          )}

          {workspace.openFile ? (
            isBoardOpen ? (
              <div className="absolute inset-0 flex flex-col">
                <BoardView
                  filePath={workspace.openFile.path}
                  documentId={workspace.documentId}
                  content={workspace.openFile.content}
                  reloadVersion={workspace.reloadVersion}
                  resolvedTheme={theme.resolvedTheme}
                  actionsRef={boardActionsRef}
                  onBoardStateChange={setBoardState}
                  onChange={workspace.updateContent}
                  onOpenExternalLink={handleOpenExternalLink}
                  onError={workspace.reportError}
                />
              </div>
            ) : (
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
            )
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
                Select a note or board from the sidebar to get started.
              </p>
            </div>
          )}
        </main>
      </div>

      <AgentEditToast
        toasts={workspace.agentEditToasts}
        revertingHistoryId={workspace.revertingHistoryId}
        onUndo={(entryId) => void workspace.undoAgentEditToast(entryId)}
        onDismiss={workspace.dismissAgentEditToast}
      />

      {searchModalOpen && workspace.workspaceRoot && (
        <SearchModal
          key={searchModalSeed.openId}
          initialQuery={searchModalSeed.initialQuery}
          selectInitialQuery={searchModalSeed.selectInitialQuery}
          caseSensitive={searchCaseSensitive}
          files={workspace.files}
          recentFiles={workspace.recentFiles}
          activePath={workspace.openFile?.path ?? null}
          activeContentHash={workspace.openFile?.contentHash ?? null}
          onQueryPersist={setLastSearchQuery}
          onCaseSensitiveChange={setSearchCaseSensitive}
          onSelectFile={(relPath) => {
            setSelectedFolderPath(null);
            void workspace.selectFile(relPath);
          }}
          onSelectMatch={(relPath, line, range) => {
            setSelectedFolderPath(null);
            void workspace.openFileAtMatch(relPath, line, range);
          }}
          onError={workspace.reportError}
          onClose={() => setSearchModalOpen(false)}
        />
      )}

      {historyModalOpen && workspace.workspaceRoot && (
        <HistoryModal
          entries={workspace.proposalHistory}
          files={workspace.files}
          folders={workspace.folders}
          activePath={workspace.openFile?.path ?? null}
          selectedHistoryId={workspace.selectedHistoryId}
          selectedHistoryEntry={workspace.selectedHistoryEntry}
          historyLoading={workspace.historyLoading}
          revertingHistoryId={workspace.revertingHistoryId}
          hasConflictDialogOpen={workspace.revertConflictGuard !== null}
          onSelectEntry={(id) => void workspace.selectHistoryEntry(id)}
          onRevertEntry={(id) => void workspace.revertHistoryEntry(id)}
          onOpenFile={(relPath) => {
            setSelectedFolderPath(null);
            void workspace.selectFile(relPath);
          }}
          onClearHistory={workspace.clearProposalHistory}
          onClose={closeHistoryModal}
        />
      )}

      {settingsModalOpen && (
        <SettingsModal
          hasWorkspace={workspace.workspaceRoot !== null}
          themePreference={theme.preference}
          onChangeTheme={theme.setPreference}
          mcpStatus={workspace.mcpStatus}
          mcpBusy={workspace.mcpBusy}
          mcpAgents={workspace.mcpAgents}
          mcpAgentsLoading={workspace.mcpAgentsLoading}
          installingAgentId={workspace.installingAgentId}
          workspaceFiles={workspace.files}
          trashItems={workspace.trashItems}
          trashLoading={workspace.trashLoading}
          onToggleMcp={workspace.toggleMcp}
          onRetryMcp={workspace.retryMcp}
          onRegenerateMcpToken={workspace.regenerateMcpToken}
          onRefreshAgents={workspace.refreshMcpAgents}
          onInstallAgent={workspace.installMcpAgent}
          onRefreshTrash={workspace.refreshTrash}
          onRestoreTrashItem={workspace.restoreTrashItem}
          onDeleteTrashItemPermanently={workspace.deleteTrashItemPermanently}
          onEmptyTrash={workspace.emptyTrash}
          onOpenRestoredFile={(relPath) => {
            setSelectedFolderPath(null);
            void workspace.selectFile(relPath);
          }}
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
