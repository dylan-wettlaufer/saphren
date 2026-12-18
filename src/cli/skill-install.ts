import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CliError, EXIT_CONFLICT, EXIT_ERROR } from "./config";

/** Supported install target groups for the portable Saphren agent skill. */
export type SkillInstallTarget = "agents" | "claude" | "all";

/** Outcome for a single skill target path during `saphren skill install`. */
export interface SkillInstallTargetResult {
  readonly target: string;
  readonly path: string;
  readonly mode: "symlink" | "copy";
  readonly action: "installed" | "updated" | "unchanged" | "conflict";
  readonly message?: string;
}

/** Status snapshot for a single skill target path during `saphren skill status`. */
export interface SkillTargetStatus {
  readonly target: string;
  readonly path: string;
  readonly exists: boolean;
  readonly mode: "symlink" | "directory" | "file" | "missing";
  readonly pointsToSource: boolean;
  readonly linkTarget?: string;
}

export interface SkillInstallOptions {
  readonly target?: SkillInstallTarget;
  readonly copy?: boolean;
  readonly force?: boolean;
  readonly dir?: string;
  readonly source?: string;
  readonly homeDir?: string;
}

interface TargetSpec {
  readonly target: string;
  readonly path: string;
}

function resolveTargets(
  target: SkillInstallTarget,
  homeDir: string,
  customDir?: string,
): TargetSpec[] {
  if (customDir && customDir.trim().length > 0) {
    return [{ target: "custom", path: path.resolve(customDir.trim()) }];
  }
  const agents = { target: "agents", path: path.join(homeDir, ".agents", "skills", "saphren") };
  const claude = { target: "claude", path: path.join(homeDir, ".claude", "skills", "saphren") };
  switch (target) {
    case "agents":
      return [agents];
    case "claude":
      return [claude];
    case "all":
      return [agents, claude];
  }
}

/** Locates the bundled `skills/saphren` directory relative to the CLI module or repo root. */
function resolveDefaultSkillSource(moduleUrl: string = import.meta.url): string {
  const startDir = path.dirname(fileURLToPath(moduleUrl));
  let current = startDir;
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(current, "skills", "saphren");
    if (fs.existsSync(path.join(candidate, "SKILL.md"))) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new CliError(
    "SkillSourceNotFound",
    "Could not locate bundled skills/saphren/SKILL.md. Pass --source <dir> explicitly.",
    EXIT_ERROR,
  );
}

