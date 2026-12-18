# Saphren v0.1 Architecture

Saphren uses a **headless TypeScript core** paired with a **thin Electron + React UI shell**. All workspace state, file watching, diffing, conflict detection, and MCP protocol logic live in pure Node/TypeScript modules with zero Electron or React UI dependencies.

## 1. Repository & Module Layout

```text
saphren/
├── electron.vite.config.ts    # electron-vite config for main, preload, and renderer
├── package.json               # Root dependencies & scripts
├── tsconfig.json              # TypeScript project references (node + web)
├── vitest.config.ts           # Unit & integration test runner for core and mcp
├── docs/                      # Planning vault (specs, architecture)
└── src/
    ├── core/                  # Headless domain: sandbox, file I/O, watcher, diffs, proposals
    ├── mcp/                   # Local MCP server (@modelcontextprotocol/sdk) exposing 4 workspace tools
    ├── shared/                # Shared IPC channel names, request/response types, and event payloads
    ├── main/                  # Thin Electron main process: BrowserWindow, IPC handlers, app lifecycle
    ├── preload/               # Thin contextBridge preload exposing typed window.saphren API
    └── renderer/              # Thin React + TypeScript + Tailwind renderer (zero business logic)
```

### Dependency Direction

- `src/core/` depends on nothing else in `src/` (pure Node/TypeScript; zero Electron or React imports).
- `src/mcp/` depends only on `src/core/` (and `@modelcontextprotocol/sdk`).
- `src/shared/` holds pure TypeScript types and IPC channel constants shared across process boundaries.
- `src/main/` depends on `src/core/`, `src/mcp/`, and `src/shared/`, wires them together at startup, registers `ipcMain` handlers, and forwards core events to the renderer.
- `src/preload/` depends only on `src/shared/` and `electron` (`contextBridge`, `ipcRenderer`), exposing the typed `window.saphren` bridge.
- `src/renderer/` calls the main process exclusively through `window.saphren` and listens to typed IPC events.

## 2. Core Domain (`src/core/`)

### Workspace Sandbox

- Every path passed by the UI or an MCP client is lexically normalized (rejecting absolute paths and `..` escapes), resolved relative to `workspace.root`, canonicalized via `fs.realpathSync`, and verified to remain inside `workspace.root`.
- Any path traversal attempt (e.g., `../`), absolute path, or symlink (including dangling symlink chains) escaping the root throws `WorkspaceError` with code `"PathOutsideRoot"`.

### Core Data Types

