/** Default maximum number of recently opened file paths retained per workspace. */
export const MAX_RECENT_FILES = 50;

/** A workspace file path split into its display filename and parent folder path. */
export interface SplitRelativePath {
  readonly fileName: string;
  readonly parentDir: string;
}

/** A ranked file entry produced by the Quick Switcher matcher. */
export interface QuickSwitcherItem {
  /** Forward-slash path relative to the workspace root. */
  readonly path: string;
  /** Basename of the file (e.g. `"notes.md"`). */
  readonly fileName: string;
  /** Parent folder path relative to the workspace root, or `""` for root-level files. */
  readonly parentDir: string;
  /** Zero-based matched character indices within `fileName`, in ascending order. */
  readonly fileNameMatches: readonly number[];
  /** Zero-based matched character indices within `parentDir`, in ascending order. */
  readonly parentDirMatches: readonly number[];
  /** Whether this file came from the recently opened files list. */
  readonly isRecent: boolean;
  /** Whether this file is currently open in the editor. */
  readonly isActive: boolean;
}

/** Input parameters for `rankQuickSwitcherFiles`. */
export interface RankQuickSwitcherOptions {
  /** All available workspace `.md` file paths (forward-slash relative). */
  readonly files: readonly string[];
  /** Most-recently-opened file paths first. */
  readonly recentFiles: readonly string[];
  /** Currently open file path, or `null` if none is open. */
  readonly activePath: string | null;
  /** Raw search input entered by the user. */
  readonly query: string;
}

interface SubsequenceMatch {
  readonly score: number;
  readonly indices: readonly number[];
}

const FILENAME_MATCH_TIER_BONUS = 10_000;
const EXACT_FILENAME_BONUS = 600;
const EXACT_STEM_BONUS = 500;
const PREFIX_FILENAME_BONUS = 200;

const BASE_MATCH_SCORE = 10;
const CONSECUTIVE_BONUS = 24;
const START_OF_TARGET_BONUS = 24;
const BOUNDARY_BONUS = 16;
const FILENAME_CHAR_BONUS = 6;
const GAP_OPEN_PENALTY = 4;
const GAP_STEP_PENALTY = 1;
const LEADING_OFFSET_PENALTY = 1;
const NEG_INF = -1_000_000_000;

/** Splits a forward-slash relative path into its filename and parent folder path. */
export function splitRelativePath(relPath: string): SplitRelativePath {
  const slashIndex = relPath.lastIndexOf("/");
  if (slashIndex === -1) {
    return { fileName: relPath, parentDir: "" };
  }
  return {
    fileName: relPath.slice(slashIndex + 1),
    parentDir: relPath.slice(0, slashIndex),
  };
}

function isSeparator(ch: string): boolean {
  return ch === "/" || ch === "-" || ch === "_" || ch === "." || ch === " ";
}

function isWordBoundary(target: string, index: number): boolean {
  if (index === 0) {
    return true;
  }
  const prev = target[index - 1]!;
  const curr = target[index]!;
  if (isSeparator(prev)) {
    return true;
  }
  // CamelCase boundary: lowercase followed by uppercase.
  return prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z";
}

/**
 * Finds the highest-scoring case-insensitive subsequence match of `query` within `target`.
 * Uses dynamic programming so contiguous and boundary-aligned matches win over greedy earlier hits.
 */
