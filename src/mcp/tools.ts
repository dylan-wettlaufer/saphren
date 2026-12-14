import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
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
  ProposalActor,
  ProposalOrigin,
} from "@shared/workspace-types";

/** Getter returning the currently open workspace state, or `null` if none is open. */
export type WorkspaceStateGetter = () => WorkspaceState | null;

/** Delegate handling direct MCP mutations (implemented by `AppController` or the built-in fallback). */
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

/** Options for registering Saphren's workspace tools on an `McpServer` instance. */
export interface RegisterSaphrenToolsOptions {
  /** Dynamic workspace getter evaluated on every tool invocation. */
  getWorkspaceState: WorkspaceStateGetter;
  /** Optional OS Trash handler used by the default executor for `delete_file`. */
  trashItem?: (targetPath: string) => Promise<void>;
  /** Optional hook invoked after a direct mutation succeeds in the default executor. */
  onEditApplied?: (event: AgentEditAppliedEvent, record: ProposalHistoryRecord) => void;
  /** Optional controller-provided mutation executor coordinating watcher, history, and IPC events. */
  mutationExecutor?: McpMutationExecutor;
  /** Per-session MCP client identity extracted during the `initialize` handshake. */
  actor?: ProposalActor;
}

const listFilesInputSchema = {
  subpath: z
    .string()
    .optional()
    .describe("Optional relative subdirectory inside the workspace to list."),
};

const listFilesOutputSchema = {
  files: z.array(z.string()),
  folders: z.array(z.string()),
};

const readFileInputSchema = {
  path: z.string().min(1).describe("Relative path to a .md file inside the workspace."),
};

const readFileOutputSchema = {
  path: z.string(),
  content: z.string(),
  contentHash: z.string(),
  isDirty: z.boolean(),
};

const searchFilesInputSchema = {
  query: z
    .string()
    .min(1)
    .describe("Case-insensitive substring to search for across workspace .md files."),
};

const searchFilesOutputSchema = {
  matches: z.array(
    z.object({
      path: z.string(),
      line: z.number().int().positive(),
      snippet: z.string(),
    }),
  ),
};

const editFileInputSchema = {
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

const editFileOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  baseHash: z.string(),
  resultHash: z.string(),
  status: z.literal("applied"),
};

const createFileInputSchema = {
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

const createFileOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  resultHash: z.string(),
  kind: z.literal("create_file"),
  status: z.literal("applied"),
};

const createFolderInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Relative path for the new folder inside the workspace (missing parent folders are created automatically).",
    ),
  reason: z.string().min(1).describe("Brief explanation of why this folder is being created."),
};

const createFolderOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  kind: z.literal("create_folder"),
  status: z.literal("applied"),
};

