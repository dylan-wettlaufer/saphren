import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { CORE_VERSION } from "@core/index";
import type { ProposalActor, ProposalOrigin } from "@shared/workspace-types";
import { API_V1_PREFIX } from "./config-store";
import {
  OperationError,
  createBoardInputSchema,
  createFileInputSchema,
  createFolderInputSchema,
  deleteFileInputSchema,
  editFileInputSchema,
  moveFileInputSchema,
  updateBoardInputSchema,
  type WorkspaceOperations,
  type WorkspaceStateGetter,
} from "./operations";

const DEFAULT_CLI_ACTOR_NAME = "saphren-cli";

const createFileBodySchema = z.object(createFileInputSchema);
const editFileBodySchema = z.object(editFileInputSchema);
const createFolderBodySchema = z.object(createFolderInputSchema);
const moveFileBodySchema = z.object(moveFileInputSchema);
const deleteFileBodySchema = z.object(deleteFileInputSchema);
const createBoardBodySchema = z.object(createBoardInputSchema);
const updateBoardBodySchema = z.object(updateBoardInputSchema);

/** Context passed to `handleApiV1Request` from the shared local HTTP server. */
export interface ApiV1HandlerContext {
  readonly operations: WorkspaceOperations;
  readonly getWorkspaceState: WorkspaceStateGetter;
  readonly isMcpEnabled: () => boolean;
  readonly readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  readonly sendJson: (
    res: ServerResponse,
    statusCode: number,
    body: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ) => void;
  readonly isPayloadTooLargeError: (err: unknown) => boolean;
}

function headerToString(header: string | string[] | undefined): string {
  return typeof header === "string" ? header.trim() : "";
}

function extractCliOrigin(req: IncomingMessage): ProposalOrigin {
  const rawName = headerToString(req.headers["x-saphren-actor"]);
  const rawVersion = headerToString(req.headers["x-saphren-actor-version"]);
  const name = rawName.length > 0 ? rawName.slice(0, 128) : DEFAULT_CLI_ACTOR_NAME;
  const version = rawVersion.length > 0 ? rawVersion.slice(0, 64) : undefined;
  const actor: ProposalActor = version ? { name, version } : { name };
  return { source: "cli", actor };
}

function formatZodError(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) {
    return "Invalid request payload.";
  }
  const field = first.path.length > 0 ? `${first.path.join(".")}: ` : "";
  return `${field}${first.message}`;
}

function sendOperationError(
  ctx: ApiV1HandlerContext,
  res: ServerResponse,
  err: unknown,
): void {
  if (err instanceof OperationError) {
    ctx.sendJson(res, err.httpStatus, {
      error: { code: err.code, message: err.message },
    });
    return;
  }
  ctx.sendJson(res, 500, {
    error: { code: "InternalError", message: "Unexpected workspace error." },
  });
}

async function parsePostBody<T extends z.ZodTypeAny>(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ApiV1HandlerContext,
  schema: T,
): Promise<z.infer<T> | null> {
  const contentType = req.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    ctx.sendJson(res, 415, {
      error: {
        code: "UnsupportedMediaType",
        message: "Expected Content-Type: application/json.",
      },
    });
    return null;
  }

  let rawBody: unknown;
  try {
    rawBody = await ctx.readJsonBody(req);
  } catch (err) {
    if (ctx.isPayloadTooLargeError(err)) {
      ctx.sendJson(res, 413, {
        error: {
          code: "PayloadTooLarge",
          message: "Request body exceeds maximum allowed size.",
        },
      });
      return null;
    }
    ctx.sendJson(res, 400, {
      error: { code: "InvalidJson", message: "Request body is not valid JSON." },
    });
    return null;
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    ctx.sendJson(res, 400, {
      error: { code: "InvalidInput", message: formatZodError(parsed.error) },
    });
    return null;
  }
  return parsed.data;
}

function expectMethod(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ApiV1HandlerContext,
  expected: "GET" | "POST",
): boolean {
  const method = req.method?.toUpperCase();
  if (method === expected) {
    return true;
  }
  ctx.sendJson(
    res,
    405,
    { error: { code: "MethodNotAllowed", message: `Method ${method ?? "UNKNOWN"} not allowed.` } },
    { Allow: expected },
  );
  return false;
}

/**
 * Handles an authenticated local CLI/JSON API request under `/api/v1/*`.
 */
