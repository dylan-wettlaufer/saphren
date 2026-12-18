import { z } from "zod";
import {
  EMPTY_EXCALIDRAW_TEMPLATE,
  WorkspaceError,
  type AppliedAgentCreateFileResult,
  type AppliedAgentCreateFolderResult,
  type AppliedAgentDeleteResult,
  type AppliedAgentEditResult,
  type AppliedAgentMoveResult,
  type ProposalHistoryRecord,
  type WorkspaceState,
} from "@core/index";
import type {
  AgentEditAppliedEvent,
  ProposalOrigin,
} from "@shared/workspace-types";
import { BoardConversionError, type BoardConverter } from "./board-converter";

/** Getter returning the currently open workspace state, or `null` if none is open. */
export type WorkspaceStateGetter = () => WorkspaceState | null;

/** Delegate handling direct agent mutations (implemented by `AppController` or the built-in fallback). */
export interface McpMutationExecutor {
  applyEdit(params: {
    readonly path: string;
    readonly newContent: string;
    readonly reason: string;
    readonly expectedBaseHash?: string;
    readonly origin: ProposalOrigin;
  }): Promise<AppliedAgentEditResult> | AppliedAgentEditResult;
  applyCreateFile(params: {
    readonly path: string;
    readonly content: string;
    readonly reason: string;
    readonly origin: ProposalOrigin;
  }): Promise<AppliedAgentCreateFileResult> | AppliedAgentCreateFileResult;
  applyCreateFolder(params: {
    readonly path: string;
    readonly reason: string;
    readonly origin: ProposalOrigin;
  }): Promise<AppliedAgentCreateFolderResult> | AppliedAgentCreateFolderResult;
  applyMove(params: {
    readonly from: string;
    readonly to: string;
    readonly reason: string;
    readonly expectedBaseHash?: string;
    readonly origin: ProposalOrigin;
  }): Promise<AppliedAgentMoveResult> | AppliedAgentMoveResult;
  applyDelete(params: {
    readonly path: string;
    readonly reason: string;
    readonly expectedBaseHash?: string;
    readonly origin: ProposalOrigin;
  }): Promise<AppliedAgentDeleteResult> | AppliedAgentDeleteResult;
}

/** Shared options for executing workspace operations from MCP or the local HTTP API. */
export interface WorkspaceOperationsOptions {
  /** Dynamic workspace getter evaluated on every invocation. */
  getWorkspaceState: WorkspaceStateGetter;
  /** Optional OS Trash handler used by the default executor for deletions. */
  trashItem?: (targetPath: string) => Promise<void>;
  /** Optional hook invoked after a direct mutation succeeds in the default executor. */
  onEditApplied?: (event: AgentEditAppliedEvent, record: ProposalHistoryRecord) => void;
  /** Optional controller-provided mutation executor coordinating watcher, history, and IPC events. */
  mutationExecutor?: McpMutationExecutor;
  /** Optional converter transforming Mermaid syntax or Excalidraw elements into `.excalidraw` JSON. */
  boardConverter?: BoardConverter;
}

/** Structured transport-agnostic error produced by workspace operations. */
export class OperationError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.name = "OperationError";
    this.code = code;
    this.httpStatus = httpStatus;
  }

  /** Formats as `"<Code>: <message>"` for MCP text error responses. */
  toPrefixedMessage(): string {
    return `${this.code}: ${this.message}`;
  }
}

export const listFilesInputSchema = {
  subpath: z
    .string()
    .optional()
    .describe("Optional relative subdirectory inside the workspace to list."),
};

export const readFileInputSchema = {
  path: z
    .string()
    .min(1)
    .describe("Relative path to a .md or .excalidraw file inside the workspace."),
};

export const searchFilesInputSchema = {
  query: z
    .string()
    .min(1)
    .describe("Case-insensitive substring to search for across workspace .md files."),
};