function lstatSafe(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

function canonicalSafe(targetPath: string): string | null {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function resolveSymlinkDestination(linkPath: string): string {
  const rawTarget = fs.readlinkSync(linkPath);
  return path.resolve(path.dirname(linkPath), rawTarget);
}

function removeExisting(targetPath: string, stats: fs.Stats): void {
  if (stats.isSymbolicLink() || stats.isFile()) {
    fs.unlinkSync(targetPath);
  } else {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function directoriesEqual(dirA: string, dirB: string): boolean {
  const entriesA = fs.readdirSync(dirA).sort();
  const entriesB = fs.readdirSync(dirB).sort();
  if (entriesA.length !== entriesB.length) {
    return false;
  }
  for (let i = 0; i < entriesA.length; i += 1) {
    if (entriesA[i] !== entriesB[i]) {
      return false;
    }
    const pathA = path.join(dirA, entriesA[i]!);
    const pathB = path.join(dirB, entriesB[i]!);
    const statA = fs.lstatSync(pathA);
    const statB = fs.lstatSync(pathB);
    if (statA.isDirectory() && statB.isDirectory()) {
      if (!directoriesEqual(pathA, pathB)) {
        return false;
      }
    } else if (statA.isFile() && statB.isFile()) {
      if (!fs.readFileSync(pathA).equals(fs.readFileSync(pathB))) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Installs `skills/saphren` into `~/.agents/skills/saphren`, `~/.claude/skills/saphren`,
 * both (default `"all"`), or a custom `--dir` via symlink (default) or recursive copy.
 */
export function installSkill(options: SkillInstallOptions = {}): {
  readonly source: string;
  readonly results: SkillInstallTargetResult[];
  readonly hasConflict: boolean;
} {
  const sourcePath = options.source
    ? path.resolve(options.source)
    : resolveDefaultSkillSource();
  if (!fs.existsSync(path.join(sourcePath, "SKILL.md"))) {
    throw new CliError(
      "SkillSourceNotFound",
      `No SKILL.md found at ${sourcePath}.`,
      EXIT_ERROR,
    );
  }
  const canonicalSource = fs.realpathSync(sourcePath);
  const mode: "symlink" | "copy" = options.copy ? "copy" : "symlink";
  const target = options.target ?? "all";
  const homeDir = options.homeDir ?? os.homedir();
  const specs = resolveTargets(target, homeDir, options.dir);
  const results: SkillInstallTargetResult[] = [];
  let hasConflict = false;

  for (const spec of specs) {
    fs.mkdirSync(path.dirname(spec.path), { recursive: true });
    const existing = lstatSafe(spec.path);

    if (existing !== null) {
      if (mode === "symlink" && existing.isSymbolicLink()) {
        const resolvedDest = canonicalSafe(spec.path);
        if (resolvedDest === canonicalSource) {
          results.push({
            target: spec.target,
            path: spec.path,
            mode,
            action: "unchanged",
          });
          continue;
        }
      }

      if (mode === "copy" && existing.isDirectory() && !existing.isSymbolicLink()) {
        if (directoriesEqual(spec.path, canonicalSource)) {
          results.push({
            target: spec.target,
            path: spec.path,
            mode,
            action: "unchanged",
          });
          continue;
        }
      }

      if (!options.force) {
        hasConflict = true;
        results.push({
          target: spec.target,
          path: spec.path,
          mode,
          action: "conflict",
          message: `Existing entry at ${spec.path} differs. Re-run with --force to replace it.`,
        });
        continue;
      }

      removeExisting(spec.path, existing);
    }

    if (mode === "symlink") {
      const symlinkType = process.platform === "win32" ? "junction" : "dir";
      fs.symlinkSync(canonicalSource, spec.path, symlinkType);
    } else {
      fs.cpSync(canonicalSource, spec.path, { recursive: true, force: true });
    }

    results.push({
      target: spec.target,
      path: spec.path,
      mode,
      action: existing !== null ? "updated" : "installed",
    });
  }

  return { source: canonicalSource, results, hasConflict };
}

/** Reports installation status for each selected skill target path. */
export function getSkillStatus(
  options: Omit<SkillInstallOptions, "copy" | "force"> = {},
): {
  readonly source: string;
  readonly targets: SkillTargetStatus[];
} {
  const sourcePath = options.source
    ? path.resolve(options.source)
    : resolveDefaultSkillSource();
  const canonicalSource = canonicalSafe(sourcePath) ?? sourcePath;
  const target = options.target ?? "all";
  const homeDir = options.homeDir ?? os.homedir();
  const specs = resolveTargets(target, homeDir, options.dir);

  const targets: SkillTargetStatus[] = specs.map((spec) => {
    const existing = lstatSafe(spec.path);
    if (!existing) {
      return {
        target: spec.target,
        path: spec.path,
        exists: false,
        mode: "missing",
        pointsToSource: false,
      };
    }
    if (existing.isSymbolicLink()) {
      const linkTarget = resolveSymlinkDestination(spec.path);
      const resolved = canonicalSafe(spec.path);
      return {
        target: spec.target,
        path: spec.path,
        exists: true,
        mode: "symlink",
        pointsToSource: resolved === canonicalSource,
        linkTarget,
      };
    }
    if (existing.isDirectory()) {
      return {
        target: spec.target,
        path: spec.path,
        exists: true,
        mode: "directory",
        pointsToSource:
          fs.existsSync(path.join(spec.path, "SKILL.md")) &&
          canonicalSafe(sourcePath) !== null &&
          directoriesEqual(spec.path, canonicalSource),
      };
    }
    return {
      target: spec.target,
      path: spec.path,
      exists: true,
      mode: "file",
      pointsToSource: false,
    };
  });

  return { source: canonicalSource, targets };
}

export function throwIfSkillConflict(results: readonly SkillInstallTargetResult[]): void {
  const conflict = results.find((r) => r.action === "conflict");
  if (conflict) {
    throw new CliError(
      "SkillConflict",
      conflict.message ?? `Existing entry at ${conflict.path}. Re-run with --force.`,
      EXIT_CONFLICT,
    );
  }
}