const moveFileInputSchema = {
  from: z
    .string()
    .min(1)
    .describe("Relative path to an existing .md file or folder inside the workspace."),
  to: z
    .string()
    .min(1)
    .describe(
      "Destination relative path inside the workspace (files must keep a .md extension; missing parent folders are created automatically).",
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

const moveFileOutputSchema = {
  historyEntryId: z.string(),
  from: z.string(),
  to: z.string(),
  entryKind: z.enum(["file", "folder"]),
  kind: z.literal("move"),
  status: z.literal("applied"),
};

const deleteFileInputSchema = {
  path: z
    .string()
    .min(1)
    .describe("Relative path to an existing .md file or folder inside the workspace."),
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

const deleteFileOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  entryKind: z.enum(["file", "folder"]),
  kind: z.literal("delete"),
  fileCount: z.number().int().nonnegative().optional(),
  folderCount: z.number().int().nonnegative().optional(),
  status: z.literal("applied"),
};

function okResult<T extends Record<string, unknown>>(payload: T): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function errorResult(message: string): CallToolResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

function formatWorkspaceError(err: WorkspaceError): string {
  // Never echo canonical OS paths from core errors back over MCP.
  switch (err.code) {
    case "PathOutsideRoot":
      return "PathOutsideRoot: Access denied; path must stay inside the active workspace.";
    case "UnsupportedFileType":
      return "UnsupportedFileType: Only .md and .excalidraw files are accessible in Saphren.";
    case "NotFound":
      return "NotFound: Target file or directory does not exist in the active workspace.";
    case "NotADirectory":
      return "NotADirectory: Target subpath or parent path is not a directory.";
    case "NotAFile":
      return "NotAFile: Target path is not a regular file.";
    case "AlreadyExists":
      return "AlreadyExists: A file or directory already exists at that path.";
    case "StaleBaseHash":
      return `StaleBaseHash: ${err.message}`;
    case "InvalidFileName":
      return `InvalidFileName: ${err.reason ?? "Invalid file or folder name."}`;
    case "InvalidMove":
      return `InvalidMove: ${err.reason ?? "Cannot move target to that destination."}`;
    case "InvalidWorkspaceRoot":
      return "InvalidWorkspaceRoot: Active workspace root is invalid.";
    case "Io":
      return "Io: I/O error while accessing the workspace.";
    default:
      return `${err.code}: ${err.message}`;
  }
}

async function runWithWorkspace(
  getWorkspaceState: WorkspaceStateGetter,
  handler: (state: WorkspaceState) => CallToolResult | Promise<CallToolResult>,
): Promise<CallToolResult> {
  const state = getWorkspaceState();
  if (!state) {
    return errorResult("NoWorkspaceOpen: No workspace is currently open in Saphren.");
  }

  try {
    return await handler(state);
  } catch (err) {
    if (err instanceof WorkspaceError) {
      return errorResult(formatWorkspaceError(err));
    }
    return errorResult("InternalError: Unexpected workspace error.");
  }
}

function createDefaultMutationExecutor(
  getWorkspaceState: WorkspaceStateGetter,
  trashItem?: (targetPath: string) => Promise<void>,
  onEditApplied?: (event: AgentEditAppliedEvent, record: ProposalHistoryRecord) => void,
): McpMutationExecutor {
  const requireState = (): WorkspaceState => {
    const state = getWorkspaceState();
    if (!state) {
      throw new Error("NoWorkspaceOpen");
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
 * Registers Saphren's workspace tools (`list_files`, `read_file`, `search_files`,
 * `edit_file`, `create_file`, `create_folder`, `move_file`, and `delete_file`)
 * on the provided `McpServer`.
 *
 * Mutations apply directly to disk (or OS Trash for deletes), validate optional
 * `expectedBaseHash` conflict guards, and record entries immediately in edit history.
 */
export function registerSaphrenTools(
  server: McpServer,
  options: RegisterSaphrenToolsOptions,
): void {
  const { getWorkspaceState, trashItem, onEditApplied, actor } = options;
  const executor =
    options.mutationExecutor ??
    createDefaultMutationExecutor(getWorkspaceState, trashItem, onEditApplied);
  const origin: ProposalOrigin = { source: "mcp", actor: actor ?? { name: "unknown" } };

  server.registerTool(
    "list_files",
    {
      title: "List Workspace Files and Folders",
      description:
        "Lists all .md and .excalidraw file paths and subdirectories (including empty folders) in the active Saphren workspace (or under an optional relative subpath).",
      inputSchema: listFilesInputSchema,
      outputSchema: listFilesOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ subpath }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        const { files, folders } = state.listTree(subpath);
        return okResult({ files, folders });
      }),
  );

  server.registerTool(
    "read_file",
    {
      title: "Read Markdown File",
      description:
        "Reads a .md file from the active workspace, returning the live unsaved editor buffer if currently open.",
      inputSchema: readFileInputSchema,
      outputSchema: readFileOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ path }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        const result = state.readFile(path);
        return okResult({
          path: result.path,
          content: result.content,
          contentHash: result.contentHash,
          isDirty: result.isDirty,
        });
      }),
  );

  server.registerTool(
    "search_files",
    {
      title: "Search Markdown Files",
      description:
        "Searches .md files in the active workspace case-insensitively, searching the live buffer for the open file and disk for the rest.",
      inputSchema: searchFilesInputSchema,
      outputSchema: searchFilesOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ query }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        const matches = state.searchFiles(query);
        return okResult({ matches });
      }),
  );

  server.registerTool(
    "edit_file",
    {
      title: "Edit Markdown File",
      description:
        "Applies a full-file edit directly to an existing .md file on disk, live-syncs the open editor, and records the change in edit history for instant undo. Pass expectedBaseHash from read_file to reject conflicting writes.",
      inputSchema: editFileInputSchema,
      outputSchema: editFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, newContent, reason, expectedBaseHash }) =>
      runWithWorkspace(getWorkspaceState, async () => {
        const applied = await executor.applyEdit({
          path,
          newContent,
          reason,
          expectedBaseHash,
          origin,
        });
        return okResult({
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          baseHash: applied.baseHash,
          resultHash: applied.resultHash,
          status: "applied",
        });
      }),
  );

  server.registerTool(
    "create_file",
    {
      title: "Create Markdown File",
      description:
        "Creates a new .md file directly on disk (creating missing parent folders automatically) and records the creation in edit history for instant undo.",
      inputSchema: createFileInputSchema,
      outputSchema: createFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, content, reason }) =>
      runWithWorkspace(getWorkspaceState, async () => {
        const applied = await executor.applyCreateFile({
          path,
          content: content ?? "",
          reason,
          origin,
        });
        return okResult({
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          resultHash: applied.resultHash,
          kind: "create_file",
          status: "applied",
        });
      }),
  );

  server.registerTool(
    "create_folder",
    {
      title: "Create Folder",
      description:
        "Creates a new folder directly on disk (creating missing parent folders automatically) and records the creation in edit history for instant undo.",
      inputSchema: createFolderInputSchema,
      outputSchema: createFolderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, reason }) =>
      runWithWorkspace(getWorkspaceState, async () => {
        const applied = await executor.applyCreateFolder({
          path,
          reason,
          origin,
        });
        return okResult({
          historyEntryId: applied.historyRecord.id,
          path: applied.path,
          kind: "create_folder",
          status: "applied",
        });
      }),
  );

  server.registerTool(
    "move_file",
    {
      title: "Move or Rename File or Folder",
      description:
        "Renames or moves an existing .md file or folder directly on disk (files must retain a .md extension; missing destination parent folders are created automatically) and records the move in edit history for instant undo.",
      inputSchema: moveFileInputSchema,
      outputSchema: moveFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ from, to, reason, expectedBaseHash }) =>
      runWithWorkspace(getWorkspaceState, async () => {
        const applied = await executor.applyMove({
          from,
          to,
          reason,
          expectedBaseHash,
          origin,
        });
        return okResult({
          historyEntryId: applied.historyRecord.id,
          from: applied.from,
          to: applied.to,
          entryKind: applied.entryKind,
          kind: "move",
          status: "applied",
        });
      }),
  );

  server.registerTool(
    "delete_file",
    {
      title: "Move File or Folder to Trash",
      description:
        "Moves an existing .md file or folder directly to the OS Trash (never permanent rm) and records the deletion in edit history for instant undo.",
      inputSchema: deleteFileInputSchema,
      outputSchema: deleteFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, reason, expectedBaseHash }) =>
      runWithWorkspace(getWorkspaceState, async () => {
        const applied = await executor.applyDelete({
          path,
          reason,
          expectedBaseHash,
          origin,
        });
        return okResult({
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
        });
      }),
  );
}
