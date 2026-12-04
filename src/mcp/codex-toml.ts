/**
 * Safe, comment-preserving TOML inspection and section upsert utilities for
 * OpenAI Codex (`~/.codex/config.toml`).
 */

export interface CodexMcpInspection {
  readonly configured: boolean;
  readonly url: string | null;
  readonly authorization: string | null;
  readonly error: string | null;
}

export interface CodexMcpTarget {
  readonly url: string;
  readonly token: string;
}

interface TomlEntry {
  readonly keyPath: readonly string[];
  readonly rawValue: string;
  readonly startLine: number;
  readonly endLine: number;
}

interface TomlSection {
  readonly kind: "root" | "table" | "array";
  readonly path: readonly string[];
  readonly headerLine: number | null;
  readonly startLine: number;
  endLine: number;
  readonly entries: TomlEntry[];
}

interface LineEdit {
  readonly startLine: number;
  readonly endLine: number;
  readonly replacement: string[];
}

const BARE_KEY_CHAR = /^[A-Za-z0-9_-]$/;

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, index) => segment === b[index]);
}

function formatTomlBasicString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "\b":
        out += "\\b";
        break;
      case "\t":
        out += "\\t";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\f":
        out += "\\f";
        break;
      case "\r":
        out += "\\r";
        break;
      default: {
        const code = ch.charCodeAt(0);
        if (code < 0x20 || code === 0x7f) {
          out += `\\u${code.toString(16).padStart(4, "0")}`;
        } else {
          out += ch;
        }
      }
    }
  }
  out += '"';
  return out;
}

function formatTomlKey(key: string): string {
  if (key.length > 0 && /^[A-Za-z0-9_-]+$/.test(key)) {
    return key;
  }
  return formatTomlBasicString(key);
}

function parseBasicQuotedAt(
  source: string,
  startIndex: number,
): { readonly value: string; readonly nextIndex: number } | null {
  if (source[startIndex] !== '"') {
    return null;
  }
  let out = "";
  let i = startIndex + 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '"') {
      return { value: out, nextIndex: i + 1 };
    }
    if (ch === "\\") {
      const esc = source[i + 1];
      if (esc === undefined) {
        return null;
      }
      switch (esc) {
        case "b":
          out += "\b";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case "n":
          out += "\n";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case '"':
          out += '"';
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "u": {
          const hex = source.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return null;
          }
          out += String.fromCodePoint(Number.parseInt(hex, 16));
          i += 6;
          break;
        }
        case "U": {
          const hex = source.slice(i + 2, i + 10);
          if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
            return null;
          }
          out += String.fromCodePoint(Number.parseInt(hex, 16));
          i += 10;
          break;
        }
        default:
          return null;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return null;
}

function parseLiteralQuotedAt(
  source: string,
  startIndex: number,
): { readonly value: string; readonly nextIndex: number } | null {
  if (source[startIndex] !== "'") {
    return null;
  }
  const closeIdx = source.indexOf("'", startIndex + 1);
  if (closeIdx === -1) {
    return null;
  }
  return {
    value: source.slice(startIndex + 1, closeIdx),
    nextIndex: closeIdx + 1,
  };
}

function parseDottedKey(
  source: string,
  startIndex: number,
  stopChars: string,
): { readonly path: string[]; readonly nextIndex: number } | null {
  const path: string[] = [];
  let i = startIndex;

  for (;;) {
    while (i < source.length && isWhitespace(source[i]!)) {
      i += 1;
    }
    if (i >= source.length) {
      return null;
    }

    const ch = source[i]!;
    if (ch === '"') {
      const parsed = parseBasicQuotedAt(source, i);
      if (!parsed) {
        return null;
      }
      path.push(parsed.value);
      i = parsed.nextIndex;
    } else if (ch === "'") {
      const parsed = parseLiteralQuotedAt(source, i);
      if (!parsed) {
        return null;
      }
      path.push(parsed.value);
      i = parsed.nextIndex;
    } else if (BARE_KEY_CHAR.test(ch)) {
      const start = i;
      while (i < source.length && BARE_KEY_CHAR.test(source[i]!)) {
        i += 1;
      }
      path.push(source.slice(start, i));
    } else {
      return null;
    }

    while (i < source.length && isWhitespace(source[i]!)) {
      i += 1;
    }
    if (i < source.length && source[i] === ".") {
      i += 1;
      continue;
    }
    if (i >= source.length || stopChars.includes(source[i]!)) {
      return { path, nextIndex: i };
    }
    return null;
  }
}

