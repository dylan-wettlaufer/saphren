import { useState } from "react";
import { EmptyWorkspace } from "./components/EmptyWorkspace";
import { MarkdownEditor } from "./components/MarkdownEditor";
import { Sidebar } from "./components/Sidebar";
import { StatusBar, type CursorPosition } from "./components/StatusBar";
import { TopBreadcrumb } from "./components/TopBreadcrumb";
import { UnsavedChangesModal } from "./components/UnsavedChangesModal";
import { useWorkspace } from "./hooks/useWorkspace";

const DEFAULT_CURSOR: CursorPosition = { line: 1, col: 1 };

export default function App() {
  const {
    workspaceRoot,
    files,
    openFile,
    reloadVersion,
    mcpStatus,
    pendingNavigation,
    notice,
    isSaving,
    openFolder,
    selectFile,
    updateEditorContent,
    saveActiveFile,
    confirmSaveAndSwitch,
    confirmDiscardAndSwitch,
    cancelPendingNavigation,
    clearNotice,
  } = useWorkspace();

  const [cursor, setCursor] = useState<CursorPosition>(DEFAULT_CURSOR);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-text-primary">
      {workspaceRoot === null ? (
        <EmptyWorkspace onOpenFolder={() => void openFolder()} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <Sidebar
            workspaceRoot={workspaceRoot}
            files={files}
            activeFilePath={openFile?.path ?? null}
            onSelectFile={(relPath) => void selectFile(relPath)}
            onOpenFolder={() => void openFolder()}
          />

          <main className="flex min-w-0 flex-1 flex-col bg-canvas">
            <TopBreadcrumb
              workspaceRoot={workspaceRoot}
              openFile={openFile}
              notice={notice}
              onDismissNotice={clearNotice}
            />

            {openFile ? (
              <MarkdownEditor
                filePath={openFile.path}
                content={openFile.content}
                reloadVersion={reloadVersion}
                onChange={updateEditorContent}
                onSave={() => void saveActiveFile()}
                onCursorChange={setCursor}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center bg-canvas px-6 select-none">
                <p className="text-[13px] text-text-muted">
                  {files.length === 0
                    ? "No Markdown files found in this folder."
                    : "Select a file from the sidebar to start editing."}
                </p>
              </div>
            )}
          </main>
        </div>
      )}

      <StatusBar
        mcpStatus={mcpStatus}
        openFile={openFile}
        cursor={cursor}
        isSaving={isSaving}
      />

      {pendingNavigation && openFile && (
        <UnsavedChangesModal
          filePath={openFile.path}
          isSaving={isSaving}
          onSaveAndSwitch={() => void confirmSaveAndSwitch()}
          onDiscard={() => void confirmDiscardAndSwitch()}
          onCancel={cancelPendingNavigation}
        />
      )}
    </div>
  );
}
