import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  AcceptAllNoticeBanner,
  ExternalConflictBanner,
  StaleProposalConflictBanner,
} from "./components/ConflictBanner";
import { DeleteConfirmDialog } from "./components/DeleteConfirmDialog";
import { DiffView } from "./components/DiffView";
import { EmptyWorkspace } from "./components/EmptyWorkspace";
import { MarkdownEditor } from "./components/MarkdownEditor";
import { NewWorkspaceModal } from "./components/NewWorkspaceModal";
import { ProposalBanner } from "./components/ProposalBanner";
import { ProposalHistoryBanner } from "./components/ProposalHistoryBanner";
import { QuickSwitcherModal } from "./components/QuickSwitcherModal";
import { RevertConflictDialog } from "./components/RevertConflictDialog";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Titlebar } from "./components/Titlebar";
import { UnsavedChangesDialog } from "./components/UnsavedChangesDialog";
import { useSidebarWidth } from "./hooks/useSidebarWidth";
import { useWorkspace } from "./hooks/useWorkspace";
import type { CursorPosition, EditorMode, SidebarMode } from "./types";
import { getAncestorFolderPaths, isMacPlatform } from "./utils/file-tree";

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
  const workspace = useWorkspace();
  const appContainerRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState<CursorPosition>({ line: 1, column: 1 });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("files");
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
    setSidebarMode("files");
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

  const handleOpenExternalLink = useCallback((url: string) => {
    void window.saphren.shell.openExternal(url);
  }, []);

  const {
    workspaceRoot,
    openFile,
    reviewingProposal,
    activeProposal,
    selectedHistoryEntry,
    proposalViewMode,
    unsavedSwitchGuard,
    deleteConfirmGuard,
    revertConflictGuard,
    proposalBusy,
    openFolder,
    createFile,
    saveFile,
    acceptProposal,
    rejectProposal,
    closeHistoryEntry,
  } = workspace;
  const isReviewingCreation = reviewingProposal !== null;
  const isViewingHistory = selectedHistoryEntry !== null;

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
        !event.shiftKey &&
        isViewingHistory
      ) {
        event.preventDefault();
        closeHistoryEntry();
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
        setQuickSwitcherOpen(false);
        setSettingsModalOpen((prev) => !prev);
        return;
      }

      if (settingsModalOpen) {
        return;
      }

      if (key === "p" && isPrimaryMod && !event.shiftKey) {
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
          setSidebarOpen(true);
          setSidebarMode("search");
          setSearchFocusRequestId((id) => id + 1);
        }
        return;
      }

      if (key === "h" && isPrimaryMod && event.shiftKey) {
        event.preventDefault();
        if (workspaceRoot) {
          setQuickSwitcherOpen(false);
          setSidebarOpen(true);
          setSidebarMode("history");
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
        void createFile(selectedFolderPath ?? undefined).then((createdPath) => {
          if (createdPath) {
            setSelectedFolderPath(null);
          }
        });
        return;
      }

      if (isViewingHistory) {
        return;
      }

      if (key === "s" && openFile && !isReviewingCreation) {
        event.preventDefault();
        void saveFile();
        return;
      }

      if (
        key === "e" &&
        isPrimaryMod &&
        !event.shiftKey &&
        openFile &&
        !isReviewingCreation &&
        !(activeProposal && proposalViewMode === "diff")
      ) {
        event.preventDefault();
        toggleEditorMode();
        return;
      }

      if (activeProposal && proposalViewMode === "diff" && !proposalBusy) {
        if (event.key === "Enter" && activeProposal.kind !== "delete") {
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
    workspaceRoot,
    selectedFolderPath,
    openFile,
    isReviewingCreation,
    isViewingHistory,
    activeProposal,
    proposalViewMode,
    unsavedSwitchGuard,
    deleteConfirmGuard,
    revertConflictGuard,
    newWorkspaceModalOpen,
    quickSwitcherOpen,
    settingsModalOpen,
    proposalBusy,
    openFolder,
    createFile,
    saveFile,
    acceptProposal,
    rejectProposal,
    closeHistoryEntry,
    toggleEditorMode,
  ]);

  const activeStructuralProposal =
    reviewingProposal ??
    (workspace.activeProposal &&
    (workspace.activeProposal.kind === "move" || workspace.activeProposal.kind === "delete")
      ? workspace.activeProposal
      : null);
  const showDiffView = Boolean(activeProposal && proposalViewMode === "diff");
  const activeExternalConflict =
    !isReviewingCreation &&
    openFile &&
    (openFile.hasExternalConflict || workspace.externalConflict?.path === openFile.path)
      ? workspace.externalConflict ?? { path: openFile.path, deletedOnDisk: false }
      : null;

  const missingParentsForPreview =
    activeStructuralProposal?.kind === "create_folder"
      ? getAncestorFolderPaths(activeStructuralProposal.path).filter(
          (ancestor) => !workspace.folders.includes(ancestor),
        )
      : activeStructuralProposal?.kind === "move"
        ? activeStructuralProposal.missingParents ?? []
        : [];
  const batchAcceptableCount = workspace.proposals.filter((p) => p.kind !== "delete").length;

  return (
    <div
      ref={appContainerRef}
      style={{ "--sidebar-width": `${sidebarResize.width}px` } as CSSProperties}
      className="relative flex h-screen w-screen flex-col overflow-hidden bg-surface text-text-primary"
    >
      <Titlebar
        workspaceRoot={workspace.workspaceRoot}
        workspaceName={workspace.activeWorkspaceName}
        openFile={workspace.openFile}
        previewPath={activeStructuralProposal?.path ?? null}
        previewProposalKind={activeStructuralProposal?.kind ?? null}
        historyPreviewPath={selectedHistoryEntry?.path ?? null}
        saveError={workspace.activeSaveError}
        pendingCount={workspace.proposals.length}
        batchAcceptableCount={batchAcceptableCount}
        conflictCount={workspace.staleConflicts.size}
        proposalBusy={workspace.proposalBusy}
        sidebarOpen={sidebarOpen}
        sidebarMode={sidebarMode}
        sidebarResize={sidebarResize}
        onSidebarModeChange={(mode) => {
          setSidebarMode(mode);
          if (mode === "search") {
            setSearchFocusRequestId((id) => id + 1);
          }
        }}
        onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
        onJumpToNextPending={() => void workspace.jumpToNextPending()}
        onAcceptAll={() => void workspace.acceptAllProposals()}
      />

      <div className="flex min-h-0 grow">
        {workspace.workspaceRoot && sidebarOpen && (
          <Sidebar
            key={workspace.workspaceRoot}
            workspaceRoot={workspace.workspaceRoot}
            activeWorkspaceId={workspace.activeWorkspaceId}
            activeWorkspaceName={workspace.activeWorkspaceName}
            workspaces={workspace.workspaces}
            files={workspace.files}
            folders={workspace.folders}
            proposals={workspace.proposals}
            proposalHistory={workspace.proposalHistory}
            selectedHistoryId={workspace.selectedHistoryId}
            revertingHistoryId={workspace.revertingHistoryId}
            activePath={workspace.openFile?.path ?? null}
            selectedProposalId={workspace.selectedProposalId}
            activeContentHash={workspace.openFile?.contentHash ?? null}
            selectedFolderPath={selectedFolderPath}
            lastAcceptedFolder={workspace.lastAcceptedFolder}
            sidebarMode={sidebarMode}
            searchFocusRequestId={searchFocusRequestId}
            proposalsByPath={workspace.proposalsByPath}
            staleConflicts={workspace.staleConflicts}
            sidebarResize={sidebarResize}
            onOpenSettings={() => setSettingsModalOpen(true)}
            onSelectFile={(path) => void workspace.selectFile(path)}
            onSelectProposal={(id) => void workspace.selectProposal(id)}
            onSelectHistoryEntry={(id) => void workspace.selectHistoryEntry(id)}
            onRevertHistoryEntry={(id) => void workspace.revertHistoryEntry(id)}
            onClearProposalHistory={workspace.clearProposalHistory}
            onSelectSearchMatch={(relPath, line, range) =>
              void workspace.openFileAtMatch(relPath, line, range)
            }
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

          {workspace.acceptAllNotice && (
            <AcceptAllNoticeBanner
              notice={workspace.acceptAllNotice}
              onSelectFile={(path) => void workspace.selectProposalOrFileByPath(path)}
              onDismiss={workspace.dismissAcceptAllNotice}
            />
          )}

          {!isViewingHistory && activeExternalConflict && (
            <ExternalConflictBanner
              conflict={activeExternalConflict}
              onReloadFromDisk={() => void workspace.reloadFileFromDisk()}
              onKeepLocal={() => void workspace.saveFile({ force: true })}
              onCloseAndDiscard={() => void workspace.closeFile({ discardDirty: true })}
            />
          )}

          {!isViewingHistory && workspace.activeProposal && (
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

          {!isViewingHistory && workspace.activeProposal && workspace.activeStaleConflict && (
            <StaleProposalConflictBanner
              conflict={workspace.activeStaleConflict}
              busy={workspace.proposalBusy}
              onKeepMyEdits={() => void workspace.rejectProposal(workspace.activeProposal!.id)}
              onOverwriteWithProposal={() =>
                void workspace.acceptProposal(workspace.activeProposal!.id, true)
              }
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
                aria-label="Accepted folder history preview"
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
                aria-label="Accepted move history preview"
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
                aria-label="Accepted delete history preview"
                className="min-h-0 grow overflow-y-auto bg-surface px-4 pt-10 pb-16 sm:px-12"
              >
                <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 rounded-lg border border-border bg-surface-elevated p-5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-danger-bg font-mono text-sm font-medium text-danger">
                      ×
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs/4 font-medium text-text-muted">Moved to OS Trash</div>
                      <div className="truncate font-mono text-sm/5 font-medium text-text-primary line-through decoration-danger/70">
                        {selectedHistoryEntry.path}
                      </div>
                    </div>
                  </div>
                  <p className="text-xs/5 text-text-muted">
                    This entry was moved to your system Trash when the proposal was accepted.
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
          ) : activeStructuralProposal ? (
            activeStructuralProposal.kind === "create_file" ? (
              <DiffView diffLines={activeStructuralProposal.diffLines} isNewFile />
            ) : activeStructuralProposal.kind === "move" ? (
              <div
                aria-label="Move proposal preview"
                className="min-h-0 grow overflow-y-auto bg-surface px-4 pt-10 pb-16 sm:px-12"
              >
                <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 rounded-lg border border-border bg-surface-elevated p-5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-accent/15 font-mono text-sm font-medium text-accent">
                      →
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs/4 font-medium text-text-muted">
                        {activeStructuralProposal.entryKind === "folder"
                          ? "Folder move / rename"
                          : "File move / rename"}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-sm/5">
                        <span className="text-text-secondary">
                          {activeStructuralProposal.path}
                          {activeStructuralProposal.entryKind === "folder" ? "/" : ""}
                        </span>
                        <span className="text-text-muted" aria-hidden="true">
                          →
                        </span>
                        <span className="font-medium text-text-primary">
                          {activeStructuralProposal.targetPath}
                          {activeStructuralProposal.entryKind === "folder" ? "/" : ""}
                        </span>
                      </div>
                    </div>
                  </div>

                  {missingParentsForPreview.length > 0 && (
                    <div className="rounded-[5px] border border-border bg-surface px-3 py-2.5 text-xs/5 text-text-secondary">
                      <div className="font-medium text-text-primary">
                        Missing parent folders will be created on accept:
                      </div>
                      <ul className="mt-1 flex flex-col gap-0.5 font-mono text-text-muted">
                        {missingParentsForPreview.map((parent) => (
                          <li key={parent}>{parent}/</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <p className="text-xs/5 text-text-muted">
                    No files or folders have been moved on disk yet. Accepting saves any unsaved
                    edits and moves this{" "}
                    {activeStructuralProposal.entryKind === "folder" ? "folder" : "file"} inside
                    the workspace.
                  </p>
                </div>
              </div>
            ) : activeStructuralProposal.kind === "delete" ? (
              <div
                aria-label="Delete proposal preview"
                className="min-h-0 grow overflow-y-auto bg-surface px-4 pt-10 pb-16 sm:px-12"
              >
                <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 rounded-lg border border-border bg-surface-elevated p-5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-danger-bg font-mono text-sm font-medium text-danger">
                      ×
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs/4 font-medium text-text-muted">
                        {activeStructuralProposal.entryKind === "folder"
                          ? "Folder scheduled for OS Trash"
                          : "File scheduled for OS Trash"}
                      </div>
                      <div className="truncate font-mono text-sm/5 font-medium text-text-primary line-through decoration-danger/70">
                        {activeStructuralProposal.path}
                        {activeStructuralProposal.entryKind === "folder" ? "/" : ""}
                      </div>
                    </div>
                  </div>

                  {activeStructuralProposal.entryKind === "folder" ? (
                    activeStructuralProposal.deleteSummary &&
                    (activeStructuralProposal.deleteSummary.fileCount > 0 ||
                      activeStructuralProposal.deleteSummary.folderCount > 0) ? (
                      <div className="rounded-[5px] border border-danger-border bg-danger-bg px-3.5 py-2.5 text-xs/5 text-danger-text">
                        <div className="font-medium">
                          Non-empty folder:{" "}
                          {activeStructuralProposal.deleteSummary.fileCount}{" "}
                          {activeStructuralProposal.deleteSummary.fileCount === 1
                            ? "file"
                            : "files"}
                          {activeStructuralProposal.deleteSummary.folderCount > 0
                            ? ` and ${activeStructuralProposal.deleteSummary.folderCount} ${
                                activeStructuralProposal.deleteSummary.folderCount === 1
                                  ? "subfolder"
                                  : "subfolders"
                              }`
                            : ""}{" "}
                          inside will be moved to your system Trash.
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-[5px] border border-border bg-surface px-3.5 py-2.5 text-xs/5 text-text-secondary">
                        This folder is empty.
                      </div>
                    )
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      <div className="text-xs/4 font-medium text-text-muted">File preview</div>
                      <pre className="max-h-[420px] overflow-auto rounded-[5px] border border-border bg-surface p-3.5 font-mono text-xs/5 whitespace-pre-wrap break-words text-text-secondary">
                        {activeStructuralProposal.deletePreviewContent &&
                        activeStructuralProposal.deletePreviewContent.length > 0
                          ? activeStructuralProposal.deletePreviewContent
                          : "(Empty file)"}
                      </pre>
                    </div>
                  )}

                  <p className="text-xs/5 text-text-muted">
                    Nothing has been deleted yet. Confirming moves this{" "}
                    {activeStructuralProposal.entryKind === "folder" ? "folder" : "file"} to your
                    system Trash so it remains recoverable.
                  </p>
                </div>
              </div>
            ) : (
              <div
                aria-label="New folder proposal preview"
                className="min-h-0 grow overflow-y-auto bg-surface px-4 pt-10 pb-16 sm:px-12"
              >
                <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4 rounded-lg border border-border bg-surface-elevated p-5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-diff-add-bg font-mono text-sm font-medium text-diff-add">
                      +
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs/4 font-medium text-text-muted">Target folder</div>
                      <div className="truncate font-mono text-sm/5 font-medium text-text-primary">
                        {activeStructuralProposal.path}/
                      </div>
                    </div>
                  </div>

                  {missingParentsForPreview.length > 0 && (
                    <div className="rounded-[5px] border border-border bg-surface px-3 py-2.5 text-xs/5 text-text-secondary">
                      <div className="font-medium text-text-primary">
                        Missing parent folders will also be created:
                      </div>
                      <ul className="mt-1 flex flex-col gap-0.5 font-mono text-text-muted">
                        {missingParentsForPreview.map((parent) => (
                          <li key={parent}>{parent}/</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <p className="text-xs/5 text-text-muted">
                    No folders have been created on disk yet. Accept this proposal to create the
                    directory inside the workspace.
                  </p>
                </div>
              </div>
            )
          ) : workspace.openFile ? (
            showDiffView && workspace.activeProposal ? (
              <DiffView diffLines={workspace.activeProposal.diffLines} />
            ) : (
              <MarkdownEditor
                filePath={workspace.openFile.path}
                documentId={workspace.documentId}
                content={workspace.openFile.content}
                reloadVersion={workspace.reloadVersion}
                mode={editorMode}
                revealTarget={workspace.searchRevealTarget}
                autoFocusTitle={workspace.autoFocusTitle}
                renameDisabled={activeExternalConflict?.deletedOnDisk === true}
                onChange={workspace.updateContent}
                onSave={() => void workspace.saveFile()}
                onRename={workspace.renameFile}
                onCursorChange={setCursor}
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
            </div>
          )}
          </main>

          <StatusBar
            openFile={workspace.openFile}
            saveError={workspace.activeSaveError}
            hasActiveProposal={workspace.activeProposal !== null}
            activeProposalKind={workspace.activeProposal?.kind ?? null}
            isReviewingCreation={activeStructuralProposal !== null}
            isViewingHistory={isViewingHistory}
            proposalViewMode={workspace.proposalViewMode}
            hasActiveStaleConflict={workspace.activeStaleConflict !== null}
            editorMode={editorMode}
            cursor={cursor}
            onToggleEditorMode={toggleEditorMode}
          />
        </div>
      </div>

      {quickSwitcherOpen && workspace.workspaceRoot && (
        <QuickSwitcherModal
          files={workspace.files}
          recentFiles={workspace.recentFiles}
          activePath={workspace.openFile?.path ?? null}
          proposalsByPath={workspace.proposalsByPath}
          staleConflicts={workspace.staleConflicts}
          onSelectFile={(relPath) => {
            setSelectedFolderPath(null);
            void workspace.selectFile(relPath);
          }}
          onClose={() => setQuickSwitcherOpen(false)}
        />
      )}

      {settingsModalOpen && (
        <SettingsModal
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