function parseTableHeaderLine(
  line: string,
): { readonly kind: "table" | "array"; readonly path: string[] } | null {
  let i = 0;
  while (i < line.length && isWhitespace(line[i]!)) {
    i += 1;
  }
  if (line[i] !== "[") {
    return null;
  }

  const isArray = line[i + 1] === "[";
  const keyStart = i + (isArray ? 2 : 1);
  const parsedKey = parseDottedKey(line, keyStart, "]");
  if (!parsedKey) {
    return null;
  }

  let end = parsedKey.nextIndex;
  if (isArray) {
    if (line.slice(end, end + 2) !== "]]") {
      return null;
    }
    end += 2;
  } else {
    if (line[end] !== "]") {
      return null;
    }
    end += 1;
  }

  while (end < line.length && isWhitespace(line[end]!)) {
    end += 1;
  }
  if (end < line.length && line[end] !== "#") {
    return null;
  }

  return { kind: isArray ? "array" : "table", path: parsedKey.path };
}

function scanTomlValueLine(
  line: string,
  startIndex: number,
  initialState: {
    multilineQuote: '"""' | "'''" | null;
    braceDepth: number;
    bracketDepth: number;
  },
): {
  readonly multilineQuote: '"""' | "'''" | null;
  readonly braceDepth: number;
  readonly bracketDepth: number;
  readonly error?: string;
} {
  let { multilineQuote, braceDepth, bracketDepth } = initialState;
  let i = startIndex;

  while (i < line.length) {
    if (multilineQuote === '"""') {
      if (line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line.startsWith('"""', i)) {
        let count = 3;
        while (line[i + count] === '"' && count < 5) {
          count += 1;
        }
        i += count;
        multilineQuote = null;
        continue;
      }
      i += 1;
      continue;
    }

    if (multilineQuote === "'''") {
      if (line.startsWith("'''", i)) {
        let count = 3;
        while (line[i + count] === "'" && count < 5) {
          count += 1;
        }
        i += count;
        multilineQuote = null;
        continue;
      }
      i += 1;
      continue;
    }

    const ch = line[i]!;
    if (ch === "#") {
      break;
    }
    if (line.startsWith('"""', i)) {
      multilineQuote = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      multilineQuote = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      const parsed = parseBasicQuotedAt(line, i);
      if (!parsed) {
        return { multilineQuote, braceDepth, bracketDepth, error: "Unclosed basic string" };
      }
      i = parsed.nextIndex;
      continue;
    }
    if (ch === "'") {
      const parsed = parseLiteralQuotedAt(line, i);
      if (!parsed) {
        return { multilineQuote, braceDepth, bracketDepth, error: "Unclosed literal string" };
      }
      i = parsed.nextIndex;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    }
    i += 1;
  }

  return { multilineQuote, braceDepth, bracketDepth };
}

function parseTomlDocument(
  raw: string,
): { readonly sections: TomlSection[]; readonly eol: "\n" | "\r\n" } | { readonly error: string } {
  const eol: "\n" | "\r\n" = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);

  const rootSection: TomlSection = {
    kind: "root",
    path: [],
    headerLine: null,
    startLine: 0,
    endLine: -1,
    entries: [],
  };
  const sections: TomlSection[] = [rootSection];
  let currentSection = rootSection;

  let lineIdx = 0;
  while (lineIdx < lines.length) {
    const line = lines[lineIdx]!;
    let cursor = 0;
    while (cursor < line.length && isWhitespace(line[cursor]!)) {
      cursor += 1;
    }

    if (cursor >= line.length || line[cursor] === "#") {
      currentSection.endLine = lineIdx;
      lineIdx += 1;
      continue;
    }

    if (line[cursor] === "[") {
      const header = parseTableHeaderLine(line);
      if (!header) {
        return { error: `Malformed TOML table header on line ${lineIdx + 1}` };
      }
      currentSection = {
        kind: header.kind,
        path: header.path,
        headerLine: lineIdx,
        startLine: lineIdx,
        endLine: lineIdx,
        entries: [],
      };
      sections.push(currentSection);
      lineIdx += 1;
      continue;
    }

    const parsedKey = parseDottedKey(line, cursor, "=");
    if (!parsedKey || line[parsedKey.nextIndex] !== "=") {
      return { error: `Malformed TOML key-value assignment on line ${lineIdx + 1}` };
    }

    const startLine = lineIdx;
    const valueStart = parsedKey.nextIndex + 1;
    const valueLines: string[] = [line.slice(valueStart)];

    let state = scanTomlValueLine(line, valueStart, {
      multilineQuote: null,
      braceDepth: 0,
      bracketDepth: 0,
    });
    if (state.error) {
      return { error: `${state.error} on line ${lineIdx + 1}` };
    }

    while (state.multilineQuote !== null || state.braceDepth > 0 || state.bracketDepth > 0) {
      lineIdx += 1;
      if (lineIdx >= lines.length) {
        return { error: `Unclosed TOML value starting on line ${startLine + 1}` };
      }
      const continuationLine = lines[lineIdx]!;
      valueLines.push(continuationLine);
      state = scanTomlValueLine(continuationLine, 0, state);
      if (state.error) {
        return { error: `${state.error} on line ${lineIdx + 1}` };
      }
    }

    currentSection.entries.push({
      keyPath: parsedKey.path,
      rawValue: valueLines.join("\n"),
      startLine,
      endLine: lineIdx,
    });
    currentSection.endLine = lineIdx;
    lineIdx += 1;
  }

  return { sections, eol };
}