- **`WorkspaceState`** (owned in the Electron main process):
  - `root: string | null`
  - `openFile: OpenFileBuffer | null` (tracks the active file's relative path, live unsaved text, `contentHash`, `diskHash`, `isDirty`, and `hasExternalConflict`)
  - `proposals: Map<string, PendingChange>` (keyed by UUID; at most one active pending proposal per file path in v0.1—a new `propose_edit` for the same path replaces the prior proposal)
- **`PendingChange`**:
  - `id: string`
  - `path: string` (relative to workspace root)
  - `baseHash: string` (SHA-256 via `node:crypto` of the content the proposal was generated against)
  - `proposedContent: string`
  - `reason: string`
  - `diffLines: DiffLine[]` (computed in `src/core/` via `diff`: `"context" | "added" | "removed"`)
  - `createdAt: string` (ISO-8601)

### State Machines

**Active File Lifecycle**

- `Clean` → user types → `Dirty` (`isDirty` is derived from `contentHash !== diskHash || hasExternalConflict`, so reverting back to saved text returns to `Clean`)
- `Dirty` → user hits `Cmd/Ctrl+S` → verifies disk hash matches `diskHash` before writing atomically to disk and updating `diskHash` → `Clean` (if disk diverged externally, transitions to `ExternalConflict` unless forced with `{ force: true }`)
- `Clean` → file watcher detects external disk edit → silently reloads buffer and emits `file:reloaded` (if deleted on disk while clean, closes `openFile`)
- `Dirty` → file watcher detects external disk edit or deletion → `ExternalConflict` (UI prompts **Reload** via `reloadActiveFile()` when file still exists vs. **Keep Local** via `saveActiveFile({ force: true })` or **Close** via `closeActiveFile({ discardDirty: true })`)

**Proposal Lifecycle**

- Agent calls `propose_edit` → `Pending` (emits `proposal:created`; disk untouched)
- User clicks **Reject** → `Rejected` (removed from queue; disk and buffer untouched)
- User clicks **Accept**:
  - If current content hash equals `baseHash` → writes `proposedContent` atomically to disk, updates open buffer if active, removes proposal → `Accepted`
  - If current content hash differs from `baseHash` → returns `Conflicted` state (UI shows Keep My Edits vs. Overwrite with Proposal)

## 3. Local HTTP API & Optional MCP Server (`src/mcp/`)

- **Transport & Default Mode:** A single local loopback HTTP server binds strictly to `127.0.0.1:4721` with `Host`/`Origin` allowlisting and constant-time `Bearer` token authentication. The **CLI JSON API (`/api/v1/*`) is enabled by default** whenever Saphren is running. The **MCP endpoint (`/mcp`) coexists on the same server and is disabled by default** (`enabled: false` in newly created `<userData>/mcp.json`). Enabling/disabling MCP toggles `/mcp` dynamically (returning `403` and closing MCP sessions when disabled) without interrupting `/api/v1/*`.
- **Shared Operations (`src/mcp/operations.ts`):** Both `/api/v1/*` (`src/mcp/http-api.ts`) and `/mcp` (`src/mcp/tools.ts`) delegate to the same Zod schemas, sandbox error mapping, `expectedBaseHash` conflict guards, `BoardConverter` orchestration, and `McpMutationExecutor`.
- **Provenance:** CLI mutations attach `source: "cli"` with optional `X-Saphren-Actor` / `X-Saphren-Actor-Version` headers. MCP mutations attach `source: "mcp"` with `initialize` handshake `clientInfo`.

### CLI JSON API (`/api/v1/*`)

| **Method** | **Path** | **Purpose** |
|---|---|---|
| `GET` | `/api/v1/status` | Health, workspace-open, and MCP-enabled status |
| `GET` | `/api/v1/files` | Lists `.md`/`.excalidraw` files and folders (`?subpath=`) |
| `GET` | `/api/v1/file` | Reads live buffer or disk file (`?path=`) with `contentHash` |
| `GET` | `/api/v1/search` | Case-insensitive substring search across `.md` files (`?query=`) |
| `POST` | `/api/v1/files/create` | Creates a `.md` file (auto-creates parent folders) |
| `POST` | `/api/v1/files/edit` | Applies a full-file `.md` edit with optional `expectedBaseHash` |
| `POST` | `/api/v1/folders/create` | Creates a folder (auto-creates parent folders) |
| `POST` | `/api/v1/entries/move` | Moves or renames a `.md`/`.excalidraw` file or folder |
| `POST` | `/api/v1/entries/delete` | Moves a file or folder to OS Trash |
| `POST` | `/api/v1/boards/create` | Creates a `.excalidraw` board (Mermaid, elements, or empty) |
| `POST` | `/api/v1/boards/update` | Updates a `.excalidraw` board (`replace` or `append`) |

### `saphren` CLI (`src/cli/`) & Portable Skill (`skills/saphren/SKILL.md`)

- Built to `out/cli/saphren.mjs` via `vite build -c vite.cli.config.ts` with zero external runtime dependencies.
- Discovers `port` and `token` automatically from `<userData>/mcp.json` (overridable via `--url`/`--token`/`--config` or `SAPHREN_URL`/`SAPHREN_TOKEN`/`SAPHREN_CONFIG`).
- Exit codes: `0` success, `1` validation/usage/workspace error, `2` connection/auth error, `3` conflict (`StaleBaseHash`, `AlreadyExists`, `WorkspaceChanged`, or skill target conflict).
- Supports `replace` (read live buffer → exact match replacement → write with `expectedBaseHash`) for surgical Markdown edits.
- Supports `saphren skill install` (symlinks by default, or `--copy`) into `~/.agents/skills/saphren` and `~/.claude/skills/saphren`, plus `saphren skill status`.

### Optional MCP Server (`/mcp`)

- **Transport:** Streamable HTTP (`@modelcontextprotocol/sdk` using `McpServer` + `StreamableHTTPServerTransport` over Node's `http` server) listening strictly on `http://127.0.0.1:4721/mcp`. On `EADDRINUSE` during startup, retries briefly (~500ms) before surfacing a non-blocking port-busy retry state rather than hopping to a random port.
- **Persistence & Lifecycle:** Persists `{ enabled, port, token }` atomically in `<userData>/mcp.json` with `0600` permissions (`McpConfigStore`). Auto-starts on app launch when `enabled: true` and stays enabled across quit/reopen so connected agents survive restarts.
- **Authentication & DNS-Rebinding Protection:** Validates `Host` against an explicit loopback allowlist (`127.0.0.1:<port>`, `localhost:<port>`) and rejects disallowed `Origin` headers with `403 Forbidden` (allowing absent `Origin` for CLI agents). Authenticates every `/mcp` request with a persisted 256-bit Bearer token checked via `crypto.timingSafeEqual` (`401 Unauthorized` on missing/invalid token), with on-demand token rotation (`mcp:regenerate-token`).
- **Session Management:** In-memory session registry keyed by `mcp-session-id` so external CLI agents (Claude Code, Codex, Gemini CLI) can connect concurrently to the running desktop app.
- **Dynamic Workspace Resolution:** Accepts `getWorkspaceState: () => WorkspaceState | null` so the server can remain running with no workspace open or across folder switches.
- **Write Safety Rule:** MCP tools **never** write directly to disk. All edits go through `propose_edit`.

### v0.1 Tool Contract

| **Tool** | **Input JSON** | **Output JSON** | **Notes** |
|---|---|---|---|
| `list_files` | `{ "subpath"?: string }` | `{ "files": string[], "folders": string[] }` | Lists `.md` files and subdirectories (including empty folders) relative to workspace root |
| `read_file` | `{ "path": string }` | `{ "path": string, "content": string, "contentHash": string, "isDirty": boolean }` | Reads live in-memory buffer if file is currently open, else disk |
| `search_files` | `{ "query": string }` | `{ "matches": [{ "path", "line", "snippet" }] }` | Case-insensitive substring search across `.md` files (live buffer for open file) |
| `propose_edit` | `{ "path": string, "newContent": string, "reason": string, "expectedBaseHash"?: string }` | `{ "id": string, "path": string, "baseHash": string, "status": "pending_review" }` | Rejects stale `expectedBaseHash`, computes diff, queues `PendingChange`, triggers optional `onProposalCreated` hook |
| `propose_create_file` | `{ "path": string, "content"?: string, "reason": string }` | `{ "id": string, "path": string, "kind": "create_file", "status": "pending_review" }` | Stages a new `.md` file proposal without writing to disk; missing parent folders are created upon approval |
| `propose_create_folder` | `{ "path": string, "reason": string }` | `{ "id": string, "path": string, "kind": "create_folder", "status": "pending_review" }` | Stages a new directory proposal without writing to disk; missing parent folders are created upon approval |
| `propose_move` | `{ "from": string, "to": string, "reason": string }` | `{ "id": string, "from": string, "to": string, "entryKind": "file" \| "folder", "kind": "move", "missingParents": string[], "status": "pending_review" }` | Stages renaming or moving an existing `.md` file or folder without modifying disk; missing destination parents are created on approval |
| `propose_delete` | `{ "path": string, "reason": string }` | `{ "id": string, "path": string, "entryKind": "file" \| "folder", "kind": "delete", "fileCount"?: number, "folderCount"?: number, "status": "pending_review" }` | Stages moving an existing `.md` file or folder to the OS Trash on explicit user approval (skipped by batch Accept All) |

## 4. Electron IPC Contract (`src/main/` <-> `src/preload/` <-> `src/renderer/`)

All IPC channel names, command signatures, and event payloads live in `src/shared/ipc.ts` so TypeScript enforces end-to-end contract safety across main, preload, and renderer. The `BrowserWindow` runs with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`, exposing a minimal `window.saphren` bridge via `contextBridge`.

### Commands (Renderer → Main via `ipcRenderer.invoke`)

- `pickWorkspace(): Promise<string | null>` _(opens Electron's native `dialog.showOpenDialog` folder picker in `src/main/` because `sandbox: true` and `nodeIntegration: false` prevent the renderer from reading real filesystem paths)_
- `openWorkspace(path: string): Promise<WorkspaceSnapshot>`
- `openFile(path: string, options?: { discardDirty?: boolean }): Promise<OpenFileView>`
- `closeActiveFile(options?: { discardDirty?: boolean }): Promise<void>`
- `updateBuffer(path: string, content: string): Promise<OpenFileView>` _(syncs live editor text to core so MCP `read_file` sees unsaved edits)_
- `saveActiveFile(options?: { force?: boolean }): Promise<SaveActiveFileResult>` _(verifies disk hash before writing; returns `{ status: "saved", buffer } | { status: "conflict", buffer, diskHash }`—pass `{ force: true }` for **Keep Local**)_
- `reloadActiveFile(): Promise<OpenFileView>` _(discards unsaved buffer edits and reloads the active file from disk, e.g., when choosing **Reload** on `ExternalConflict`; throws `NotFound` if the file was deleted externally while keeping the dirty buffer intact)_
- `acceptProposal(id: string, forceOverwrite: boolean): Promise<AcceptResult>`
- `rejectProposal(id: string): Promise<void>`
- `acceptAllProposals(): Promise<BatchAcceptResult>`
- `getMcpStatus(): Promise<McpStatus>` _(returns `{ running, enabled, url, port, configuredPort, token, connectedClients, error }`)_
- `regenerateMcpToken(): Promise<McpStatus>` _(rotates the persisted Bearer token atomically and restarts the server to invalidate prior sessions)_
- `getMcpAgents(): Promise<McpAgentsSnapshot>` _(inspects allowlisted local agent configs for installed, configured, and stale-token status plus manual setup snippets)_
- `installMcpAgent(agentId: McpInstallableAgentId): Promise<McpInstallAgentResult>` _(atomically merges Saphren's Streamable HTTP config into the allowlisted agent config file)_

### Events (Main → Renderer via `webContents.send`)

- `workspace:tree-updated` — file created, renamed, or deleted on disk
- `file:reloaded` / `file:external-conflict` — external disk change on the open file
- `proposal:created` — triggers blue dot in file tree and enables review banner
- `proposal:resolved` — clears blue dot after Accept or Reject

## 5. Architecture Decision Records (ADRs)

- **ADR-001: Headless TypeScript Core + Thin Electron Shell**
  - _Why:_ Keeps the entire codebase in one language (TypeScript), integrates natively with the official `@modelcontextprotocol/sdk`, and provides a predictable Chromium + Node desktop runtime for React + Tailwind (and Excalidraw in v0.2), while keeping `src/core/` and `src/mcp/` decoupled from Electron and UI code.
- **ADR-002: Staged Writes Only via MCP**
  - _Why:_ Enforces the human-directed principle and prevents race conditions when the user has unsaved edits in the active buffer.
- **ADR-003: Streamable HTTP over Stdio for Local MCP**
  - _Why:_ External CLI agents need to connect to an already-running Saphren desktop window rather than spawning a separate headless child process per agent.
- **ADR-004: File-Level Proposal Acceptance in v0.1**
  - _Why:_ Avoids partial-hunk patch reconciliation complexity in v0.1; per-hunk acceptance moves to v0.2.
