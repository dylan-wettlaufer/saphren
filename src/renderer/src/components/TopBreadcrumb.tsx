import { Fragment, useMemo } from "react";
import type { OpenFileBuffer } from "@shared/ipc";
import { getWorkspaceName } from "@renderer/lib/file-tree";

interface TopBreadcrumbProps {
  readonly workspaceRoot: string;
  readonly openFile: OpenFileBuffer | null;
  readonly notice: string | null;
  readonly onDismissNotice: () => void;
}

export function TopBreadcrumb({
  workspaceRoot,
  openFile,
  notice,
  onDismissNotice,
}: TopBreadcrumbProps) {
  const workspaceName = useMemo(() => getWorkspaceName(workspaceRoot), [workspaceRoot]);
  const segments = useMemo(() => {
    if (!openFile) {
      return [];
    }
    return openFile.path.split("/").filter((segment) => segment.length > 0);
  }, [openFile]);

  return (
    <header className="flex h-10 shrink-0 select-none items-center justify-between gap-4 border-b border-border-subtle bg-canvas px-5">
      <div className="flex min-w-0 items-center gap-1.5 text-[13px] leading-4">
        <span className="shrink-0 text-text-muted">{workspaceName}</span>
        {segments.map((segment, index) => {
          const isLast = index === segments.length - 1;
          return (
            <Fragment key={`${segment}-${index}`}>
              <span className="shrink-0 text-text-faint">/</span>
              <span
                className={
                  isLast
                    ? "truncate font-medium text-text-primary"
                    : "shrink-0 text-text-muted"
                }
              >
                {segment}
              </span>
            </Fragment>
          );
        })}
        {openFile?.isDirty && (
          <span
            className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full bg-status-amber"
            title="Unsaved changes"
            aria-label="Unsaved changes"
          />
        )}
      </div>

      {notice && (
        <div
          role="status"
          className="flex max-w-[420px] shrink-0 items-center gap-2 rounded-[5px] border border-border-control bg-sidebar px-2.5 py-1 text-[12px] leading-4 text-text-body"
        >
          <span className="truncate">{notice}</span>
          <button
            type="button"
            onClick={onDismissNotice}
            aria-label="Dismiss notice"
            className="shrink-0 cursor-pointer text-text-muted transition-colors hover:text-text-primary"
          >
            ×
          </button>
        </div>
      )}
    </header>
  );
}
