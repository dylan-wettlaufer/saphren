import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashContent } from "./hash";
import {
  DEFAULT_MAX_HISTORY_ENTRIES,
  PROPOSAL_HISTORY_SCHEMA_VERSION,
  ProposalHistoryStore,
  workspaceHistoryKey,
  type ProposalHistoryRecord,
} from "./proposal-history-store";

function makeRecord(overrides: Partial<ProposalHistoryRecord> = {}): ProposalHistoryRecord {
  const beforeContent = overrides.beforeContent !== undefined ? overrides.beforeContent : "old line\n";
  const afterContent = overrides.afterContent !== undefined ? overrides.afterContent : "new line\n";
  return {
    id: overrides.id ?? "hist-1",
    proposalId: overrides.proposalId ?? "prop-1",
    kind: overrides.kind ?? "edit",
    path: overrides.path ?? "notes.md",
    ...(overrides.entryKind !== undefined ? { entryKind: overrides.entryKind } : {}),
    ...(overrides.previousPath !== undefined ? { previousPath: overrides.previousPath } : {}),
    source: overrides.source ?? "mcp",
    actor: overrides.actor ?? { name: "claude-code", version: "1.0.0" },
    reason: overrides.reason ?? "Update notes",
    proposedAt: overrides.proposedAt ?? "2026-12-08T10:00:00.000Z",
    acceptedAt: overrides.acceptedAt ?? "2026-12-08T10:01:00.000Z",
    ...(overrides.revertedAt !== undefined ? { revertedAt: overrides.revertedAt } : {}),
    forceOverwritten: overrides.forceOverwritten ?? false,
    ...(overrides.batchId !== undefined ? { batchId: overrides.batchId } : {}),
    baseHash:
      overrides.baseHash !== undefined
        ? overrides.baseHash
        : beforeContent !== null
          ? hashContent(beforeContent)
          : null,
    resultHash:
      overrides.resultHash !== undefined
        ? overrides.resultHash
        : afterContent !== null
          ? hashContent(afterContent)
          : null,
    addedLines: overrides.addedLines ?? 1,
    removedLines: overrides.removedLines ?? 1,
    beforeContent,
    afterContent,
  };
}