export const editFileInputSchema = {
  path: z.string().min(1).describe("Relative path to an existing .md file inside the workspace."),
  newContent: z.string().describe("Full Markdown content to write to the file."),
  reason: z.string().min(1).describe("Brief explanation of why this edit is being made."),
  expectedBaseHash: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional SHA-256 contentHash from read_file. Rejects the write with a conflict error if the file changed since reading.",
    ),
};

export const createFileInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Relative path for the new .md file inside the workspace (missing parent folders are created automatically).",
    ),
  content: z
    .string()
    .optional()
    .describe("Optional initial Markdown content for the new file (defaults to empty)."),
  reason: z.string().min(1).describe("Brief explanation of why this file is being created."),
};

export const createFolderInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Relative path for the new folder inside the workspace (missing parent folders are created automatically).",
    ),
  reason: z.string().min(1).describe("Brief explanation of why this folder is being created."),
};

export const moveFileInputSchema = {
  from: z
    .string()
    .min(1)
    .describe("Relative path to an existing .md or .excalidraw file or folder inside the workspace."),
  to: z
    .string()
    .min(1)
    .describe(
      "Destination relative path inside the workspace (files must keep a .md or .excalidraw extension; missing parent folders are created automatically).",
    ),
  reason: z
    .string()
    .min(1)
    .describe("Brief explanation of why this file or folder is being renamed or moved."),
  expectedBaseHash: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional SHA-256 contentHash from read_file when moving a file. Rejects the move if the file changed since reading.",
    ),
};

export const deleteFileInputSchema = {
  path: z
    .string()
    .min(1)
    .describe("Relative path to an existing .md or .excalidraw file or folder inside the workspace."),
  reason: z
    .string()
    .min(1)
    .describe("Brief explanation of why this file or folder is being moved to OS Trash."),
  expectedBaseHash: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional SHA-256 contentHash from read_file when deleting a file. Rejects the delete if the file changed since reading.",
    ),
};

const boardMermaidConfigSchema = z
  .object({
    elbow: z
      .union([
        z.boolean(),
        z.object({
          flowchart: z.boolean().optional(),
          state: z.boolean().optional(),
        }),
      ])
      .optional()
      .describe("Render flowchart edges and/or state transitions as orthogonal elbow arrows."),
    fontSize: z.number().positive().optional().describe("Base font size in pixels (default 20)."),
  })
  .optional()
  .describe("Optional Mermaid layout settings.");

export const createBoardInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Relative path for the new .excalidraw board inside the workspace (must end with .excalidraw; missing parent folders are created automatically).",
    ),
  mermaid: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Mermaid diagram definition (flowchart, sequence, class, ER, state, timeline, etc.) converted into native editable Excalidraw elements. Mutually exclusive with elements.",
    ),
  mermaidConfig: boardMermaidConfigSchema,
  elements: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe(
      "Array of Excalidraw element skeletons (e.g. { type: 'rectangle', x, y, width, height, label: { text } }, { type: 'arrow', start: { id }, end: { id } }) or full Excalidraw v2 elements. Mutually exclusive with mermaid.",
    ),
  appState: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional Excalidraw appState overrides (e.g. viewBackgroundColor, gridSize)."),
  files: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional Excalidraw binary files map for embedded images."),
  reason: z.string().min(1).describe("Brief explanation of why this board is being created."),
};

export const updateBoardInputSchema = {
  path: z
    .string()
    .min(1)
    .describe("Relative path to an existing .excalidraw board inside the workspace."),
  mermaid: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Mermaid diagram definition converted into native editable Excalidraw elements. Mutually exclusive with elements.",
    ),
  mermaidConfig: boardMermaidConfigSchema,
  elements: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe(
      "Array of Excalidraw element skeletons or full Excalidraw v2 elements (pass [] to clear the board). Mutually exclusive with mermaid.",
    ),
  mode: z
    .enum(["replace", "append"])
    .optional()
    .describe(
      "How to apply new content: 'replace' (default) replaces existing elements; 'append' places new elements below existing content.",
    ),
  appState: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional Excalidraw appState overrides merged into the board."),
  files: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional Excalidraw binary files map for embedded images."),
  reason: z.string().min(1).describe("Brief explanation of why this board is being updated."),
  expectedBaseHash: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional SHA-256 contentHash from read_file. Rejects the update with a conflict error if the board changed since reading.",
    ),
};

