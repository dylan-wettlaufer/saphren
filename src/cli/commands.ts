import * as fs from "node:fs";
import { parseArgs } from "node:util";
import { SaphrenApiClient } from "./client";
import {
  CliError,
  EXIT_CONFLICT,
  EXIT_ERROR,
  EXIT_OK,
  resolveConnectionConfig,
  type CliExitCode,
} from "./config";
import {
  getSkillStatus,
  installSkill,
  throwIfSkillConflict,
  type SkillInstallTarget,
} from "./skill-install";

/** Injectable I/O handles enabling fast in-process CLI testing. */
export interface CliIo {
  readonly writeOut: (text: string) => void;
  readonly writeErr: (text: string) => void;
  readonly readStdin: () => Promise<string>;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
}

const DEFAULT_IO: CliIo = {
  writeOut: (text) => {
    process.stdout.write(text);
  },
  writeErr: (text) => {
    process.stderr.write(text);
  },
  readStdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer));
    }
    return Buffer.concat(chunks).toString("utf8");
  },
};

const HELP_TEXT = `Saphren CLI — edit Markdown notes and Excalidraw boards in a running Saphren app.

Usage:
  saphren <command> [args] [options]

Workspace commands:
  status                               Check local API connection & workspace state
  list [subpath]                       List .md / .excalidraw files and folders
  read <path>                          Read a file (live unsaved buffer if open)
  search <query>                       Search Markdown files case-insensitively
  create <path> --reason <text>        Create a new .md file (--content | --file | --stdin)
  edit <path> --reason <text>          Replace a .md file's full content (--content | --file | --stdin)
  replace <path> --reason <text>       Exact-match replace inside a .md file (--old/--old-file, --new/--new-file, [--all])
  mkdir <path> --reason <text>         Create a folder (auto-creates parent folders)
  move <from> <to> --reason <text>     Move or rename a file or folder
  delete <path> --reason <text>        Move a file or folder to OS Trash

Board commands (.excalidraw):
  board create <path> --reason <text>  Create a board (--mermaid | --mermaid-file | --stdin-mermaid | --elements-file | --stdin-elements | --empty)
  board update <path> --reason <text>  Update a board (--mode replace|append, same content flags)

Skill commands:
  skill install                        Symlink (or --copy) skills/saphren into ~/.agents/skills/saphren and ~/.claude/skills/saphren
  skill status                         Show install status for agent skill locations

Global options:
  --json                               Emit structured JSON output
  --url <url>                          Override Saphren API URL (env: SAPHREN_URL)
  --token <token>                      Override Bearer token (env: SAPHREN_TOKEN)
  --config <path>                      Override mcp.json path (env: SAPHREN_CONFIG)
  --actor <name>                       Override actor name in edit history (env: SAPHREN_ACTOR)
  --actor-version <ver>                Optional actor version (env: SAPHREN_ACTOR_VERSION)
  --expected-base-hash <hash>          Reject mutation if contentHash changed (exit 3)
  -h, --help                           Show this help message

Exit codes:
  0  Success
  1  Validation, usage, or workspace error
  2  Connection or authentication error
  3  Conflict (StaleBaseHash, AlreadyExists, WorkspaceChanged, or existing skill target)
`;

const DASH_SAFE_VALUE_FLAGS = new Set([
  "--old",
  "--new",
  "--content",
  "--mermaid",
  "--reason",
]);

function normalizeDashValueFlags(argv: readonly string[]): string[] {
  const normalized: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--") {
      normalized.push(...argv.slice(i));
      break;
    }
    if (DASH_SAFE_VALUE_FLAGS.has(token) && i + 1 < argv.length) {
      // Rewrite `--flag -value` into `--flag=-value` so util.parseArgs accepts dash-prefixed Markdown.
      normalized.push(`${token}=${argv[i + 1]!}`);
      i += 1;
      continue;
    }
    normalized.push(token);
  }
  return normalized;
}

