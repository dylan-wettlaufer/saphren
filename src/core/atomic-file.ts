import * as fs from "node:fs";
import * as path from "node:path";
import { getErrnoCode } from "./errno";

let atomicTempCounter = 0;

interface AtomicWriteOptions {
  /** POSIX file permissions mode to apply (e.g. `0o600`). When omitted, uses the OS default. */
  readonly mode?: number;
  /** Ensure the parent directory exists before writing (defaults to `true`). */
  readonly createParentDir?: boolean;
  /** Optional override for the parent directory where the temp file is created. */
  readonly parentDir?: string;
  /** Prefix for the same-directory temp file name (defaults to `${basename}.tmp`). */
  readonly tempPrefix?: string;
  /** Optional error transformer receiving `(failedPath, cause)` to wrap OS errors. */
  readonly mapError?: (failedPath: string, err: unknown) => Error;
}

/**
 * Atomically writes `content` to `targetFilePath` via a same-directory temp file,
 * fsyncing and optionally enforcing POSIX `mode` before renaming into place.
 */
export function writeFileAtomically(
  targetFilePath: string,
  content: string,
  options: AtomicWriteOptions = {},
): void {
  const parent = options.parentDir ?? path.dirname(targetFilePath);
  const tempPrefix = options.tempPrefix ?? `${path.basename(targetFilePath)}.tmp`;
  const wrap = (failedPath: string, err: unknown): unknown =>
    options.mapError ? options.mapError(failedPath, err) : err;

  if (options.createParentDir !== false) {
    try {
      fs.mkdirSync(parent, { recursive: true });
    } catch (err) {
      throw wrap(parent, err);
    }
  }

  const pid = process.pid;
  let tmpPath: string;
  let fd: number;

  for (;;) {
    const seq = atomicTempCounter;
    atomicTempCounter += 1;
    // Temp file lives in the same directory so rename never crosses filesystems (EXDEV).
    const candidate = path.join(parent, `${tempPrefix}-${pid}-${seq}`);
    try {
      fd =
        options.mode !== undefined
          ? fs.openSync(candidate, "wx", options.mode)
          : fs.openSync(candidate, "wx");
      tmpPath = candidate;
      break;
    } catch (err) {
      if (getErrnoCode(err) === "EEXIST") {
        continue;
      }
      throw wrap(candidate, err);
    }
  }

  try {
    if (options.mode !== undefined && process.platform !== "win32") {
      // Enforce explicit permissions regardless of process umask.
      fs.fchmodSync(fd, options.mode);
    }
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close failure during error cleanup.
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw wrap(tmpPath, err);
  }

  try {
    fs.closeSync(fd);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw wrap(tmpPath, err);
  }

  try {
    fs.renameSync(tmpPath, targetFilePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw wrap(targetFilePath, err);
  }
}