type ListFilesInput = z.infer<z.ZodObject<typeof listFilesInputSchema>>;
type ReadFileInput = z.infer<z.ZodObject<typeof readFileInputSchema>>;
type SearchFilesInput = z.infer<z.ZodObject<typeof searchFilesInputSchema>>;
type EditFileInput = z.infer<z.ZodObject<typeof editFileInputSchema>>;
type CreateFileInput = z.infer<z.ZodObject<typeof createFileInputSchema>>;
type CreateFolderInput = z.infer<z.ZodObject<typeof createFolderInputSchema>>;
type MoveFileInput = z.infer<z.ZodObject<typeof moveFileInputSchema>>;
type DeleteFileInput = z.infer<z.ZodObject<typeof deleteFileInputSchema>>;
type CreateBoardInput = z.infer<z.ZodObject<typeof createBoardInputSchema>>;
type UpdateBoardInput = z.infer<z.ZodObject<typeof updateBoardInputSchema>>;

export interface WorkspaceOperations {
  listFiles(input: ListFilesInput): Promise<{ files: string[]; folders: string[] }>;
  readFile(
    input: ReadFileInput,
  ): Promise<{ path: string; content: string; contentHash: string; isDirty: boolean }>;
  searchFiles(input: SearchFilesInput): Promise<{ matches: ReturnType<WorkspaceState["searchFiles"]> }>;
  editFile(
    input: EditFileInput,
    origin: ProposalOrigin,
  ): Promise<{
    historyEntryId: string;
    path: string;
    baseHash: string;
    resultHash: string;
    status: "applied";
  }>;
  createFile(
    input: CreateFileInput,
    origin: ProposalOrigin,
  ): Promise<{
    historyEntryId: string;
    path: string;
    resultHash: string;
    kind: "create_file";
    status: "applied";
  }>;
  createFolder(
    input: CreateFolderInput,
    origin: ProposalOrigin,
  ): Promise<{
    historyEntryId: string;
    path: string;
    kind: "create_folder";
    status: "applied";
  }>;
  moveFile(
    input: MoveFileInput,
    origin: ProposalOrigin,
  ): Promise<{
    historyEntryId: string;
    from: string;
    to: string;
    entryKind: "file" | "folder";
    kind: "move";
    status: "applied";
  }>;
  deleteFile(
    input: DeleteFileInput,
    origin: ProposalOrigin,
  ): Promise<{
    historyEntryId: string;
    path: string;
    entryKind: "file" | "folder";
    kind: "delete";
    fileCount?: number;
    folderCount?: number;
    status: "applied";
  }>;
  createBoard(
    input: CreateBoardInput,
    origin: ProposalOrigin,
  ): Promise<{
    historyEntryId: string;
    path: string;
    resultHash: string;
    elementCount: number;
    kind: "create_board";
    status: "applied";
  }>;
  updateBoard(
    input: UpdateBoardInput,
    origin: ProposalOrigin,
  ): Promise<{
    historyEntryId: string;
    path: string;
    baseHash: string;
    resultHash: string;
    elementCount: number;
    status: "applied";
  }>;
}

