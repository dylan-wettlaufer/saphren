import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { WorkspaceError, type PendingChange, type WorkspaceState } from "@core/index";
import type { ProposalActor } from "@shared/workspace-types";

/** Getter returning the currently open workspace state, or `null` if none is open. */
export type WorkspaceStateGetter = () => WorkspaceState | null;

/** Options for registering Saphren's workspace tools on an `McpServer` instance. */
export interface RegisterSaphrenToolsOptions {
  /** Dynamic workspace getter evaluated on every tool invocation. */
  getWorkspaceState: WorkspaceStateGetter;
  /** Optional hook invoked after a new edit proposal is queued. */
  onProposalCreated?: (proposal: PendingChange) => void;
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

const proposeEditInputSchema = {
  path: z.string().min(1).describe("Relative path to an existing .md file inside the workspace."),
  newContent: z.string().describe("Full proposed Markdown content for the file."),
  reason: z.string().min(1).describe("Brief explanation of why this edit is proposed."),
  expectedBaseHash: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional SHA-256 contentHash from read_file. Rejects the proposal if the file changed since reading.",
    ),
};

const proposeEditOutputSchema = {
  id: z.string(),
  path: z.string(),
  baseHash: z.string(),
  status: z.literal("pending_review"),
};

const proposeCreateFileInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Relative path for the new .md file inside the workspace (missing parent folders are created on approval).",
    ),
  content: z
    .string()
    .optional()
    .describe("Optional initial Markdown content for the new file (defaults to empty)."),
  reason: z.string().min(1).describe("Brief explanation of why this file should be created."),
};

const proposeCreateFileOutputSchema = {
  id: z.string(),
  path: z.string(),
  kind: z.literal("create_file"),
  status: z.literal("pending_review"),
};

const proposeCreateFolderInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Relative path for the new folder inside the workspace (missing parent folders are created on approval).",
    ),
  reason: z.string().min(1).describe("Brief explanation of why this folder should be created."),
};

const proposeCreateFolderOutputSchema = {
  id: z.string(),
  path: z.string(),
  kind: z.literal("create_folder"),
  status: z.literal("pending_review"),
};

const proposeMoveInputSchema = {
  from: z
    .string()
    .min(1)
    .describe("Relative path to an existing .md file or folder inside the workspace."),
  to: z
    .string()
    .min(1)
    .describe(
      "Destination relative path inside the workspace (files must keep a .md extension; missing parent folders are created on approval).",
    ),
  reason: z
    .string()
    .min(1)
    .describe("Brief explanation of why this file or folder should be renamed or moved."),
};

const proposeMoveOutputSchema = {
  id: z.string(),
  from: z.string(),
  to: z.string(),
  entryKind: z.enum(["file", "folder"]),
  kind: z.literal("move"),
  missingParents: z.array(z.string()),
  status: z.literal("pending_review"),
};

const proposeDeleteInputSchema = {
  path: z
    .string()
    .min(1)
    .describe("Relative path to an existing .md file or folder inside the workspace."),
  reason: z
    .string()
    .min(1)
    .describe("Brief explanation of why this file or folder should be moved to OS Trash."),
};