function parseCliFlags(argv: readonly string[]) {
  try {
    return parseArgs({
      args: normalizeDashValueFlags(argv),
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: "boolean", short: "h" },
        json: { type: "boolean" },
        url: { type: "string" },
        token: { type: "string" },
        config: { type: "string" },
        actor: { type: "string" },
        "actor-version": { type: "string" },
        reason: { type: "string" },
        content: { type: "string" },
        file: { type: "string" },
        stdin: { type: "boolean" },
        "expected-base-hash": { type: "string" },
        old: { type: "string" },
        "old-file": { type: "string" },
        new: { type: "string" },
        "new-file": { type: "string" },
        all: { type: "boolean" },
        mermaid: { type: "string" },
        "mermaid-file": { type: "string" },
        "stdin-mermaid": { type: "boolean" },
        "elements-file": { type: "string" },
        "stdin-elements": { type: "boolean" },
        empty: { type: "boolean" },
        mode: { type: "string" },
        elbow: { type: "boolean" },
        "font-size": { type: "string" },
        "app-state-file": { type: "string" },
        "files-file": { type: "string" },
        target: { type: "string" },
        copy: { type: "boolean" },
        force: { type: "boolean" },
        dir: { type: "string" },
        source: { type: "string" },
      },
    });
  } catch (err) {
    throw new CliError(
      "InvalidArgs",
      err instanceof Error ? err.message : String(err),
      EXIT_ERROR,
    );
  }
}

type ParsedValues = ReturnType<typeof parseCliFlags>["values"];

function requirePositional(positionals: readonly string[], index: number, label: string): string {
  const value = positionals[index];
  if (!value || value.trim().length === 0) {
    throw new CliError("InvalidArgs", `Missing required argument: <${label}>.`, EXIT_ERROR);
  }
  return value;
}

function requireReason(values: ParsedValues): string {
  const reason = values.reason?.trim();
  if (!reason) {
    throw new CliError("InvalidArgs", "Missing required option: --reason <text>.", EXIT_ERROR);
  }
  return reason;
}