function stripTrailingTomlComment(rawValue: string): string {
  let multilineQuote: '"""' | "'''" | null = null;
  let braceDepth = 0;
  let bracketDepth = 0;
  let i = 0;

  while (i < rawValue.length) {
    if (multilineQuote === '"""') {
      if (rawValue[i] === "\\") {
        i += 2;
        continue;
      }
      if (rawValue.startsWith('"""', i)) {
        let count = 3;
        while (rawValue[i + count] === '"' && count < 5) {
          count += 1;
        }
        i += count;
        multilineQuote = null;
        continue;
      }
      i += 1;
      continue;
    }

    if (multilineQuote === "'''") {
      if (rawValue.startsWith("'''", i)) {
        let count = 3;
        while (rawValue[i + count] === "'" && count < 5) {
          count += 1;
        }
        i += count;
        multilineQuote = null;
        continue;
      }
      i += 1;
      continue;
    }

    const ch = rawValue[i]!;
    if (ch === "#" && braceDepth === 0 && bracketDepth === 0) {
      return rawValue.slice(0, i).trim();
    }
    if (rawValue.startsWith('"""', i)) {
      multilineQuote = '"""';
      i += 3;
      continue;
    }
    if (rawValue.startsWith("'''", i)) {
      multilineQuote = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      const parsed = parseBasicQuotedAt(rawValue, i);
      i = parsed ? parsed.nextIndex : i + 1;
      continue;
    }
    if (ch === "'") {
      const parsed = parseLiteralQuotedAt(rawValue, i);
      i = parsed ? parsed.nextIndex : i + 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    }
    i += 1;
  }

  return rawValue.trim();
}

function unescapeTomlBasicBody(body: string, allowUnescapedQuotes: boolean): string | null {
  let out = "";
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === '"' && !allowUnescapedQuotes) {
      return null;
    }
    if (ch === "\\") {
      const esc = body[i + 1];
      if (esc === undefined) {
        return null;
      }
      switch (esc) {
        case "b":
          out += "\b";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case "n":
          out += "\n";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case '"':
          out += '"';
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "u": {
          const hex = body.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return null;
          }
          out += String.fromCodePoint(Number.parseInt(hex, 16));
          i += 6;
          break;
        }
        case "U": {
          const hex = body.slice(i + 2, i + 10);
          if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
            return null;
          }
          out += String.fromCodePoint(Number.parseInt(hex, 16));
          i += 10;
          break;
        }
        default:
          return null;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function parseTomlStringValue(rawValue: string): string | null {
  const trimmed = stripTrailingTomlComment(rawValue);
  if (trimmed.startsWith('"""') && trimmed.endsWith('"""') && trimmed.length >= 6) {
    let body = trimmed.slice(3, -3);
    if (body.startsWith("\n")) {
      body = body.slice(1);
    }
    return unescapeTomlBasicBody(body, true);
  }
  if (trimmed.startsWith("'''") && trimmed.endsWith("'''") && trimmed.length >= 6) {
    let body = trimmed.slice(3, -3);
    if (body.startsWith("\n")) {
      body = body.slice(1);
    }
    return body;
  }
  if (trimmed.startsWith('"')) {
    const parsed = parseBasicQuotedAt(trimmed, 0);
    return parsed && parsed.nextIndex === trimmed.length ? parsed.value : null;
  }
  if (trimmed.startsWith("'")) {
    const parsed = parseLiteralQuotedAt(trimmed, 0);
    return parsed && parsed.nextIndex === trimmed.length ? parsed.value : null;
  }
  return null;
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let i = 0;

  while (i < body.length) {
    const ch = body[i]!;
    if (ch === '"') {
      const parsed = parseBasicQuotedAt(body, i);
      i = parsed ? parsed.nextIndex : i + 1;
      continue;
    }
    if (ch === "'") {
      const parsed = parseLiteralQuotedAt(body, i);
      i = parsed ? parsed.nextIndex : i + 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === "," && braceDepth === 0 && bracketDepth === 0) {
      const part = body.slice(start, i).trim();
      if (part.length > 0) {
        parts.push(part);
      }
      start = i + 1;
    }
    i += 1;
  }

  const tail = body.slice(start).trim();
  if (tail.length > 0) {
    parts.push(tail);
  }
  return parts;
}

