import {
  CliError,
  EXIT_CONFLICT,
  EXIT_CONNECTION,
  EXIT_ERROR,
  type CliConnectionConfig,
} from "./config";

/** API status response returned by `GET /api/v1/status`. */
export interface ApiStatusResult {
  readonly ok: boolean;
  readonly version: string;
  readonly workspaceOpen: boolean;
  readonly mcpEnabled: boolean;
}

/** Response returned by `GET /api/v1/files`. */
export interface ApiListFilesResult {
  readonly files: string[];
  readonly folders: string[];
}

/** Response returned by `GET /api/v1/file`. */
export interface ApiReadFileResult {
  readonly path: string;
  readonly content: string;
  readonly contentHash: string;
  readonly isDirty: boolean;
}

/** Response returned by `GET /api/v1/search`. */
export interface ApiSearchResult {
  readonly matches: Array<{
    readonly path: string;
    readonly line: number;
    readonly snippet: string;
  }>;
}

interface ApiErrorPayload {
  readonly error?: { readonly code?: unknown; readonly message?: unknown } | unknown;
}

function exitCodeForHttpError(status: number, code: string): typeof EXIT_CONFLICT | typeof EXIT_CONNECTION | typeof EXIT_ERROR {
  if (status === 401) {
    return EXIT_CONNECTION;
  }
  if (status === 409 || code === "StaleBaseHash" || code === "AlreadyExists" || code === "WorkspaceChanged") {
    return EXIT_CONFLICT;
  }
  return EXIT_ERROR;
}

/**
 * Lightweight zero-dependency HTTP client for Saphren's local `/api/v1/*` server.
 */
export class SaphrenApiClient {
  private readonly config: CliConnectionConfig;

  constructor(config: CliConnectionConfig) {
    this.config = config;
  }

  private headers(includeJsonContentType: boolean): Record<string, string> {
    const out: Record<string, string> = {
      Authorization: `Bearer ${this.config.token}`,
      "X-Saphren-Actor": this.config.actor,
    };
    if (this.config.actorVersion) {
      out["X-Saphren-Actor-Version"] = this.config.actorVersion;
    }
    if (includeJsonContentType) {
      out["Content-Type"] = "application/json";
    }
    return out;
  }

  private async request<T>(
    method: "GET" | "POST",
    route: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const url = `${this.config.baseUrl}${route}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: this.headers(method === "POST"),
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new CliError(
        "ConnectionFailed",
        `Could not reach Saphren at ${this.config.baseUrl}. Is the Saphren desktop app running? (${detail})`,
        EXIT_CONNECTION,
      );
    }

    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const payload = (parsed ?? {}) as ApiErrorPayload;
      const errObj =
        typeof payload.error === "object" && payload.error !== null
          ? (payload.error as { code?: unknown; message?: unknown })
          : null;
      const code =
        typeof errObj?.code === "string" && errObj.code.length > 0
          ? errObj.code
          : res.status === 401
            ? "Unauthorized"
            : `Http${res.status}`;
      const message =
        typeof errObj?.message === "string" && errObj.message.length > 0
          ? errObj.message
          : typeof payload.error === "string" && payload.error.length > 0
            ? payload.error
            : `Request failed with HTTP ${res.status}.`;
      throw new CliError(code, message, exitCodeForHttpError(res.status, code));
    }

    return parsed as T;
  }

  status(): Promise<ApiStatusResult> {
    return this.request("GET", "/status");
  }

  listFiles(subpath?: string): Promise<ApiListFilesResult> {
    const query = subpath ? `?subpath=${encodeURIComponent(subpath)}` : "";
    return this.request("GET", `/files${query}`);
  }

  readFile(filePath: string): Promise<ApiReadFileResult> {
    return this.request("GET", `/file?path=${encodeURIComponent(filePath)}`);
  }

  searchFiles(query: string): Promise<ApiSearchResult> {
    return this.request("GET", `/search?query=${encodeURIComponent(query)}`);
  }

  createFile(input: {
    path: string;
    content?: string;
    reason: string;
  }): Promise<Record<string, unknown>> {
    return this.request("POST", "/files/create", input);
  }

  editFile(input: {
    path: string;
    newContent: string;
    reason: string;
    expectedBaseHash?: string;
  }): Promise<Record<string, unknown>> {
    return this.request("POST", "/files/edit", input);
  }

  createFolder(input: { path: string; reason: string }): Promise<Record<string, unknown>> {
    return this.request("POST", "/folders/create", input);
  }

  moveEntry(input: {
    from: string;
    to: string;
    reason: string;
    expectedBaseHash?: string;
  }): Promise<Record<string, unknown>> {
    return this.request("POST", "/entries/move", input);
  }

  deleteEntry(input: {
    path: string;
    reason: string;
    expectedBaseHash?: string;
  }): Promise<Record<string, unknown>> {
    return this.request("POST", "/entries/delete", input);
  }

  createBoard(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request("POST", "/boards/create", input);
  }

  updateBoard(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request("POST", "/boards/update", input);
  }
}