function toOperationErrorFromWorkspace(err: WorkspaceError): OperationError {
  // Never echo canonical OS paths from core errors back to clients.
  switch (err.code) {
    case "PathOutsideRoot":
      return new OperationError(
        err.code,
        "Access denied; path must stay inside the active workspace.",
        403,
      );
    case "UnsupportedFileType":
      return new OperationError(
        err.code,
        "Only .md and .excalidraw files are accessible in Saphren.",
        400,
      );
    case "NotFound":
      return new OperationError(
        err.code,
        "Target file or directory does not exist in the active workspace.",
        404,
      );
    case "NotADirectory":
      return new OperationError(
        err.code,
        "Target subpath or parent path is not a directory.",
        400,
      );
    case "NotAFile":
      return new OperationError(err.code, "Target path is not a regular file.", 400);
    case "AlreadyExists":
      return new OperationError(
        err.code,
        "A file or directory already exists at that path.",
        409,
      );
    case "StaleBaseHash":
      return new OperationError(err.code, err.message, 409);
    case "InvalidFileName":
      return new OperationError(err.code, err.reason ?? "Invalid file or folder name.", 400);
    case "InvalidMove":
      return new OperationError(
        err.code,
        err.reason ?? "Cannot move target to that destination.",
        400,
      );
    case "InvalidWorkspaceRoot":
      return new OperationError(err.code, "Active workspace root is invalid.", 400);
    case "Io":
      return new OperationError(err.code, "I/O error while accessing the workspace.", 500);
    default:
      return new OperationError(err.code, err.message, 500);
  }
}

function toOperationErrorFromBoardConversion(err: BoardConversionError): OperationError {
  const status = err.code === "ConversionFailed" ? 500 : 400;
  return new OperationError(err.code, err.message, status);
}

function createDefaultMutationExecutor(
  getWorkspaceState: WorkspaceStateGetter,
  trashItem?: (targetPath: string) => Promise<void>,
  onEditApplied?: (event: AgentEditAppliedEvent, record: ProposalHistoryRecord) => void,
): McpMutationExecutor {
  const requireState = (): WorkspaceState => {
    const state = getWorkspaceState();
    if (!state) {
      throw new OperationError(
        "NoWorkspaceOpen",
        "No workspace is currently open in Saphren.",
        503,
      );
    }
    return state;
  };

  return {
    applyEdit({ path, newContent, reason, expectedBaseHash, origin }) {
      const state = requireState();
      const applied = state.applyAgentEdit(path, newContent, reason, { expectedBaseHash, origin });
      onEditApplied?.(
        {
          entryId: applied.historyRecord.id,
          path: applied.path,
          operation: "edit",
          entryKind: "file",
          actor: applied.historyRecord.actor,
          canRevert: true,
          openFile: applied.openFile,
        },
        applied.historyRecord,
      );
      return applied;
    },

    applyCreateFile({ path, content, reason, origin }) {
      const state = requireState();
      const applied = state.applyAgentCreateFile(path, content, reason, { origin });
      onEditApplied?.(
        {
          entryId: applied.historyRecord.id,
          path: applied.path,
          operation: "create_file",
          entryKind: "file",
          actor: applied.historyRecord.actor,
          canRevert: true,
        },
        applied.historyRecord,
      );
      return applied;
    },

    applyCreateFolder({ path, reason, origin }) {
      const state = requireState();
      const applied = state.applyAgentCreateFolder(path, reason, { origin });
      onEditApplied?.(
        {
          entryId: applied.historyRecord.id,
          path: applied.path,
          operation: "create_folder",
          entryKind: "folder",
          actor: applied.historyRecord.actor,
          canRevert: true,
        },
        applied.historyRecord,
      );
      return applied;
    },

    applyMove({ from, to, reason, expectedBaseHash, origin }) {
      const state = requireState();
      const applied = state.applyAgentMove(from, to, reason, { expectedBaseHash, origin });
      onEditApplied?.(
        {
          entryId: applied.historyRecord.id,
          path: applied.to,
          previousPath: applied.from,
          operation: "move",
          entryKind: applied.entryKind,
          actor: applied.historyRecord.actor,
          canRevert: true,
          openFile: applied.openFile,
        },
        applied.historyRecord,
      );
      return applied;
    },

    async applyDelete({ path, reason, expectedBaseHash, origin }) {
      const state = requireState();
      const prepared = state.prepareAgentDelete(path, { expectedBaseHash });
      if (!trashItem) {
        throw WorkspaceError.invalidMove(path, "OS trash handler is not configured");
      }
      await trashItem(prepared.impact.targetPath);
      const applied = state.completeAgentDelete(prepared, reason, { origin });
      onEditApplied?.(
        {
          entryId: applied.historyRecord.id,
          path: applied.path,
          operation: "delete",
          entryKind: applied.entryKind,
          actor: applied.historyRecord.actor,
          canRevert: applied.historyRecord.beforeContent !== null,
          closedActiveFile: applied.closedActiveFile,
        },
        applied.historyRecord,
      );
      return applied;
    },
  };
}

