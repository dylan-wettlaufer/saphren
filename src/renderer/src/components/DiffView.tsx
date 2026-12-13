import { useMemo } from "react";
import type { DiffLine } from "@shared/ipc";

interface DiffViewProps {
  diffLines: readonly DiffLine[];
  isNewFile?: boolean;
  embedded?: boolean;
}

interface NumberedDiffRow {
  readonly key: number;
  readonly type: DiffLine["type"];
  readonly lineNumber: number;
  readonly value: string;
}

export function DiffView({ diffLines, isNewFile = false, embedded = false }: DiffViewProps) {
  const { rows, hasChanges } = useMemo(() => {
    let oldLine = 0;
    let newLine = 0;
    let changed = false;
    const mapped: NumberedDiffRow[] = [];

    for (let i = 0; i < diffLines.length; i += 1) {
      const line = diffLines[i]!;
      if (line.type === "removed") {
        oldLine += 1;
        changed = true;
        mapped.push({ key: i, type: line.type, lineNumber: oldLine, value: line.value });
      } else if (line.type === "added") {
        newLine += 1;
        changed = true;
        mapped.push({ key: i, type: line.type, lineNumber: newLine, value: line.value });
      } else {
        oldLine += 1;
        newLine += 1;
        mapped.push({ key: i, type: line.type, lineNumber: newLine, value: line.value });
      }
    }

    return { rows: mapped, hasChanges: changed };
  }, [diffLines]);

  return (
    <div
      aria-label="Inline diff view"
      className={
        embedded
          ? "min-h-0 grow overflow-y-auto bg-surface px-4 py-5 sm:px-6"
          : "min-h-0 grow overflow-y-auto bg-surface px-4 pt-8 pb-16 sm:px-12 sm:pt-10"
      }
    >
      <div
        className={
          embedded
            ? "flex w-full flex-col font-mono"
            : "mx-auto flex w-full max-w-[784px] flex-col font-mono"
        }
      >
        {!hasChanges && (
          <div className="mb-4 rounded-[5px] border border-border bg-surface-elevated px-3 py-2 font-sans text-xs/5 text-text-muted">
            {isNewFile
              ? "This edit creates an empty Markdown file."
              : "This edit matches the previous content with no line changes."}
          </div>
        )}

        {rows.map((row) => {
          if (row.type === "removed") {
            return (
              <div
                key={row.key}
                className="flex min-h-6 border-l-2 border-l-diff-remove/70 bg-diff-remove-bg"
              >
                <span className="w-10 shrink-0 text-right text-xs/6 text-diff-remove-line select-none">
                  {row.lineNumber}
                </span>
                <span className="w-6 shrink-0 text-center text-sm/6 text-diff-remove select-none">
                  −
                </span>
                <span className="min-w-0 grow pr-4 text-sm/6 break-words whitespace-pre-wrap text-diff-remove-text">
                  {row.value.length > 0 ? row.value : " "}
                </span>
              </div>
            );
          }

          if (row.type === "added") {
            return (
              <div
                key={row.key}
                className="flex min-h-6 border-l-2 border-l-diff-add/70 bg-diff-add-bg"
              >
                <span className="w-10 shrink-0 text-right text-xs/6 text-diff-add-line select-none">
                  {row.lineNumber}
                </span>
                <span className="w-6 shrink-0 text-center text-sm/6 text-diff-add select-none">
                  +
                </span>
                <span className="min-w-0 grow pr-4 text-sm/6 break-words whitespace-pre-wrap text-diff-add-text">
                  {row.value.length > 0 ? row.value : " "}
                </span>
              </div>
            );
          }

          return (
            <div key={row.key} className="flex min-h-6 border-l-2 border-l-transparent">
              <span className="w-10 shrink-0 text-right text-xs/6 text-text-faint select-none">
                {row.lineNumber}
              </span>
              <span className="w-6 shrink-0 select-none" />
              <span className="min-w-0 grow pr-4 text-sm/6 break-words whitespace-pre-wrap text-text-body">
                {row.value.length > 0 ? row.value : " "}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
