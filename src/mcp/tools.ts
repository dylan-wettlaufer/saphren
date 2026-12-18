import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ProposalActor, ProposalOrigin } from "@shared/workspace-types";
import {
  OperationError,
  createBoardInputSchema,
  createFileInputSchema,
  createFolderInputSchema,
  createWorkspaceOperations,
  deleteFileInputSchema,
  editFileInputSchema,
  listFilesInputSchema,
  moveFileInputSchema,
  readFileInputSchema,
  searchFilesInputSchema,
  updateBoardInputSchema,
  type McpMutationExecutor,
  type WorkspaceOperationsOptions,
  type WorkspaceStateGetter,
} from "./operations";

export type { McpMutationExecutor, WorkspaceStateGetter };

/** Options for registering Saphren's workspace tools on an `McpServer` instance. */
export interface RegisterSaphrenToolsOptions extends WorkspaceOperationsOptions {
  /** Per-session MCP client identity extracted during the `initialize` handshake. */
  actor?: ProposalActor;
}

const listFilesOutputSchema = {
  files: z.array(z.string()),
  folders: z.array(z.string()),
};

const readFileOutputSchema = {
  path: z.string(),
  content: z.string(),
  contentHash: z.string(),
  isDirty: z.boolean(),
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

const editFileOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  baseHash: z.string(),
  resultHash: z.string(),
  status: z.literal("applied"),
};

const createFileOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  resultHash: z.string(),
  kind: z.literal("create_file"),
  status: z.literal("applied"),
};

const createFolderOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  kind: z.literal("create_folder"),
  status: z.literal("applied"),
};

const moveFileOutputSchema = {
  historyEntryId: z.string(),
  from: z.string(),
  to: z.string(),
  entryKind: z.enum(["file", "folder"]),
  kind: z.literal("move"),
  status: z.literal("applied"),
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

const createBoardOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  resultHash: z.string(),
  elementCount: z.number().int().nonnegative(),
  kind: z.literal("create_board"),
  status: z.literal("applied"),
};

const updateBoardOutputSchema = {
  historyEntryId: z.string(),
  path: z.string(),
  baseHash: z.string(),
  resultHash: z.string(),
  elementCount: z.number().int().nonnegative(),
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

async function callOperation<T extends Record<string, unknown>>(
  run: () => Promise<T>,
): Promise<CallToolResult> {
  try {
    return okResult(await run());
  } catch (err) {
    if (err instanceof OperationError) {
      return errorResult(err.toPrefixedMessage());
    }
    return errorResult("InternalError: Unexpected workspace error.");
  }
}

/**
 * Registers Saphren's workspace tools (`list_files`, `read_file`, `search_files`,
 * `edit_file`, `create_file`, `create_folder`, `move_file`, `delete_file`,
 * `create_board`, and `update_board`) on the provided `McpServer`.
 *
 * Delegates all validation, conversion, and mutations to `createWorkspaceOperations`
 * so MCP and the local CLI HTTP API share identical behavior.
 */
export function registerSaphrenTools(
  server: McpServer,
  options: RegisterSaphrenToolsOptions,
): void {
  const operations = createWorkspaceOperations(options);
  const origin: ProposalOrigin = { source: "mcp", actor: options.actor ?? { name: "unknown" } };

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
    (input) => callOperation(() => operations.listFiles(input)),
  );

  server.registerTool(
    "read_file",
    {
      title: "Read Workspace File",
      description:
        "Reads a .md or .excalidraw file from the active workspace, returning the live unsaved buffer if currently open.",
      inputSchema: readFileInputSchema,
      outputSchema: readFileOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (input) => callOperation(() => operations.readFile(input)),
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
    (input) => callOperation(() => operations.searchFiles(input)),
  );

  server.registerTool(
    "edit_file",
    {
      title: "Edit Markdown File",
      description:
        "Applies a full-file edit directly to an existing .md file on disk, live-syncs the open editor, and records the change in edit history for instant undo. Pass expectedBaseHash from read_file to reject conflicting writes. Use update_board for .excalidraw boards.",
      inputSchema: editFileInputSchema,
      outputSchema: editFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => callOperation(() => operations.editFile(input, origin)),
  );

  server.registerTool(
    "create_file",
    {
      title: "Create Markdown File",
      description:
        "Creates a new .md file directly on disk (creating missing parent folders automatically) and records the creation in edit history for instant undo. Use create_board for .excalidraw boards.",
      inputSchema: createFileInputSchema,
      outputSchema: createFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => callOperation(() => operations.createFile(input, origin)),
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
    (input) => callOperation(() => operations.createFolder(input, origin)),
  );

  server.registerTool(
    "move_file",
    {
      title: "Move or Rename File or Folder",
      description:
        "Renames or moves an existing .md or .excalidraw file or folder directly on disk (missing destination parent folders are created automatically) and records the move in edit history for instant undo.",
      inputSchema: moveFileInputSchema,
      outputSchema: moveFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => callOperation(() => operations.moveFile(input, origin)),
  );

  server.registerTool(
    "delete_file",
    {
      title: "Move File or Folder to Trash",
      description:
        "Moves an existing .md or .excalidraw file or folder directly to the OS Trash (never permanent rm) and records the deletion in edit history for instant undo.",
      inputSchema: deleteFileInputSchema,
      outputSchema: deleteFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => callOperation(() => operations.deleteFile(input, origin)),
  );

  server.registerTool(
    "create_board",
    {
      title: "Create Excalidraw Board",
      description:
        "Creates a new editable .excalidraw board in the active workspace from Mermaid syntax, Excalidraw element skeletons/elements, or an empty canvas (creating missing parent folders automatically) and records the creation in edit history for instant undo.",
      inputSchema: createBoardInputSchema,
      outputSchema: createBoardOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => callOperation(() => operations.createBoard(input, origin)),
  );

  server.registerTool(
    "update_board",
    {
      title: "Update Excalidraw Board",
      description:
        "Updates an existing .excalidraw board from Mermaid syntax or Excalidraw element skeletons/elements (replace or append below existing content), live-syncs the open canvas, and records the change in edit history for instant undo. Pass expectedBaseHash from read_file to reject conflicting writes.",
      inputSchema: updateBoardInputSchema,
      outputSchema: updateBoardOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) => callOperation(() => operations.updateBoard(input, origin)),
  );
}