function parseTomlInlineTableEntries(rawValue: string): Map<string, string> | null {
  const trimmed = stripTrailingTomlComment(rawValue);
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }
  const inner = trimmed.slice(1, -1).trim();
  const entries = new Map<string, string>();
  if (inner.length === 0) {
    return entries;
  }

  for (const item of splitTopLevelCommas(inner)) {
    const parsedKey = parseDottedKey(item, 0, "=");
    if (!parsedKey || item[parsedKey.nextIndex] !== "=" || parsedKey.path.length !== 1) {
      return null;
    }
    const key = parsedKey.path[0]!;
    const rawItemVal = item.slice(parsedKey.nextIndex + 1).trim();
    if (rawItemVal.length === 0) {
      return null;
    }
    entries.set(key, rawItemVal);
  }

  return entries;
}

function findEntry(section: TomlSection | undefined, key: string): TomlEntry | undefined {
  if (!section) {
    return undefined;
  }
  for (let i = section.entries.length - 1; i >= 0; i -= 1) {
    const entry = section.entries[i]!;
    if (entry.keyPath.length === 1 && entry.keyPath[0] === key) {
      return entry;
    }
  }
  return undefined;
}

function extractAuthorizationFromInlineTable(
  rawTable: string,
): { readonly authorization: string | null; readonly preservedRawEntries: Map<string, string> } | null {
  const table = parseTomlInlineTableEntries(rawTable);
  if (!table) {
    return null;
  }

  let authorization: string | null = null;
  const preservedRawEntries = new Map<string, string>();
  for (const [key, rawVal] of table.entries()) {
    if (key.toLowerCase() === "authorization") {
      authorization = parseTomlStringValue(rawVal);
    } else {
      preservedRawEntries.set(key, rawVal);
    }
  }
  return { authorization, preservedRawEntries };
}

function formatInlineHeadersLine(
  token: string,
  preservedRawEntries?: Map<string, string>,
): string {
  const pairs: string[] = [];
  if (preservedRawEntries) {
    for (const [key, rawVal] of preservedRawEntries.entries()) {
      pairs.push(`${formatTomlKey(key)} = ${rawVal}`);
    }
  }
  pairs.push(`Authorization = ${formatTomlBasicString(`Bearer ${token}`)}`);
  return `http_headers = { ${pairs.join(", ")} }`;
}

function applyLineEdits(lines: readonly string[], edits: readonly LineEdit[]): string[] {
  const sorted = [...edits].sort((a, b) => b.startLine - a.startLine);
  const next = [...lines];
  for (const edit of sorted) {
    next.splice(edit.startLine, edit.endLine - edit.startLine + 1, ...edit.replacement);
  }
  return next;
}

/**
 * Inspects `~/.codex/config.toml` for `[mcp_servers.saphren]` configuration
 * without mutating the file.
 */