describe("ProposalHistoryStore", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix = "saphren-history-test-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it("derives stable workspace history keys across trailing slashes, symlinks, and platform case rules", () => {
    const root = makeTempDir();
    const realWorkspace = path.join(root, "Vault");
    const symlinkWorkspace = path.join(root, "VaultLink");
    fs.mkdirSync(realWorkspace);
    fs.symlinkSync(realWorkspace, symlinkWorkspace);

    const keyA = workspaceHistoryKey(realWorkspace, "darwin");
    const keyB = workspaceHistoryKey(`${realWorkspace}${path.sep}`, "darwin");
    const keyLink = workspaceHistoryKey(symlinkWorkspace, "darwin");

    expect(keyA).toMatch(/^[a-f0-9]{32}$/);
    expect(keyB).toBe(keyA);
    expect(keyLink).toBe(keyA);

    const darwinLower = workspaceHistoryKey("/tmp/Saphren-Case-Test/Vault", "darwin");
    const darwinUpper = workspaceHistoryKey("/tmp/saphren-case-test/vault", "darwin");
    expect(darwinLower).toBe(darwinUpper);

    const linuxLower = workspaceHistoryKey("/tmp/Saphren-Case-Test/Vault", "linux");
    const linuxUpper = workspaceHistoryKey("/tmp/saphren-case-test/vault", "linux");
    expect(linuxLower).not.toBe(linuxUpper);
  });

  it("persists schemaVersion 1 atomically, returns lightweight summaries, and computes diffLines on get()", () => {
    const historyDir = makeTempDir("saphren-history-dir-");
    const workspaceRoot = makeTempDir("saphren-ws-");
    const store = new ProposalHistoryStore({ historyDir });

    const editRecord = makeRecord({
      id: "h-edit",
      proposalId: "p-edit",
      path: "notes.md",
      beforeContent: "line 1\nline 2\n",
      afterContent: "line 1\nline 2 updated\nline 3\n",
      addedLines: 2,
      removedLines: 1,
    });
    const folderRecord = makeRecord({
      id: "h-folder",
      proposalId: "p-folder",
      kind: "create_folder",
      path: "docs/specs",
      beforeContent: null,
      afterContent: null,
      baseHash: null,
      resultHash: null,
      addedLines: 0,
      removedLines: 0,
      reason: "Create specs directory",
    });

    const afterFirst = store.append(workspaceRoot, [editRecord]);
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]).not.toHaveProperty("beforeContent");
    expect(afterFirst[0]).not.toHaveProperty("afterContent");
    expect(afterFirst[0]).not.toHaveProperty("diffLines");

    store.append(workspaceRoot, [folderRecord]);

    // Verify raw JSON envelope on disk has schemaVersion: 1 and does not store diffLines.
    const rawFile = JSON.parse(fs.readFileSync(store.getHistoryFilePath(workspaceRoot), "utf8"));
    expect(rawFile.schemaVersion).toBe(PROPOSAL_HISTORY_SCHEMA_VERSION);
    expect(rawFile.entries).toHaveLength(2);
    expect(rawFile.entries[0]).not.toHaveProperty("diffLines");

    // Reload from a fresh store instance.
    const reloadedStore = new ProposalHistoryStore({ historyDir });
    const allSummaries = reloadedStore.list(workspaceRoot);
    expect(allSummaries.map((entry) => entry.id)).toEqual(["h-folder", "h-edit"]);

    const filteredSummaries = reloadedStore.list(workspaceRoot, { path: "notes.md" });
    expect(filteredSummaries.map((entry) => entry.id)).toEqual(["h-edit"]);

    const fullEdit = reloadedStore.get(workspaceRoot, "h-edit");
    expect(fullEdit).not.toBeNull();
    expect(fullEdit?.beforeContent).toBe("line 1\nline 2\n");
    expect(fullEdit?.afterContent).toBe("line 1\nline 2 updated\nline 3\n");
    expect(fullEdit?.diffLines).toEqual([
      { type: "context", value: "line 1" },
      { type: "removed", value: "line 2" },
      { type: "added", value: "line 2 updated" },
      { type: "added", value: "line 3" },
    ]);

    const fullFolder = reloadedStore.get(workspaceRoot, "h-folder");
    expect(fullFolder?.diffLines).toEqual([]);
    expect(fullFolder?.beforeContent).toBeNull();
    expect(fullFolder?.afterContent).toBeNull();
    expect(reloadedStore.get(workspaceRoot, "missing-id")).toBeNull();
  });

  it("caps retained entries at maxEntries (default 200) and evicts oldest entries", () => {
    const historyDir = makeTempDir();
    const workspaceRoot = makeTempDir();
    expect(DEFAULT_MAX_HISTORY_ENTRIES).toBe(200);

    const store = new ProposalHistoryStore({ historyDir, maxEntries: 3 });
    store.append(workspaceRoot, [makeRecord({ id: "h-1" })]);
    store.append(workspaceRoot, [makeRecord({ id: "h-2" })]);
    store.append(workspaceRoot, [makeRecord({ id: "h-3" }), makeRecord({ id: "h-4" })]);

    const summaries = store.list(workspaceRoot);
    expect(summaries.map((e) => e.id)).toEqual(["h-3", "h-4", "h-2"]);
    expect(store.get(workspaceRoot, "h-1")).toBeNull();
  });

  it("round-trips future move/delete kinds, previousPath, acp source, and batchId", () => {
    const historyDir = makeTempDir();
    const workspaceRoot = makeTempDir();
    const store = new ProposalHistoryStore({ historyDir });

    store.append(workspaceRoot, [
      makeRecord({
        id: "h-move",
        kind: "move",
        path: "archive/notes.md",
        previousPath: "notes.md",
        source: "acp",
        actor: { name: "saphren-chat" },
        batchId: "batch-123",
      }),
      makeRecord({
        id: "h-del",
        kind: "delete",
        path: "obsolete.md",
        source: "cli",
        actor: { name: "saphren-cli" },
        beforeContent: "gone\n",
        afterContent: null,
        resultHash: null,
        addedLines: 0,
        removedLines: 1,
        batchId: "batch-123",
      }),
    ]);

    const moved = store.get(workspaceRoot, "h-move");
    expect(moved?.kind).toBe("move");
    expect(moved?.previousPath).toBe("notes.md");
    expect(moved?.source).toBe("acp");
    expect(moved?.batchId).toBe("batch-123");

    const deleted = store.get(workspaceRoot, "h-del");
    expect(deleted?.kind).toBe("delete");
    expect(deleted?.source).toBe("cli");
    expect(deleted?.actor).toEqual({ name: "saphren-cli" });
    expect(deleted?.afterContent).toBeNull();
    expect(deleted?.diffLines).toEqual([{ type: "removed", value: "gone" }]);
  });

  it("recovers safely from corrupt JSON, wrong schemaVersion, and malformed entries", () => {
    const historyDir = makeTempDir();
    const workspaceRoot = makeTempDir();
    const store = new ProposalHistoryStore({ historyDir });
    const filePath = store.getHistoryFilePath(workspaceRoot);

    fs.writeFileSync(filePath, "{not valid json", "utf8");
    expect(store.list(workspaceRoot)).toEqual([]);

    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 99, entries: [makeRecord()] }), "utf8");
    expect(store.list(workspaceRoot)).toEqual([]);

    fs.writeFileSync(
      filePath,
      JSON.stringify({
        schemaVersion: 1,
        entries: [{ broken: true }, makeRecord({ id: "valid-entry" })],
      }),
      "utf8",
    );
    expect(store.list(workspaceRoot).map((e) => e.id)).toEqual(["valid-entry"]);
  });

  it("isolates workspaces and deletes history files cleanly on clear and deleteForWorkspace", () => {
    const historyDir = makeTempDir();
    const wsA = makeTempDir("saphren-ws-a-");
    const wsB = makeTempDir("saphren-ws-b-");
    const store = new ProposalHistoryStore({ historyDir });

    store.append(wsA, [makeRecord({ id: "a-1", path: "a.md" })]);
    store.append(wsB, [makeRecord({ id: "b-1", path: "b.md" })]);

    expect(store.list(wsA).map((e) => e.id)).toEqual(["a-1"]);
    expect(store.list(wsB).map((e) => e.id)).toEqual(["b-1"]);

    store.clear(wsA);
    expect(store.list(wsA)).toEqual([]);
    expect(fs.existsSync(store.getHistoryFilePath(wsA))).toBe(false);
    // Idempotent when already missing.
    expect(() => store.clear(wsA)).not.toThrow();

    store.deleteForWorkspace(wsB);
    expect(store.list(wsB)).toEqual([]);
    expect(fs.existsSync(store.getHistoryFilePath(wsB))).toBe(false);
  });

  it("derives canRevert across kinds, persists entryKind/revertedAt, and updates via getRecord/markReverted", () => {
    const historyDir = makeTempDir();
    const workspaceRoot = makeTempDir();
    const store = new ProposalHistoryStore({ historyDir });

    store.append(workspaceRoot, [
      makeRecord({ id: "r-edit", kind: "edit" }),
      makeRecord({
        id: "r-create-file",
        kind: "create_file",
        path: "new.md",
        beforeContent: null,
        baseHash: null,
      }),
      makeRecord({
        id: "r-create-folder",
        kind: "create_folder",
        path: "docs",
        beforeContent: null,
        afterContent: null,
        baseHash: null,
        resultHash: null,
      }),
      makeRecord({
        id: "r-move-ok",
        kind: "move",
        path: "dest.md",
        previousPath: "src.md",
        entryKind: "file",
        beforeContent: null,
        afterContent: null,
        baseHash: null,
        resultHash: null,
      }),
      makeRecord({
        id: "r-move-missing-prev",
        kind: "move",
        path: "dest2.md",
        beforeContent: null,
        afterContent: null,
        baseHash: null,
        resultHash: null,
      }),
      makeRecord({
        id: "r-del-file",
        kind: "delete",
        path: "trash.md",
        entryKind: "file",
        beforeContent: "saved\n",
        afterContent: null,
        resultHash: null,
      }),
      makeRecord({
        id: "r-del-folder",
        kind: "delete",
        path: "old-dir",
        entryKind: "folder",
        beforeContent: null,
        afterContent: null,
        baseHash: null,
        resultHash: null,
      }),
    ]);

    const summaries = new Map(store.list(workspaceRoot).map((s) => [s.id, s]));
    expect(summaries.get("r-edit")?.canRevert).toBe(true);
    expect(summaries.get("r-create-file")?.canRevert).toBe(true);
    expect(summaries.get("r-create-folder")?.canRevert).toBe(true);
    expect(summaries.get("r-move-ok")?.canRevert).toBe(true);
    expect(summaries.get("r-move-ok")?.entryKind).toBe("file");
    expect(summaries.get("r-move-missing-prev")?.canRevert).toBe(false);
    expect(summaries.get("r-del-file")?.canRevert).toBe(true);
    expect(summaries.get("r-del-folder")?.canRevert).toBe(false);

    expect(store.getRecord(workspaceRoot, "")).toBeNull();
    expect(store.getRecord(workspaceRoot, "missing")).toBeNull();
    expect(store.getRecord(workspaceRoot, "r-del-file")).toMatchObject({
      id: "r-del-file",
      entryKind: "file",
      beforeContent: "saved\n",
    });

    expect(store.markReverted(workspaceRoot, "missing")).toBeNull();
    const revertedAt = "2026-12-10T22:00:00.000Z";
    const afterMark = store.markReverted(workspaceRoot, "r-edit", revertedAt);
    expect(afterMark).not.toBeNull();
    const editedSummary = afterMark!.find((s) => s.id === "r-edit");
    expect(editedSummary?.revertedAt).toBe(revertedAt);
    expect(editedSummary?.canRevert).toBe(false);

    // Reload from a fresh store instance to confirm persistence on disk.
    const reloaded = new ProposalHistoryStore({ historyDir });
    const persistedRecord = reloaded.getRecord(workspaceRoot, "r-edit");
    expect(persistedRecord?.revertedAt).toBe(revertedAt);
    expect(persistedRecord).not.toHaveProperty("canRevert");
    expect(reloaded.get(workspaceRoot, "r-edit")?.canRevert).toBe(false);
  });
});
