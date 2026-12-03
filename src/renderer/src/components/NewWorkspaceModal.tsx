import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { formatWorkspaceRoot } from "../utils/file-tree";

export interface CreateWorkspaceOutcome {
  readonly ok: boolean;
  readonly error?: string;
  readonly guarded?: boolean;
}

interface NewWorkspaceModalProps {
  defaultWorkspacesDir: string;
  onPickLocation: () => Promise<string | null>;
  onCreate: (name: string, parentDir?: string) => Promise<CreateWorkspaceOutcome>;
  onClose: () => void;
}

export function NewWorkspaceModal({
  defaultWorkspacesDir,
  onPickLocation,
  onCreate,
  onClose,
}: NewWorkspaceModalProps) {
  const [name, setName] = useState("");
  const [customParentDir, setCustomParentDir] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [busy, onClose]);

  const effectiveParentDir = customParentDir ?? defaultWorkspacesDir;
  const displayParent = useMemo(() => {
    if (!effectiveParentDir) {
      return "~/Saphren";
    }
    return formatWorkspaceRoot(effectiveParentDir).displayPath;
  }, [effectiveParentDir]);

  const previewPath = useMemo(() => {
    const trimmed = name.trim();
    const base = displayParent.replace(/\/+$/, "");
    return trimmed ? `${base}/${trimmed}` : `${base}/…`;
  }, [displayParent, name]);

  const handleBrowse = async () => {
    if (busy) {
      return;
    }
    const picked = await onPickLocation();
    if (picked) {
      setCustomParentDir(picked);
      setError(null);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }

    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError("Enter a workspace name.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const outcome = await onCreate(trimmed, customParentDir ?? undefined);
      if (outcome.ok || outcome.guarded) {
        onClose();
        return;
      }
      setError(outcome.error ?? "Could not create workspace.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-workspace-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim px-4"
    >
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="w-full max-w-md rounded-lg border border-border-control bg-surface-elevated p-5 shadow-2xl"
      >
        <h2 id="new-workspace-title" className="text-sm font-medium text-text-primary">
          New Saphren workspace
        </h2>
        <p className="mt-1 text-xs/5 text-text-secondary">
          Creates an empty local folder dedicated to your Markdown files.
        </p>

        <div className="mt-4 flex flex-col gap-3.5">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs/4 font-medium text-text-body">Workspace name</span>
            <input
              ref={inputRef}
              type="text"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (error) {
                  setError(null);
                }
              }}
              placeholder="Work, Research, Journal…"
              disabled={busy}
              className="h-8 rounded-[5px] border border-border-control bg-surface px-2.5 text-[13px]/4 text-text-primary placeholder:text-text-faint focus:border-accent focus:outline-none disabled:opacity-50"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs/4 font-medium text-text-body">Location</span>
              {customParentDir && customParentDir !== defaultWorkspacesDir && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomParentDir(null);
                    setError(null);
                  }}
                  className="text-[11px]/4 text-text-muted transition-colors duration-150 hover:text-text-primary"
                >
                  Use default
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div
                title={effectiveParentDir}
                className="flex h-8 min-w-0 grow items-center rounded-[5px] border border-border bg-surface px-2.5 font-mono text-xs/4 text-text-secondary"
              >
                <span className="truncate">{displayParent}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleBrowse()}
                disabled={busy}
                className="h-8 shrink-0 rounded-[5px] border border-border-control px-2.5 text-xs font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar-hover hover:text-text-primary disabled:opacity-50"
              >
                Browse…
              </button>
            </div>
            <span className="truncate font-mono text-[11px]/4 text-text-muted">
              Folder: {previewPath}
            </span>
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-[5px] border border-danger-border bg-danger-bg px-2.5 py-1.5 text-xs/4 text-danger-text"
          >
            {error}
          </p>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-7 rounded-[5px] border border-border-control px-3 text-xs font-medium text-text-body transition-colors duration-150 hover:bg-surface-sidebar-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || name.trim().length === 0}
            className="h-7 rounded-[5px] bg-accent px-3 text-xs font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Creating…" : "Create workspace"}
          </button>
        </div>
      </form>
    </div>
  );
}