function matchSubsequence(
  target: string,
  query: string,
  fileNameOffset = 0,
): SubsequenceMatch | null {
  const qLen = query.length;
  const tLen = target.length;
  if (qLen === 0) {
    return { score: 0, indices: [] };
  }
  if (qLen > tLen) {
    return null;
  }

  const lowerTarget = target.toLowerCase();
  const lowerQuery = query.toLowerCase();

  // Fast reject when `query` is not a subsequence of `target`.
  let scan = 0;
  for (let i = 0; i < tLen && scan < qLen; i += 1) {
    if (lowerTarget[i] === lowerQuery[scan]) {
      scan += 1;
    }
  }
  if (scan < qLen) {
    return null;
  }

  // `matchDp[q * tLen + t]` = best score matching query[0..q] ending with query[q] at target[t].
  const matchDp = new Float64Array(qLen * tLen);
  const parentIdx = new Int32Array(qLen * tLen);
  matchDp.fill(NEG_INF);
  parentIdx.fill(-1);

  for (let q = 0; q < qLen; q += 1) {
    const qChar = lowerQuery[q]!;
    const rowOffset = q * tLen;

    if (q === 0) {
      for (let t = 0; t <= tLen - qLen; t += 1) {
        if (lowerTarget[t] !== qChar) {
          continue;
        }
        let score = BASE_MATCH_SCORE - t * LEADING_OFFSET_PENALTY;
        if (t === 0) {
          score += START_OF_TARGET_BONUS;
        } else if (isWordBoundary(target, t)) {
          score += BOUNDARY_BONUS;
        }
        if (fileNameOffset > 0 && t >= fileNameOffset) {
          score += FILENAME_CHAR_BONUS;
        }
        matchDp[rowOffset + t] = score;
      }
      continue;
    }

    const prevRowOffset = (q - 1) * tLen;
    // Track best prior non-consecutive transition (`bestPriorVal` decays by GAP_STEP_PENALTY each step).
    let bestNonConsecScore = NEG_INF;
    let bestNonConsecIdx = -1;

    for (let t = q; t <= tLen - (qLen - q); t += 1) {
      // Advance non-consecutive candidate from `t - 2` (distance >= 2 from `t`).
      if (t >= 2) {
        const candidatePrev = matchDp[prevRowOffset + (t - 2)]!;
        if (candidatePrev > NEG_INF / 2) {
          // Opening a gap of 1 skipped char costs GAP_OPEN_PENALTY + GAP_STEP_PENALTY.
          const openScore = candidatePrev - GAP_OPEN_PENALTY - GAP_STEP_PENALTY;
          if (openScore > bestNonConsecScore - GAP_STEP_PENALTY) {
            bestNonConsecScore = openScore;
            bestNonConsecIdx = t - 2;
          } else if (bestNonConsecIdx !== -1) {
            bestNonConsecScore -= GAP_STEP_PENALTY;
          }
        } else if (bestNonConsecIdx !== -1) {
          bestNonConsecScore -= GAP_STEP_PENALTY;
        }
      }

      if (lowerTarget[t] !== qChar) {
        continue;
      }

      const consecPrev = matchDp[prevRowOffset + (t - 1)]!;
      const consecScore = consecPrev > NEG_INF / 2 ? consecPrev + CONSECUTIVE_BONUS : NEG_INF;

      let bestPrevScore = consecScore;
      let bestPrev = consecPrev > NEG_INF / 2 ? t - 1 : -1;

      if (bestNonConsecIdx !== -1 && bestNonConsecScore > bestPrevScore) {
        bestPrevScore = bestNonConsecScore;
        bestPrev = bestNonConsecIdx;
      }

      if (bestPrev === -1) {
        continue;
      }

      let charScore = BASE_MATCH_SCORE;
      if (bestPrev !== t - 1 && isWordBoundary(target, t)) {
        charScore += BOUNDARY_BONUS;
      }
      if (fileNameOffset > 0 && t >= fileNameOffset) {
        charScore += FILENAME_CHAR_BONUS;
      }

      matchDp[rowOffset + t] = bestPrevScore + charScore;
      parentIdx[rowOffset + t] = bestPrev;
    }
  }

  const lastRowOffset = (qLen - 1) * tLen;
  let bestEndScore = NEG_INF;
  let bestEndIdx = -1;
  for (let t = qLen - 1; t < tLen; t += 1) {
    const score = matchDp[lastRowOffset + t]!;
    if (score > bestEndScore) {
      bestEndScore = score;
      bestEndIdx = t;
    }
  }

  if (bestEndIdx === -1) {
    return null;
  }

  const indices = new Array<number>(qLen);
  let cursor = bestEndIdx;
  for (let q = qLen - 1; q >= 0; q -= 1) {
    indices[q] = cursor;
    cursor = parentIdx[q * tLen + cursor]!;
  }

  // Mildly prefer shorter targets when match quality is otherwise tied.
  const finalScore = bestEndScore - tLen * 0.25;
  return { score: finalScore, indices };
}

function matchWithWhitespaceFallback(
  target: string,
  trimmedQuery: string,
  fileNameOffset = 0,
): SubsequenceMatch | null {
  const direct = matchSubsequence(target, trimmedQuery, fileNameOffset);
  if (direct) {
    return direct;
  }
  const compact = trimmedQuery.replace(/\s+/g, "");
  if (compact.length === 0 || compact.length === trimmedQuery.length) {
    return null;
  }
  return matchSubsequence(target, compact, fileNameOffset);
}

/**
 * Ranks workspace files for the Quick Switcher.
 *
 * - Empty query: returns recently opened files first, followed by remaining workspace files
 *   sorted alphabetically, with the currently active file demoted to the bottom so
 *   `Cmd/Ctrl+P` → `Enter` acts as a fast "toggle to previous note" shortcut.
 * - Non-empty query: fuzzy-matches both filename and full relative path, always ranking
 *   filename matches above folder/full-path matches, with recency and name breaking ties.
 */
