import { useRef } from "react";
import { BoardSvg } from "./Icons";
import { InlineFileTitle, type RenameOutcome } from "./InlineFileTitle";

interface BoardViewProps {
  readonly filePath: string;
  readonly documentId: number;
  readonly autoFocusTitle?: boolean;
  readonly renameDisabled?: boolean;
  readonly onRename: (newName: string) => Promise<RenameOutcome>;
}

export function BoardView({
  filePath,
  documentId,
  autoFocusTitle = false,
  renameDisabled = false,
  onRename,
}: BoardViewProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="shrink-0 border-b border-border-subtle px-6 py-3 sm:px-8">
        <div className="flex items-center gap-2">
          <span className="flex size-5 shrink-0 items-center justify-center text-text-muted">
            <BoardSvg size={16} strokeWidth={1.6} />
          </span>
          <div className="min-w-0 grow">
            <InlineFileTitle
              key={filePath}
              filePath={filePath}
              fileKind="board"
              documentId={documentId}
              autoFocusTitle={autoFocusTitle}
              disabled={renameDisabled}
              disabledReason="File was deleted on disk. Save local edits first to recreate it."
              onRename={onRename}
              onFocusEditor={() => canvasRef.current?.focus()}
            />
          </div>
        </div>
      </div>

      <div
        ref={canvasRef}
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center focus:outline-none"
      >
        <BoardSvg size={24} strokeWidth={1.5} className="text-text-muted" />
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium text-text-primary">Excalidraw board</p>
          <p className="text-xs/5 text-text-muted">Board canvas will render here.</p>
        </div>
      </div>
    </div>
  );
}