/**
 * Creates the transport-agnostic workspace operations service shared between
 * the local JSON HTTP API (`/api/v1/*`) and the optional MCP endpoint (`/mcp`).
 */
export function createWorkspaceOperations(
  options: WorkspaceOperationsOptions,
): WorkspaceOperations {
  const { getWorkspaceState, trashItem, onEditApplied, boardConverter } = options;
  const executor =
    options.mutationExecutor ??
    createDefaultMutationExecutor(getWorkspaceState, trashItem, onEditApplied);

  async function run<T>(handler: (state: WorkspaceState) => T | Promise<T>): Promise<T> {
    const state = getWorkspaceState();
    if (!state) {
      throw new OperationError(
        "NoWorkspaceOpen",
        "No workspace is currently open in Saphren.",
        503,
      );
    }
    try {
      return await handler(state);
    } catch (err) {
      if (err instanceof OperationError) {
        throw err;
      }
      if (err instanceof WorkspaceError) {
        throw toOperationErrorFromWorkspace(err);
      }
      if (err instanceof BoardConversionError) {
        throw toOperationErrorFromBoardConversion(err);
      }
      throw new OperationError("InternalError", "Unexpected workspace error.", 500);
    }
  }

  return {
    listFiles: ({ subpath }) =>
      run((state) => {
        const { files, folders } = state.listTree(subpath);
        return { files, folders };
      }),

    readFile: ({ path }) =>
      run((state) => {
        const result = state.readFile(path);
        return {
          path: result.path,
          content: result.content,
          contentHash: result.contentHash,
          isDirty: result.isDirty,
        };
      }),

    searchFiles: ({ query }) =>
      run((state) => {
        const matches = state.searchFiles(query);
        return { matches };
      }),

    editFile: ({ path, newContent, reason, expectedBaseHash }, origin) =>
      run(async () => {
        const applied = await executor.applyEdit({
          path,
          newContent,
          reason,
          expectedBaseHash,
          origin,
        });
        return {
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          baseHash: applied.baseHash,
          resultHash: applied.resultHash,
          status: "applied",
        };
      }),

    createFile: ({ path, content, reason }, origin) =>
      run(async () => {
        const applied = await executor.applyCreateFile({
          path,
          content: content ?? "",
          reason,
          origin,
        });
        return {
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          resultHash: applied.resultHash,
          kind: "create_file",
          status: "applied",
        };
      }),

    createFolder: ({ path, reason }, origin) =>
      run(async () => {
        const applied = await executor.applyCreateFolder({
          path,
          reason,
          origin,
        });
        return {
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          kind: "create_folder",
          status: "applied",
        };
      }),

    moveFile: ({ from, to, reason, expectedBaseHash }, origin) =>
      run(async () => {
        const applied = await executor.applyMove({
          from,
          to,
          reason,
          expectedBaseHash,
          origin,
        });
        return {
          historyEntryId: applied.historyRecord.id,
          from: applied.from,
          to: applied.to,
          entryKind: applied.entryKind,
          kind: "move",
          status: "applied",
        };
      }),

    deleteFile: ({ path, reason, expectedBaseHash }, origin) =>
      run(async () => {
        const applied = await executor.applyDelete({
          path,
          reason,
          expectedBaseHash,
          origin,
        });
        return {
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          entryKind: applied.entryKind,
          kind: "delete",
          ...(applied.deleteSummary
            ? {
                fileCount: applied.deleteSummary.fileCount,
                folderCount: applied.deleteSummary.folderCount,
              }
            : {}),
          status: "applied",
        };
      }),

    createBoard: ({ path, mermaid, mermaidConfig, elements, appState, files, reason }, origin) =>
      run(async (state) => {
        if (mermaid !== undefined && elements !== undefined) {
          throw new OperationError(
            "InvalidInput",
            'Provide either "mermaid" or "elements", not both.',
            400,
          );
        }

        // Fail fast on sandbox, extension, or collision errors before invoking conversion.
        const normalizedPath = state.assertCanCreateBoard(path);

        let content: string;
        let elementCount: number;
        if (
          mermaid === undefined &&
          elements === undefined &&
          appState === undefined &&
          files === undefined
        ) {
          content = EMPTY_EXCALIDRAW_TEMPLATE;
          elementCount = 0;
        } else {
          if (!boardConverter) {
            throw new OperationError(
              "ConversionUnavailable",
              "Board conversion service is not configured.",
              503,
            );
          }
          const converted = await boardConverter.convertToBoardJson({
            mermaid,
            mermaidConfig,
            elements,
            appState,
            files,
          });
          if (getWorkspaceState() !== state) {
            throw new OperationError(
              "WorkspaceChanged",
              "Active workspace changed while generating board.",
              409,
            );
          }
          content = converted.content;
          elementCount = converted.elementCount;
        }

        const applied = await executor.applyCreateFile({
          path: normalizedPath,
          content,
          reason,
          origin,
        });
        return {
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          resultHash: applied.resultHash,
          elementCount,
          kind: "create_board",
          status: "applied",
        };
      }),

    updateBoard: (
      { path, mermaid, mermaidConfig, elements, mode, appState, files, reason, expectedBaseHash },
      origin,
    ) =>
      run(async (state) => {
        if (mermaid !== undefined && elements !== undefined) {
          throw new OperationError(
            "InvalidInput",
            'Provide either "mermaid" or "elements", not both.',
            400,
          );
        }
        if (mermaid === undefined && elements === undefined) {
          throw new OperationError(
            "InvalidInput",
            'Provide either "mermaid" or "elements" to update the board (pass elements: [] to clear it).',
            400,
          );
        }

        // Pre-flight sandbox, extension, existence, and base-hash check before conversion.
        const current = state.readBoard(path);
        if (expectedBaseHash !== undefined && current.contentHash !== expectedBaseHash) {
          throw WorkspaceError.staleBaseHash(current.path, expectedBaseHash, current.contentHash);
        }

        if (!boardConverter) {
          throw new OperationError(
            "ConversionUnavailable",
            "Board conversion service is not configured.",
            503,
          );
        }

        const resolvedMode = mode ?? "replace";
        const converted = await boardConverter.convertToBoardJson({
          mermaid,
          mermaidConfig,
          elements,
          appState,
          files,
          existingContent: current.content,
          mode: resolvedMode,
        });

        if (getWorkspaceState() !== state) {
          throw new OperationError(
            "WorkspaceChanged",
            "Active workspace changed while updating board.",
            409,
          );
        }

        const applied = await executor.applyEdit({
          path: current.path,
          newContent: converted.content,
          reason,
          // Guard append merges against concurrent canvas edits during async conversion.
          expectedBaseHash:
            resolvedMode === "append" ? (expectedBaseHash ?? current.contentHash) : expectedBaseHash,
          origin,
        });
        return {
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          baseHash: applied.baseHash,
          resultHash: applied.resultHash,
          elementCount: converted.elementCount,
          status: "applied",
        };
      }),
  };
}