const proposeDeleteOutputSchema = {
  id: z.string(),
  path: z.string(),
  entryKind: z.enum(["file", "folder"]),
  kind: z.literal("delete"),
  fileCount: z.number().int().nonnegative().optional(),
  folderCount: z.number().int().nonnegative().optional(),
  status: z.literal("pending_review"),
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
      return "UnsupportedFileType: Only .md files are accessible in Saphren.";
    case "NotFound":
      return "NotFound: Target file or directory does not exist in the active workspace.";
    case "NotADirectory":
      return "NotADirectory: Target subpath or parent path is not a directory.";
    case "NotAFile":
      return "NotAFile: Target path is not a regular file.";
    case "AlreadyExists":
      return "AlreadyExists: A file, directory, or conflicting proposal already exists at that path.";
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

function runWithWorkspace(
  getWorkspaceState: WorkspaceStateGetter,
  handler: (state: WorkspaceState) => CallToolResult,
): CallToolResult {
  const state = getWorkspaceState();
  if (!state) {
    return errorResult("NoWorkspaceOpen: No workspace is currently open in Saphren.");
  }

  try {
    return handler(state);
  } catch (err) {
    if (err instanceof WorkspaceError) {
      return errorResult(formatWorkspaceError(err));
    }
    return errorResult("InternalError: Unexpected workspace error.");
  }
}

/**
 * Registers Saphren's workspace tools (`list_files`, `read_file`, `search_files`,
 * `propose_edit`, `propose_create_file`, `propose_create_folder`, `propose_move`,
 * and `propose_delete`) on the provided `McpServer`.
 *
 * Tools never write directly to disk; all mutations are staged as proposals
 * awaiting explicit user approval.
 */
export function registerSaphrenTools(
  server: McpServer,
  options: RegisterSaphrenToolsOptions,
): void {
  const { getWorkspaceState, onProposalCreated, actor } = options;
  const origin = { source: "mcp" as const, actor: actor ?? { name: "unknown" } };

  server.registerTool(
    "list_files",
    {
      title: "List Workspace Files and Folders",
      description:
        "Lists all .md file paths and subdirectories (including empty folders) in the active Saphren workspace (or under an optional relative subpath).",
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
    "propose_edit",
    {
      title: "Propose Markdown Edit",
      description:
        "Stages a proposed full-file edit to an existing .md file for user review without modifying disk.",
      inputSchema: proposeEditInputSchema,
      outputSchema: proposeEditOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, newContent, reason, expectedBaseHash }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        if (expectedBaseHash !== undefined) {
          const current = state.readFile(path);
          if (current.contentHash !== expectedBaseHash) {
            return errorResult(
              `StaleBaseHash: File '${current.path}' has changed since it was read (expected ${expectedBaseHash}, current ${current.contentHash}). Re-read the file with read_file before proposing an edit.`,
            );
          }
        }

        const proposal = state.proposeEdit(path, newContent, reason, origin);
        onProposalCreated?.(proposal);

        return okResult({
          id: proposal.id,
          path: proposal.path,
          baseHash: proposal.baseHash ?? "",
          status: "pending_review",
        });
      }),
  );

  server.registerTool(
    "propose_create_file",
    {
      title: "Propose New Markdown File",
      description:
        "Stages a proposed new .md file for user review without modifying disk. Missing parent folders are created automatically upon approval.",
      inputSchema: proposeCreateFileInputSchema,
      outputSchema: proposeCreateFileOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, content, reason }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        const proposal = state.proposeCreateFile(path, content ?? "", reason, origin);
        onProposalCreated?.(proposal);

        return okResult({
          id: proposal.id,
          path: proposal.path,
          kind: "create_file",
          status: "pending_review",
        });
      }),
  );

  server.registerTool(
    "propose_create_folder",
    {
      title: "Propose New Folder",
      description:
        "Stages a proposed new folder for user review without modifying disk. Missing parent folders are created automatically upon approval.",
      inputSchema: proposeCreateFolderInputSchema,
      outputSchema: proposeCreateFolderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, reason }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        const proposal = state.proposeCreateFolder(path, reason, origin);
        onProposalCreated?.(proposal);

        return okResult({
          id: proposal.id,
          path: proposal.path,
          kind: "create_folder",
          status: "pending_review",
        });
      }),
  );

  server.registerTool(
    "propose_move",
    {
      title: "Propose Move or Rename",
      description:
        "Stages a proposed rename or move for an existing .md file or folder without modifying disk. Files must retain a .md extension; missing destination parent folders are created automatically upon approval.",
      inputSchema: proposeMoveInputSchema,
      outputSchema: proposeMoveOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ from, to, reason }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        const proposal = state.proposeMove(from, to, reason, origin);
        onProposalCreated?.(proposal);

        return okResult({
          id: proposal.id,
          from: proposal.path,
          to: proposal.targetPath ?? to,
          entryKind: proposal.entryKind ?? "file",
          kind: "move",
          missingParents: proposal.missingParents ? [...proposal.missingParents] : [],
          status: "pending_review",
        });
      }),
  );

  server.registerTool(
    "propose_delete",
    {
      title: "Propose Move to Trash",
      description:
        "Stages a proposed deletion of an existing .md file or folder without modifying disk. Accepting moves the target to the OS Trash (never permanent rm).",
      inputSchema: proposeDeleteInputSchema,
      outputSchema: proposeDeleteOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ path, reason }) =>
      runWithWorkspace(getWorkspaceState, (state) => {
        const proposal = state.proposeDelete(path, reason, origin);
        onProposalCreated?.(proposal);

        return okResult({
          id: proposal.id,
          path: proposal.path,
          entryKind: proposal.entryKind ?? "file",
          kind: "delete",
          ...(proposal.deleteSummary
            ? {
                fileCount: proposal.deleteSummary.fileCount,
                folderCount: proposal.deleteSummary.folderCount,
              }
            : {}),
          status: "pending_review",
        });
      }),
  );
}