export function inspectCodexMcpConfig(rawToml: string | null): CodexMcpInspection {
  if (rawToml === null || rawToml.trim().length === 0) {
    return { configured: false, url: null, authorization: null, error: null };
  }

  const parsed = parseTomlDocument(rawToml);
  if ("error" in parsed) {
    return { configured: false, url: null, authorization: null, error: parsed.error };
  }

  const saphrenSection = parsed.sections.find(
    (s) => s.kind === "table" && samePath(s.path, ["mcp_servers", "saphren"]),
  );
  const headersSubtable = parsed.sections.find(
    (s) => s.kind === "table" && samePath(s.path, ["mcp_servers", "saphren", "http_headers"]),
  );
  const superTable = parsed.sections.find(
    (s) => s.kind === "table" && samePath(s.path, ["mcp_servers"]),
  );
  const inlineSaphren = findEntry(superTable, "saphren");

  if (!saphrenSection && !headersSubtable && !inlineSaphren) {
    return { configured: false, url: null, authorization: null, error: null };
  }

  let url: string | null = null;
  let authorization: string | null = null;

  if (saphrenSection) {
    const urlEntry = findEntry(saphrenSection, "url");
    if (urlEntry) {
      url = parseTomlStringValue(urlEntry.rawValue);
    }
    const headersEntry = findEntry(saphrenSection, "http_headers");
    if (headersEntry) {
      const parsedHeaders = extractAuthorizationFromInlineTable(headersEntry.rawValue);
      authorization = parsedHeaders?.authorization ?? null;
    }
  }

  if (authorization === null && headersSubtable) {
    for (let i = headersSubtable.entries.length - 1; i >= 0; i -= 1) {
      const entry = headersSubtable.entries[i]!;
      if (entry.keyPath.length === 1 && entry.keyPath[0]!.toLowerCase() === "authorization") {
        authorization = parseTomlStringValue(entry.rawValue);
        break;
      }
    }
  }

  if (!saphrenSection && inlineSaphren) {
    const inlineServer = parseTomlInlineTableEntries(inlineSaphren.rawValue);
    if (inlineServer) {
      const rawUrl = inlineServer.get("url");
      if (rawUrl) {
        url = parseTomlStringValue(rawUrl);
      }
      const rawHeaders = inlineServer.get("http_headers");
      if (rawHeaders) {
        authorization = extractAuthorizationFromInlineTable(rawHeaders)?.authorization ?? null;
      }
    }
  }

  return {
    configured: true,
    url,
    authorization,
    error: null,
  };
}

/**
 * Formats the standalone `[mcp_servers.saphren]` TOML snippet for manual setup.
 */
export function formatCodexMcpSnippet(target: CodexMcpTarget): string {
  return [
    "[mcp_servers.saphren]",
    `url = ${formatTomlBasicString(target.url)}`,
    formatInlineHeadersLine(target.token),
  ].join("\n");
}

/**
 * Safely inserts or updates `[mcp_servers.saphren]` inside Codex `config.toml`
 * while preserving existing comments, formatting, and sibling sections.
 *
 * Throws if `rawToml` has invalid TOML syntax so corrupt files are never clobbered.
 */