export function rankQuickSwitcherFiles({
  files,
  recentFiles,
  activePath,
  query,
}: RankQuickSwitcherOptions): QuickSwitcherItem[] {
  const liveFileSet = new Set(files);
  const recentOrder = new Map<string, number>();
  for (const relPath of recentFiles) {
    if (liveFileSet.has(relPath) && !recentOrder.has(relPath)) {
      recentOrder.set(relPath, recentOrder.size);
    }
  }

  const trimmedQuery = query.trim();

  if (trimmedQuery.length === 0) {
    const liveRecent: string[] = [];
    for (const relPath of recentOrder.keys()) {
      liveRecent.push(relPath);
    }

    const remaining: string[] = [];
    for (const relPath of files) {
      if (!recentOrder.has(relPath)) {
        remaining.push(relPath);
      }
    }
    remaining.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

    const ordered = [...liveRecent, ...remaining];

    // Demote the currently open file to the end so pressing Enter immediately toggles back.
    if (activePath && liveFileSet.has(activePath) && ordered.length > 1) {
      const activeIdx = ordered.indexOf(activePath);
      if (activeIdx !== -1 && activeIdx !== ordered.length - 1) {
        ordered.splice(activeIdx, 1);
        ordered.push(activePath);
      }
    }

    return ordered.map((relPath) => {
      const { fileName, parentDir } = splitRelativePath(relPath);
      return {
        path: relPath,
        fileName,
        parentDir,
        fileNameMatches: [],
        parentDirMatches: [],
        isRecent: recentOrder.has(relPath),
        isActive: relPath === activePath,
      };
    });
  }

  const lowerQuery = trimmedQuery.toLowerCase();
  const scored: Array<{
    readonly item: QuickSwitcherItem;
    readonly score: number;
    readonly recentRank: number;
  }> = [];

  for (const relPath of files) {
    const { fileName, parentDir } = splitRelativePath(relPath);
    const recentRank = recentOrder.get(relPath) ?? Number.POSITIVE_INFINITY;

    const fileNameMatch = matchWithWhitespaceFallback(fileName, trimmedQuery, 0);
    if (fileNameMatch) {
      const lowerName = fileName.toLowerCase();
      const lowerStem = lowerName.endsWith(".md") ? lowerName.slice(0, -3) : lowerName;

      let score = FILENAME_MATCH_TIER_BONUS + fileNameMatch.score;
      if (lowerName === lowerQuery) {
        score += EXACT_FILENAME_BONUS;
      } else if (lowerStem === lowerQuery) {
        score += EXACT_STEM_BONUS;
      } else if (lowerName.startsWith(lowerQuery)) {
        score += PREFIX_FILENAME_BONUS;
      }

      scored.push({
        item: {
          path: relPath,
          fileName,
          parentDir,
          fileNameMatches: fileNameMatch.indices,
          parentDirMatches: [],
          isRecent: recentRank !== Number.POSITIVE_INFINITY,
          isActive: relPath === activePath,
        },
        score,
        recentRank,
      });
      continue;
    }

    if (parentDir.length === 0) {
      continue;
    }

    const fileNameOffset = parentDir.length + 1;
    const fullPathMatch = matchWithWhitespaceFallback(relPath, trimmedQuery, fileNameOffset);
    if (!fullPathMatch) {
      continue;
    }

    const parentDirMatches: number[] = [];
    const fileNameMatches: number[] = [];
    for (const idx of fullPathMatch.indices) {
      if (idx < parentDir.length) {
        parentDirMatches.push(idx);
      } else if (idx >= fileNameOffset) {
        fileNameMatches.push(idx - fileNameOffset);
      }
    }

    scored.push({
      item: {
        path: relPath,
        fileName,
        parentDir,
        fileNameMatches,
        parentDirMatches,
        isRecent: recentRank !== Number.POSITIVE_INFINITY,
        isActive: relPath === activePath,
      },
      score: fullPathMatch.score,
      recentRank,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (a.recentRank !== b.recentRank) {
      return a.recentRank - b.recentRank;
    }
    return a.item.path.localeCompare(b.item.path, undefined, { sensitivity: "base" });
  });

  return scored.map((entry) => entry.item);
}

/** Inserts `relPath` at the front of the recent-files list, deduplicating and capping length. */
export function recordRecentFile(
  recentFiles: readonly string[],
  relPath: string,
  limit = MAX_RECENT_FILES,
): string[] {
  if (!relPath) {
    return [...recentFiles];
  }
  const next = [relPath];
  for (const existing of recentFiles) {
    if (existing !== relPath) {
      next.push(existing);
      if (next.length >= limit) {
        break;
      }
    }
  }
  return next;
}

/** Updates a renamed file's path inside the recent-files list while preserving order. */
export function remapRecentFilesOnFileRename(
  recentFiles: readonly string[],
  oldPath: string,
  newPath: string,
): string[] {
  if (oldPath === newPath || !recentFiles.includes(oldPath)) {
    return [...recentFiles];
  }
  const seen = new Set<string>();
  const next: string[] = [];
  for (const relPath of recentFiles) {
    const mapped = relPath === oldPath ? newPath : relPath;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      next.push(mapped);
    }
  }
  return next;
}

/** Updates all paths under a renamed folder inside the recent-files list while preserving order. */
export function remapRecentFilesOnFolderRename(
  recentFiles: readonly string[],
  oldFolderPath: string,
  newFolderPath: string,
): string[] {
  if (oldFolderPath === newFolderPath) {
    return [...recentFiles];
  }
  const oldPrefix = `${oldFolderPath}/`;
  if (!recentFiles.some((p) => p.startsWith(oldPrefix))) {
    return [...recentFiles];
  }
  const seen = new Set<string>();
  const next: string[] = [];
  for (const relPath of recentFiles) {
    const mapped = relPath.startsWith(oldPrefix)
      ? `${newFolderPath}${relPath.slice(oldFolderPath.length)}`
      : relPath;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      next.push(mapped);
    }
  }
  return next;
}
