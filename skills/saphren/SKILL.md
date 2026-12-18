---
name: saphren
description: Read, search, create, organize, and edit Markdown notes (.md) and Excalidraw boards (.excalidraw) in the active Saphren desktop workspace using the saphren CLI. Use whenever editing or creating Saphren files instead of writing directly to disk.
---

# Saphren CLI Skill

Use the `saphren` CLI whenever you inspect, create, move, delete, or edit Markdown (`.md`) or Excalidraw board (`.excalidraw`) files in Saphren.

## Golden Rule

Always use `saphren` instead of writing directly to workspace files on disk. Going through the CLI keeps Saphren's live unsaved editor buffers in sync, validates `expectedBaseHash` against concurrent edits, records edit history for instant undo, routes deletes to OS Trash, and converts Mermaid or Excalidraw elements into valid `.excalidraw` v2 JSON.

## Setup Check

```bash
saphren status --json
```

- Exit code `0`: Ready (`workspaceOpen: true` required for file/board operations).
- Exit code `2`: Saphren is not running or the token/config cannot be read (`SAPHREN_URL` / `SAPHREN_TOKEN` / `SAPHREN_CONFIG`).
- Exit code `3`: Conflict (`StaleBaseHash`, `AlreadyExists`, or `WorkspaceChanged`). Re-read, reconcile, and retry once.

Pass `--actor <your-agent-name>` (or set `SAPHREN_ACTOR`) so edits are attributed cleanly in Saphren's edit history.

## Markdown Workflows

### Discover & read

```bash
saphren list --json
saphren list projects --json
saphren search "roadmap" --json
saphren read notes/plan.md --json
```

`read --json` returns `{ path, content, contentHash, isDirty }`, reading the live unsaved editor buffer if the file is open.

### Surgical edits (preferred for existing notes)

Use `replace` to avoid resending large files. It reads the live buffer, verifies an exact unique match, and writes back with `expectedBaseHash` set automatically:

```bash
saphren replace notes/plan.md \
  --old "## Old heading" \
  --new "## Updated heading" \
  --reason "Clarify section title" \
  --json
```

- Use `--old-file` / `--new-file` for multi-line snippets.
- Add `--all` to replace every occurrence intentionally; without `--all`, multiple matches fail with `AmbiguousMatch`.
- Pass `--expected-base-hash <hash>` if you already read the file earlier in the turn.

### Full-file create or rewrite

Use stdin heredocs to avoid shell-escaping issues:

```bash
saphren create notes/new.md --stdin --reason "Draft meeting notes" --json <<'EOF'
# Meeting Notes

- Action item 1
EOF

saphren edit notes/plan.md \
  --stdin \
  --expected-base-hash "<contentHash>" \
  --reason "Reorganize plan" \
  --json <<'EOF'
# Plan
...
EOF
```

### Organize & delete

```bash
saphren mkdir projects/q4 --reason "Create Q4 folder" --json
saphren move notes/old.md projects/q4/new.md --reason "Move into Q4 folder" --json
saphren delete notes/obsolete.md --reason "Remove obsolete draft" --json
```

`delete` moves files and folders to the OS Trash and records undo history.

## Excalidraw Board Workflows (`.excalidraw`)

Prefer Mermaid for structured diagrams (flowcharts, sequence, class, ER, state, timeline). Use Excalidraw element skeletons for custom spatial layouts.

### Create or update from Mermaid

```bash
saphren board create diagrams/arch.excalidraw \
  --stdin-mermaid \
  --elbow \
  --reason "Add system architecture diagram" \
  --json <<'EOF'
flowchart LR
  CLI["saphren CLI"] --> API["Local API (/api/v1)"]
  API --> Core["Workspace Core"]
EOF
```

To add a diagram **below** existing canvas drawings without overwriting them, pass `--mode append`:

```bash
saphren board update diagrams/arch.excalidraw \
  --stdin-mermaid \
  --mode append \
  --expected-base-hash "<contentHash>" \
  --reason "Append auth flow" \
  --json <<'EOF'
sequenceDiagram
  Agent->>API: Bearer token
  API-->>Agent: 200 OK
EOF
```

Use `--mode replace` (the default) only when replacing the entire board. Pass `--empty` on `board create` to initialize a blank canvas.

### Create or update from Excalidraw element skeletons

```bash
saphren board create diagrams/sketch.excalidraw \
  --stdin-elements \
  --reason "Create layout sketch" \
  --json <<'EOF'
[
  { "id": "a", "type": "rectangle", "x": 0, "y": 0, "width": 180, "height": 80, "label": { "text": "Client" } },
  { "id": "b", "type": "rectangle", "x": 280, "y": 0, "width": 180, "height": 80, "label": { "text": "Server" } },
  { "type": "arrow", "start": { "id": "a" }, "end": { "id": "b" } }
]
EOF
```

Pass `[]` to `board update --stdin-elements` to clear an existing board.

## Installing This Skill

```bash
saphren skill install          # Symlinks into ~/.agents/skills/saphren and ~/.claude/skills/saphren
saphren skill install --copy   # Copies instead of symlinking
saphren skill status           # Inspects current installation status
```