export function upsertCodexMcpConfig(rawToml: string | null, target: CodexMcpTarget): string {
  if (rawToml === null || rawToml.trim().length === 0) {
    return `${formatCodexMcpSnippet(target)}\n`;
  }

  const parsed = parseTomlDocument(rawToml);
  if ("error" in parsed) {
    throw new Error(`Invalid Codex TOML configuration: ${parsed.error}`);
  }

  const { sections, eol } = parsed;
  const lines = rawToml.split(/\r?\n/);
  // Trim a single trailing empty element produced by a trailing newline before editing.
  const hasTrailingEmpty = lines.length > 0 && lines[lines.length - 1] === "";
  const bodyLines = hasTrailingEmpty ? lines.slice(0, -1) : lines;

  const saphrenSection = sections.find(
    (s) => s.kind === "table" && samePath(s.path, ["mcp_servers", "saphren"]),
  );
  const headersSubtable = sections.find(
    (s) => s.kind === "table" && samePath(s.path, ["mcp_servers", "saphren", "http_headers"]),
  );
  const superTable = sections.find(
    (s) => s.kind === "table" && samePath(s.path, ["mcp_servers"]),
  );
  const inlineSaphren = findEntry(superTable, "saphren");

  const edits: LineEdit[] = [];
  const urlLine = `url = ${formatTomlBasicString(target.url)}`;
  const authLine = `Authorization = ${formatTomlBasicString(`Bearer ${target.token}`)}`;

  if (inlineSaphren && !saphrenSection) {
    edits.push({
      startLine: inlineSaphren.startLine,
      endLine: inlineSaphren.endLine,
      replacement: [],
    });
  }

  if (saphrenSection && saphrenSection.headerLine !== null) {
    const urlEntry = findEntry(saphrenSection, "url");
    const headersEntry = findEntry(saphrenSection, "http_headers");
    const useSubtableForHeaders = !headersEntry && Boolean(headersSubtable);

    if (urlEntry) {
      edits.push({
        startLine: urlEntry.startLine,
        endLine: urlEntry.endLine,
        replacement: [urlLine],
      });
    } else {
      edits.push({
        startLine: saphrenSection.headerLine,
        endLine: saphrenSection.headerLine,
        replacement: [bodyLines[saphrenSection.headerLine]!, urlLine],
      });
    }

    if (useSubtableForHeaders && headersSubtable && headersSubtable.headerLine !== null) {
      const authEntry = headersSubtable.entries.find(
        (entry) => entry.keyPath.length === 1 && entry.keyPath[0]!.toLowerCase() === "authorization",
      );
      if (authEntry) {
        edits.push({
          startLine: authEntry.startLine,
          endLine: authEntry.endLine,
          replacement: [authLine],
        });
      } else {
        edits.push({
          startLine: headersSubtable.headerLine,
          endLine: headersSubtable.headerLine,
          replacement: [bodyLines[headersSubtable.headerLine]!, authLine],
        });
      }
    } else {
      const preservedHeaders = headersEntry
        ? extractAuthorizationFromInlineTable(headersEntry.rawValue)?.preservedRawEntries
        : undefined;
      const inlineHeadersLine = formatInlineHeadersLine(target.token, preservedHeaders);
      if (headersEntry) {
        edits.push({
          startLine: headersEntry.startLine,
          endLine: headersEntry.endLine,
          replacement: [inlineHeadersLine],
        });
      } else {
        const insertAfterLine = urlEntry ? urlEntry.endLine : saphrenSection.headerLine;
        const existingReplace = edits.find((e) => e.startLine === insertAfterLine);
        if (existingReplace) {
          existingReplace.replacement.push(inlineHeadersLine);
        } else {
          edits.push({
            startLine: insertAfterLine,
            endLine: insertAfterLine,
            replacement: [bodyLines[insertAfterLine]!, inlineHeadersLine],
          });
        }
      }
    }

    const updatedLines = applyLineEdits(bodyLines, edits);
    return `${updatedLines.join(eol)}${eol}`;
  }

  if (headersSubtable && headersSubtable.headerLine !== null) {
    const authEntry = headersSubtable.entries.find(
      (entry) => entry.keyPath.length === 1 && entry.keyPath[0]!.toLowerCase() === "authorization",
    );
    if (authEntry) {
      edits.push({
        startLine: authEntry.startLine,
        endLine: authEntry.endLine,
        replacement: [authLine],
      });
    } else {
      edits.push({
        startLine: headersSubtable.headerLine,
        endLine: headersSubtable.headerLine,
        replacement: [bodyLines[headersSubtable.headerLine]!, authLine],
      });
    }

    edits.push({
      startLine: headersSubtable.headerLine,
      endLine: headersSubtable.headerLine,
      replacement: [
        "[mcp_servers.saphren]",
        urlLine,
        "",
        bodyLines[headersSubtable.headerLine]!,
      ],
    });

    // Combine edits targeting the same headerLine cleanly when inserting both header & auth.
    const mergedEdits: LineEdit[] = [];
    for (const edit of edits) {
      const prev = mergedEdits.find(
        (m) => m.startLine === edit.startLine && m.endLine === edit.endLine,
      );
      if (prev) {
        // Prepend [mcp_servers.saphren] block before header, keep authEntry after if same line.
        mergedEdits.splice(mergedEdits.indexOf(prev), 1, {
          startLine: prev.startLine,
          endLine: prev.endLine,
          replacement: [
            "[mcp_servers.saphren]",
            urlLine,
            "",
            bodyLines[headersSubtable.headerLine]!,
            authLine,
          ],
        });
      } else {
        mergedEdits.push(edit);
      }
    }

    const updatedLines = applyLineEdits(bodyLines, mergedEdits);
    return `${updatedLines.join(eol)}${eol}`;
  }

  const updatedBody = edits.length > 0 ? applyLineEdits(bodyLines, edits) : [...bodyLines];
  while (updatedBody.length > 0 && updatedBody[updatedBody.length - 1]!.trim() === "") {
    updatedBody.pop();
  }
  if (updatedBody.length > 0) {
    updatedBody.push("");
  }
  updatedBody.push(
    "[mcp_servers.saphren]",
    urlLine,
    formatInlineHeadersLine(target.token),
  );
  return `${updatedBody.join(eol)}${eol}`;
}
