import type { BoardConversionErrorCode, BoardConversionInput } from "@shared/workspace-types";

/** Output returned by a `BoardConverter` implementation. */
export interface BoardConversionResult {
  /** Serialized `.excalidraw` v2 JSON document (including trailing newline). */
  readonly content: string;
  /** Count of non-deleted Excalidraw elements in the resulting scene. */
  readonly elementCount: number;
  /** Count of embedded binary files in the resulting scene. */
  readonly fileCount: number;
}

/** Structured error thrown by `BoardConverter` when diagram conversion fails. */
export class BoardConversionError extends Error {
  readonly code: BoardConversionErrorCode;

  constructor(code: BoardConversionErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "BoardConversionError";
    this.code = code;
  }
}

/**
 * Framework-free converter interface transforming Mermaid syntax or Excalidraw
 * element definitions into serialized `.excalidraw` v2 JSON.
 */
export interface BoardConverter {
  convertToBoardJson(input: BoardConversionInput): Promise<BoardConversionResult>;
  dispose?(): void;
}
