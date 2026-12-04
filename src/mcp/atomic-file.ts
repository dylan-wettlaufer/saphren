import * as fs from "node:fs";
import * as path from "node:path";

const DEFAULT_ATOMIC_FILE_MODE = 0o600;
let atomicTempCounter = 0;

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

/**
 * Atomically writes `content` to `targetFilePath` via a same-directory temp file,
 * enforcing `mode` (default `0600`) on POSIX before renaming into place.
 */
export function writeFileAtomically(
  targetFilePath: string,
  content: string,
  mode: number = DEFAULT_ATOMIC_FILE_MODE,
): void {
  const parent = path.dirname(targetFilePath);
  const baseName = path.basename(targetFilePath);
  fs.mkdirSync(parent, { recursive: true });

  const pid = process.pid;
  let tmpPath: string;
  let fd: number;

  for (;;) {
    const seq = atomicTempCounter;
    atomicTempCounter += 1;
    // Temp file lives in the same directory so rename never crosses filesystems (EXDEV).
    const candidate = path.join(parent, `${baseName}.tmp-${pid}-${seq}`);
    try {
      fd = fs.openSync(candidate, "wx", mode);
      tmpPath = candidate;
      break;
    } catch (err) {
      if (getErrnoCode(err) === "EEXIST") {
        continue;
      }
      throw err;
    }
  }

  try {
    if (process.platform !== "win32") {
      // Enforce explicit permissions regardless of process umask.
      fs.fchmodSync(fd, mode);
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
    throw err;
  }

  fs.closeSync(fd);

  try {
    fs.renameSync(tmpPath, targetFilePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err;
  }
}