export async function handleApiV1Request(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: ApiV1HandlerContext,
): Promise<void> {
  const route = url.pathname.slice(API_V1_PREFIX.length);
  const origin = extractCliOrigin(req);

  try {
    switch (route) {
      case "/status": {
        if (!expectMethod(req, res, ctx, "GET")) {
          return;
        }
        ctx.sendJson(res, 200, {
          ok: true,
          version: CORE_VERSION,
          workspaceOpen: ctx.getWorkspaceState() !== null,
          mcpEnabled: ctx.isMcpEnabled(),
        });
        return;
      }

      case "/files": {
        if (!expectMethod(req, res, ctx, "GET")) {
          return;
        }
        const subpath = url.searchParams.get("subpath") ?? undefined;
        const result = await ctx.operations.listFiles({
          subpath: subpath && subpath.length > 0 ? subpath : undefined,
        });
        ctx.sendJson(res, 200, result);
        return;
      }

      case "/file": {
        if (!expectMethod(req, res, ctx, "GET")) {
          return;
        }
        const filePath = url.searchParams.get("path") ?? "";
        if (filePath.length === 0) {
          ctx.sendJson(res, 400, {
            error: { code: "InvalidInput", message: "Missing required query parameter: path." },
          });
          return;
        }
        const result = await ctx.operations.readFile({ path: filePath });
        ctx.sendJson(res, 200, result);
        return;
      }

      case "/search": {
        if (!expectMethod(req, res, ctx, "GET")) {
          return;
        }
        const query = url.searchParams.get("query") ?? "";
        if (query.length === 0) {
          ctx.sendJson(res, 400, {
            error: { code: "InvalidInput", message: "Missing required query parameter: query." },
          });
          return;
        }
        const result = await ctx.operations.searchFiles({ query });
        ctx.sendJson(res, 200, result);
        return;
      }

      case "/files/create": {
        if (!expectMethod(req, res, ctx, "POST")) {
          return;
        }
        const body = await parsePostBody(req, res, ctx, createFileBodySchema);
        if (!body) {
          return;
        }
        const result = await ctx.operations.createFile(body, origin);
        ctx.sendJson(res, 201, result);
        return;
      }

      case "/files/edit": {
        if (!expectMethod(req, res, ctx, "POST")) {
          return;
        }
        const body = await parsePostBody(req, res, ctx, editFileBodySchema);
        if (!body) {
          return;
        }
        const result = await ctx.operations.editFile(body, origin);
        ctx.sendJson(res, 200, result);
        return;
      }

      case "/folders/create": {
        if (!expectMethod(req, res, ctx, "POST")) {
          return;
        }
        const body = await parsePostBody(req, res, ctx, createFolderBodySchema);
        if (!body) {
          return;
        }
        const result = await ctx.operations.createFolder(body, origin);
        ctx.sendJson(res, 201, result);
        return;
      }

      case "/entries/move": {
        if (!expectMethod(req, res, ctx, "POST")) {
          return;
        }
        const body = await parsePostBody(req, res, ctx, moveFileBodySchema);
        if (!body) {
          return;
        }
        const result = await ctx.operations.moveFile(body, origin);
        ctx.sendJson(res, 200, result);
        return;
      }

      case "/entries/delete": {
        if (!expectMethod(req, res, ctx, "POST")) {
          return;
        }
        const body = await parsePostBody(req, res, ctx, deleteFileBodySchema);
        if (!body) {
          return;
        }
        const result = await ctx.operations.deleteFile(body, origin);
        ctx.sendJson(res, 200, result);
        return;
      }

      case "/boards/create": {
        if (!expectMethod(req, res, ctx, "POST")) {
          return;
        }
        const body = await parsePostBody(req, res, ctx, createBoardBodySchema);
        if (!body) {
          return;
        }
        const result = await ctx.operations.createBoard(body, origin);
        ctx.sendJson(res, 201, result);
        return;
      }

      case "/boards/update": {
        if (!expectMethod(req, res, ctx, "POST")) {
          return;
        }
        const body = await parsePostBody(req, res, ctx, updateBoardBodySchema);
        if (!body) {
          return;
        }
        const result = await ctx.operations.updateBoard(body, origin);
        ctx.sendJson(res, 200, result);
        return;
      }

      default:
        ctx.sendJson(res, 404, {
          error: { code: "NotFound", message: `Unknown API route: ${url.pathname}` },
        });
    }
  } catch (err) {
    sendOperationError(ctx, res, err);
  }
}