function readUtf8File(filePath: string, label: string): string {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new CliError(
      "FileReadError",
      `Could not read ${label} file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
      EXIT_ERROR,
    );
  }
}

function readJsonFileObject(filePath: string, label: string): Record<string, unknown> {
  const raw = readUtf8File(filePath, label);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliError("InvalidJson", `${label} file "${filePath}" is not valid JSON.`, EXIT_ERROR);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CliError("InvalidJson", `${label} file "${filePath}" must contain a JSON object.`, EXIT_ERROR);
  }
  return parsed as Record<string, unknown>;
}

function parseElementsJson(raw: string, sourceLabel: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliError("InvalidJson", `${sourceLabel} is not valid JSON.`, EXIT_ERROR);
  }
  if (!Array.isArray(parsed)) {
    throw new CliError("InvalidInput", `${sourceLabel} must be a JSON array of Excalidraw elements.`, EXIT_ERROR);
  }
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new CliError(
        "InvalidInput",
        `Every item in ${sourceLabel} must be a JSON object.`,
        EXIT_ERROR,
      );
    }
  }
  return parsed as Record<string, unknown>[];
}

async function resolveTextInput(
  values: ParsedValues,
  io: CliIo,
  options: { required: boolean },
): Promise<string | undefined> {
  const count =
    (values.content !== undefined ? 1 : 0) +
    (values.file !== undefined ? 1 : 0) +
    (values.stdin ? 1 : 0);
  if (count > 1) {
    throw new CliError(
      "InvalidArgs",
      "Provide only one of --content, --file, or --stdin.",
      EXIT_ERROR,
    );
  }
  if (values.content !== undefined) {
    return values.content;
  }
  if (values.file !== undefined) {
    return readUtf8File(values.file, "--file");
  }
  if (values.stdin) {
    return io.readStdin();
  }
  if (options.required) {
    throw new CliError(
      "InvalidArgs",
      "Provide content via --content <text>, --file <path>, or --stdin.",
      EXIT_ERROR,
    );
  }
  return undefined;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = 0;
  while (true) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) {
      return count;
    }
    count += 1;
    index = found + needle.length;
  }
}

function parseSkillTarget(raw: string | undefined): SkillInstallTarget {
  if (!raw || raw === "all") {
    return "all";
  }
  if (raw === "agents" || raw === "claude") {
    return raw;
  }
  throw new CliError(
    "InvalidArgs",
    `Invalid --target "${raw}". Expected one of: agents, claude, all.`,
    EXIT_ERROR,
  );
}

function buildBoardPayload(
  values: ParsedValues,
  io: CliIo,
  isCreate: boolean,
): Promise<Record<string, unknown>> {
  return (async () => {
    const mermaidCount =
      (values.mermaid !== undefined ? 1 : 0) +
      (values["mermaid-file"] !== undefined ? 1 : 0) +
      (values["stdin-mermaid"] ? 1 : 0);
    const elementsCount =
      (values["elements-file"] !== undefined ? 1 : 0) +
      (values["stdin-elements"] ? 1 : 0);
    const emptyFlag = Boolean(values.empty);

    if (mermaidCount > 1) {
      throw new CliError(
        "InvalidArgs",
        "Provide only one of --mermaid, --mermaid-file, or --stdin-mermaid.",
        EXIT_ERROR,
      );
    }
    if (elementsCount > 1) {
      throw new CliError(
        "InvalidArgs",
        "Provide only one of --elements-file or --stdin-elements.",
        EXIT_ERROR,
      );
    }
    const modeCount = (mermaidCount > 0 ? 1 : 0) + (elementsCount > 0 ? 1 : 0) + (emptyFlag ? 1 : 0);
    if (modeCount > 1) {
      throw new CliError(
        "InvalidArgs",
        "Provide only one board source: Mermaid, Excalidraw elements, or --empty.",
        EXIT_ERROR,
      );
    }
    if (!isCreate && emptyFlag) {
      throw new CliError(
        "InvalidArgs",
        "--empty is only valid for `board create`. To clear an existing board, pass [] via --stdin-elements or --elements-file.",
        EXIT_ERROR,
      );
    }
    if (!isCreate && modeCount === 0) {
      throw new CliError(
        "InvalidArgs",
        "Provide Mermaid (--mermaid / --mermaid-file / --stdin-mermaid) or elements (--elements-file / --stdin-elements).",
        EXIT_ERROR,
      );
    }

    const payload: Record<string, unknown> = {};

    if (values.mermaid !== undefined) {
      payload["mermaid"] = values.mermaid;
    } else if (values["mermaid-file"] !== undefined) {
      payload["mermaid"] = readUtf8File(values["mermaid-file"], "--mermaid-file");
    } else if (values["stdin-mermaid"]) {
      payload["mermaid"] = await io.readStdin();
    } else if (values["elements-file"] !== undefined) {
      const raw = readUtf8File(values["elements-file"], "--elements-file");
      payload["elements"] = parseElementsJson(raw, "--elements-file");
    } else if (values["stdin-elements"]) {
      const raw = await io.readStdin();
      payload["elements"] = parseElementsJson(raw, "--stdin-elements");
    }

    if (values.elbow || values["font-size"] !== undefined) {
      const mermaidConfig: Record<string, unknown> = {};
      if (values.elbow) {
        mermaidConfig["elbow"] = true;
      }
      if (values["font-size"] !== undefined) {
        const fontSize = Number(values["font-size"]);
        if (!Number.isFinite(fontSize) || fontSize <= 0) {
          throw new CliError("InvalidArgs", "--font-size must be a positive number.", EXIT_ERROR);
        }
        mermaidConfig["fontSize"] = fontSize;
      }
      payload["mermaidConfig"] = mermaidConfig;
    }

    if (values["app-state-file"] !== undefined) {
      payload["appState"] = readJsonFileObject(values["app-state-file"], "--app-state-file");
    }
    if (values["files-file"] !== undefined) {
      payload["files"] = readJsonFileObject(values["files-file"], "--files-file");
    }

    return payload;
  })();
}

function writeJson(io: CliIo, payload: unknown): void {
  io.writeOut(`${JSON.stringify(payload, null, 2)}\n`);
}

function createClient(values: ParsedValues, io: CliIo): SaphrenApiClient {
  const config = resolveConnectionConfig({
    url: values.url,
    token: values.token,
    configPath: values.config,
    actor: values.actor,
    actorVersion: values["actor-version"],
    env: io.env,
    platform: io.platform,
    homeDir: io.homeDir,
  });
  return new SaphrenApiClient(config);
}

/**
 * Executes a `saphren` CLI invocation and returns its exit code without calling `process.exit`.
 */
export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
): Promise<CliExitCode> {
  let jsonOutput = false;
  try {
    const { values, positionals } = parseCliFlags(argv);
    jsonOutput = Boolean(values.json);

    if (values.help || positionals.length === 0) {
      io.writeOut(HELP_TEXT);
      return EXIT_OK;
    }

    const command = positionals[0]!;

    if (command === "skill") {
      const sub = positionals[1];
      if (sub === "install") {
        const target = parseSkillTarget(values.target);
        const outcome = installSkill({
          target,
          copy: Boolean(values.copy),
          force: Boolean(values.force),
          dir: values.dir,
          source: values.source,
          homeDir: io.homeDir,
        });
        if (jsonOutput) {
          writeJson(io, outcome);
          return outcome.hasConflict ? EXIT_CONFLICT : EXIT_OK;
        }
        for (const res of outcome.results) {
          const suffix = res.message ? ` — ${res.message}` : "";
          io.writeOut(`${res.action} (${res.mode}): ${res.path}${suffix}\n`);
        }
        throwIfSkillConflict(outcome.results);
        return EXIT_OK;
      }

      if (sub === "status") {
        const target = parseSkillTarget(values.target);
        const status = getSkillStatus({
          target,
          dir: values.dir,
          source: values.source,
          homeDir: io.homeDir,
        });
        if (jsonOutput) {
          writeJson(io, status);
        } else {
          io.writeOut(`Source: ${status.source}\n`);
          for (const t of status.targets) {
            const state = t.exists
              ? t.pointsToSource
                ? `${t.mode} (up to date)`
                : `${t.mode} (differs)`
              : "missing";
            io.writeOut(`- ${t.target}: ${t.path} [${state}]\n`);
          }
        }
        return EXIT_OK;
      }

      throw new CliError(
        "InvalidArgs",
        `Unknown skill subcommand "${sub ?? ""}". Use "skill install" or "skill status".`,
        EXIT_ERROR,
      );
    }

    const client = createClient(values, io);

    switch (command) {
      case "status": {
        const result = await client.status();
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          io.writeOut(
            `Saphren ${result.version} | workspace: ${result.workspaceOpen ? "open" : "none"} | mcp: ${result.mcpEnabled ? "enabled" : "disabled"}\n`,
          );
        }
        return EXIT_OK;
      }

      case "list": {
        const subpath = positionals[1];
        const result = await client.listFiles(subpath);
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          for (const folder of result.folders) {
            io.writeOut(`${folder}/\n`);
          }
          for (const file of result.files) {
            io.writeOut(`${file}\n`);
          }
        }
        return EXIT_OK;
      }

      case "read": {
        const filePath = requirePositional(positionals, 1, "path");
        const result = await client.readFile(filePath);
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          io.writeOut(result.content);
        }
        return EXIT_OK;
      }

      case "search": {
        const query = requirePositional(positionals, 1, "query");
        const result = await client.searchFiles(query);
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          for (const m of result.matches) {
            io.writeOut(`${m.path}:${m.line}: ${m.snippet}\n`);
          }
        }
        return EXIT_OK;
      }

      case "create": {
        const filePath = requirePositional(positionals, 1, "path");
        const reason = requireReason(values);
        const content = await resolveTextInput(values, io, { required: false });
        const result = await client.createFile({
          path: filePath,
          ...(content !== undefined ? { content } : {}),
          reason,
        });
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          io.writeOut(`Created ${String(result["path"])}\n`);
        }
        return EXIT_OK;
      }

      case "edit": {
        const filePath = requirePositional(positionals, 1, "path");
        const reason = requireReason(values);
        const newContent = await resolveTextInput(values, io, { required: true });
        const result = await client.editFile({
          path: filePath,
          newContent: newContent!,
          reason,
          ...(values["expected-base-hash"]
            ? { expectedBaseHash: values["expected-base-hash"] }
            : {}),
        });
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          io.writeOut(`Edited ${String(result["path"])} (${String(result["resultHash"]).slice(0, 12)})\n`);
        }
        return EXIT_OK;
      }

      case "replace": {
        const filePath = requirePositional(positionals, 1, "path");
        const reason = requireReason(values);
        if ((values.old !== undefined) === (values["old-file"] !== undefined)) {
          throw new CliError(
            "InvalidArgs",
            "Provide exactly one of --old or --old-file.",
            EXIT_ERROR,
          );
        }
        if ((values.new !== undefined) === (values["new-file"] !== undefined)) {
          throw new CliError(
            "InvalidArgs",
            "Provide exactly one of --new or --new-file.",
            EXIT_ERROR,
          );
        }
        const oldStr =
          values.old !== undefined ? values.old : readUtf8File(values["old-file"]!, "--old-file");
        const newStr =
          values.new !== undefined ? values.new : readUtf8File(values["new-file"]!, "--new-file");
        if (oldStr.length === 0) {
          throw new CliError("InvalidArgs", "Replacement target (--old) must be non-empty.", EXIT_ERROR);
        }

        const current = await client.readFile(filePath);
        if (
          values["expected-base-hash"] &&
          current.contentHash !== values["expected-base-hash"]
        ) {
          throw new CliError(
            "StaleBaseHash",
            `File "${current.path}" changed since expected hash ${values["expected-base-hash"]} (current: ${current.contentHash}).`,
            EXIT_CONFLICT,
          );
        }

        const matches = countOccurrences(current.content, oldStr);
        if (matches === 0) {
          throw new CliError(
            "MatchNotFound",
            `Target text was not found in "${current.path}".`,
            EXIT_ERROR,
          );
        }
        if (matches > 1 && !values.all) {
          throw new CliError(
            "AmbiguousMatch",
            `Found ${matches} occurrences in "${current.path}". Provide more surrounding context or pass --all.`,
            EXIT_ERROR,
          );
        }

        const updated = values.all
          ? current.content.split(oldStr).join(newStr)
          : (() => {
              const idx = current.content.indexOf(oldStr);
              return (
                current.content.slice(0, idx) +
                newStr +
                current.content.slice(idx + oldStr.length)
              );
            })();

        const result = await client.editFile({
          path: current.path,
          newContent: updated,
          reason,
          expectedBaseHash: current.contentHash,
        });
        const output = { ...result, replacements: values.all ? matches : 1 };
        if (jsonOutput) {
          writeJson(io, output);
        } else {
          io.writeOut(
            `Replaced ${output.replacements} occurrence${output.replacements === 1 ? "" : "s"} in ${String(result["path"])}\n`,
          );
        }
        return EXIT_OK;
      }

      case "mkdir": {
        const folderPath = requirePositional(positionals, 1, "path");
        const reason = requireReason(values);
        const result = await client.createFolder({ path: folderPath, reason });
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          io.writeOut(`Created folder ${String(result["path"])}\n`);
        }
        return EXIT_OK;
      }

      case "move": {
        const from = requirePositional(positionals, 1, "from");
        const to = requirePositional(positionals, 2, "to");
        const reason = requireReason(values);
        const result = await client.moveEntry({
          from,
          to,
          reason,
          ...(values["expected-base-hash"]
            ? { expectedBaseHash: values["expected-base-hash"] }
            : {}),
        });
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          io.writeOut(`Moved ${String(result["from"])} -> ${String(result["to"])}\n`);
        }
        return EXIT_OK;
      }

      case "delete": {
        const targetPath = requirePositional(positionals, 1, "path");
        const reason = requireReason(values);
        const result = await client.deleteEntry({
          path: targetPath,
          reason,
          ...(values["expected-base-hash"]
            ? { expectedBaseHash: values["expected-base-hash"] }
            : {}),
        });
        if (jsonOutput) {
          writeJson(io, result);
        } else {
          io.writeOut(`Moved ${String(result["path"])} to Trash\n`);
        }
        return EXIT_OK;
      }

      case "board": {
        const sub = positionals[1];
        if (sub === "create") {
          const boardPath = requirePositional(positionals, 2, "path");
          const reason = requireReason(values);
          const body = await buildBoardPayload(values, io, true);
          const result = await client.createBoard({ path: boardPath, reason, ...body });
          if (jsonOutput) {
            writeJson(io, result);
          } else {
            io.writeOut(
              `Created board ${String(result["path"])} (${String(result["elementCount"])} elements)\n`,
            );
          }
          return EXIT_OK;
        }
        if (sub === "update") {
          const boardPath = requirePositional(positionals, 2, "path");
          const reason = requireReason(values);
          if (values.mode !== undefined && values.mode !== "replace" && values.mode !== "append") {
            throw new CliError(
              "InvalidArgs",
              `Invalid --mode "${values.mode}". Expected "replace" or "append".`,
              EXIT_ERROR,
            );
          }
          const body = await buildBoardPayload(values, io, false);
          const result = await client.updateBoard({
            path: boardPath,
            reason,
            ...body,
            ...(values.mode ? { mode: values.mode } : {}),
            ...(values["expected-base-hash"]
              ? { expectedBaseHash: values["expected-base-hash"] }
              : {}),
          });
          if (jsonOutput) {
            writeJson(io, result);
          } else {
            io.writeOut(
              `Updated board ${String(result["path"])} (${String(result["elementCount"])} elements)\n`,
            );
          }
          return EXIT_OK;
        }
        throw new CliError(
          "InvalidArgs",
          `Unknown board subcommand "${sub ?? ""}". Use "board create" or "board update".`,
          EXIT_ERROR,
        );
      }

      default:
        throw new CliError(
          "UnknownCommand",
          `Unknown command "${command}". Run "saphren --help" for usage.`,
          EXIT_ERROR,
        );
    }
  } catch (err) {
    if (err instanceof CliError) {
      if (jsonOutput) {
        io.writeErr(`${JSON.stringify({ error: { code: err.code, message: err.message } })}\n`);
      } else {
        io.writeErr(`Error (${err.code}): ${err.message}\n`);
      }
      return err.exitCode;
    }
    const message = err instanceof Error ? err.message : String(err);
    if (jsonOutput) {
      io.writeErr(`${JSON.stringify({ error: { code: "InternalError", message } })}\n`);
    } else {
      io.writeErr(`Error: ${message}\n`);
    }
    return EXIT_ERROR;
  }
}
