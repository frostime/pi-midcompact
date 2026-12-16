import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";

const ROOT = new URL("../.test-dist/src/", import.meta.url);
const atomsMod = await import(new URL("atoms.js", ROOT));
const planMod = await import(new URL("plan.js", ROOT));
const projectionMod = await import(new URL("projection.js", ROOT));
const stateMod = await import(new URL("state.js", ROOT));
const telemetryMod = await import(new URL("telemetry.js", ROOT));
const contentMetricsMod = await import(new URL("content-metrics.js", ROOT));
const inventoryMod = await import(new URL("inventory.js", ROOT));
const selectionMod = await import(new URL("selection.js", ROOT));
const reviewMod = await import(new URL("review-ui.js", ROOT));
const reviewWebMod = await import(new URL("review-webui.js", ROOT));
const previewFixturesMod = await import(new URL("../dev/review-webui-fixtures.js", ROOT));
const planningLockMod = await import(new URL("planning-lock.js", ROOT));
const settingsMod = await import(new URL("settings.js", ROOT));
const piVersionMod = await import(new URL("pi-version.js", ROOT));

const { buildAtoms, locateAtoms, locateAtomMatches, formatLocatedAtom, MAX_LOCATE_MATCHES } = atomsMod;
const { addDraftRange, addPendingRanges, emptyDraft, formatDraft, isReviewReady, replaceDraftRanges } = planMod;
const { projectMessages } = projectionMod;
const { restoreCompressionState, STATE_ENTRY, coerceDraftRange, defaultStartMode } = stateMod;
const { draftTelemetry } = telemetryMod;
const { measureMessage, measureContentParts, codePointCount, readImageDimensions, aggregateMetrics, charClassCounts, estimateTokens, TOKEN_ESTIMATE } = contentMetricsMod;
const {
  buildInventory,
  formatInventory,
  formatSpanInspection,
  encodeCursor,
  decodeCursor,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  SPAN_INSPECTION_OUTPUT_LIMIT,
} = inventoryMod;
const { expandSelection, SelectionError } = selectionMod;
const { buildReviewText } = reviewMod;
const { serializeReviewState, showReviewWebUi, startReviewWebUiServer } = reviewWebMod;
const { PREVIEW_FIXTURE_NAMES, createReviewWebUiFixture } = previewFixturesMod;
const messagesMod = await import(new URL("messages.js", ROOT));
const { renderMessage } = messagesMod;
const { emptyPlanningLock, agentCanMutate, tryAcquireUi, acquireAgent, releaseAgent, releaseUi } = planningLockMod;
const { readMidcompactSettings, MIDCOMPACT_SETTINGS_KEY } = settingsMod;
const { isVersionBelow, MINIMUM_PI_VERSION } = piVersionMod;

function entry(id, message, parentId = null) {
  return { type: "message", id, parentId, message };
}

const user = (text, timestamp) => ({ role: "user", content: text, timestamp });
const assistant = (content, timestamp) => ({ role: "assistant", content, timestamp });
const result = (id, toolName, text, timestamp) => ({ role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], timestamp });

// Tiny 1x1 PNG (base64) for image fixtures: deterministic, decodes to 1x1 pixels.
const PNG_1x1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const GIF_1x1_BASE64 =
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

test("atomizer keeps a multi-tool exchange compressible when one result is an error", () => {
  const messages = [
    user("start", 1),
    assistant([
      { type: "text", text: "checking" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "a" } },
      { type: "toolCall", id: "t2", name: "bash", arguments: { command: "test" } },
    ], 2),
    result("t1", "read", "A", 3),
    { ...result("t2", "bash", "command failed", 4), isError: true },
    assistant([{ type: "text", text: "done" }], 5),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  assert.equal(atoms.length, 3);
  assert.equal(atoms[1].kind, "tool_exchange");
  assert.equal(atoms[1].messages.length, 3);
  assert.equal(atoms[1].protocolClosed, true);
  assert.equal(atoms[1].toolProtocol, "closed");
  assert.equal(atoms[1].compressible, true);
  assert.deepEqual(atoms[1].toolNames.sort(), ["bash", "read"]);
});

test("tool call with no result anywhere is a compressible abandoned exchange", () => {
  const messages = [
    assistant([{ type: "toolCall", id: "t1", name: "edit", arguments: { path: "a" } }], 1),
    assistant([{ type: "text", text: "continued after interruption" }], 2),
  ];
  const branch = messages.map((message, index) => entry(`e${index + 1}`, message));
  const atoms = buildAtoms(messages, branch);

  assert.equal(atoms[0].kind, "tool_exchange");
  assert.equal(atoms[0].protocolClosed, false);
  assert.equal(atoms[0].toolProtocol, "abandoned");
  assert.equal(atoms[0].compressible, true);
  assert.doesNotThrow(() => addDraftRange(emptyDraft("tx-abandoned"), atoms, {
    start: "a0001",
    end: "a0001",
    summary: "The edit attempt was interrupted before producing a result.",
  }));
});

test("nonlocal matching result keeps the tool exchange protected", () => {
  const messages = [
    assistant([{ type: "toolCall", id: "t1", name: "edit", arguments: { path: "a" } }], 1),
    user("intervening message", 2),
    result("t1", "edit", "late result", 3),
  ];
  const branch = messages.map((message, index) => entry(`e${index + 1}`, message));
  const atoms = buildAtoms(messages, branch);

  assert.equal(atoms[0].toolProtocol, "ambiguous");
  assert.equal(atoms[0].compressible, false);
  assert.throws(
    () => addDraftRange(emptyDraft("tx-ambiguous"), atoms, { start: "a0001", end: "a0001", summary: "unsafe" }),
    /protected atom a0001/,
  );
});

test("orphan tool result is protected", () => {
  const messages = [result("missing", "read", "x", 1)];
  const atoms = buildAtoms(messages, [entry("e1", messages[0])]);
  assert.equal(atoms[0].kind, "orphan_tool_result");
  assert.equal(atoms[0].compressible, false);
});

test("locator returns semantic matches without permanent message ids", () => {
  const messages = [user("do auth", 1), assistant([{ type: "text", text: "Redis is not allowed" }], 2)];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  const matches = locateAtoms(atoms, { pattern: "Redis", source: "assistant" });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].ref, "a0002");
});

test("locator bounds ambiguous searches and renders useful landmarks", () => {
  const messages = Array.from({ length: 5 }, (_, index) => assistant([
    { type: "text", text: `start ${index} ${"x".repeat(800)} distinctive needle ${"y".repeat(800)} end ${index}` },
  ], index + 1));
  const atoms = buildAtoms(messages, messages.map((message, index) => entry(`e${index + 1}`, message)));
  const located = locateAtomMatches(atoms, { pattern: "distinctive needle", limit: 20 });
  assert.equal(located.atoms.length, MAX_LOCATE_MATCHES);
  assert.equal(located.totalMatches, 5);

  const searchPreview = formatLocatedAtom(located.atoms[0], "brief", "distinctive needle");
  assert.match(searchPreview, /distinctive needle/);
  const directPreview = formatLocatedAtom(located.atoms[0], "brief");
  assert.match(directPreview, /start 0/);
  assert.match(directPreview, /end 0/);
  assert.match(directPreview, /chars omitted/);
});

test("draft range can compress multiple atoms and rejects overlap", () => {
  const messages = [user("one", 1), assistant([{ type: "text", text: "two" }], 2), user("three", 3)];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  let draft = emptyDraft("tx1");
  draft = addDraftRange(draft, atoms, { start: "a0001", end: "a0002", summary: "one-two" });
  assert.equal(draft.ranges.length, 1);
  assert.throws(() => addDraftRange(draft, atoms, { start: "a0002", end: "a0003", summary: "overlap" }), /overlaps/);
});

test("plan show exposes bounded landmarks and stored summaries", () => {
  const messages = [user(`start ${"x".repeat(300)} user constraint`, 1), assistant([{ type: "text", text: `result ${"y".repeat(300)} final conclusion` }], 2)];
  const atoms = buildAtoms(messages, messages.map((message, index) => entry(`e${index + 1}`, message)));
  const longSummary = `summary start ${"z".repeat(50_000)} summary end`;
  const draft = addDraftRange(emptyDraft("tx"), atoms, { start: "a0001", end: "a0002", summary: longSummary, topic: "phase" });

  const brief = formatDraft(draft);
  assert.match(brief, /from: User: start/);
  assert.match(brief, /user constraint/);
  assert.match(brief, /to: Assistant: result/);
  assert.match(brief, /final conclusion/);
  assert.match(brief, /summary: summary start/);
  assert.match(brief, /summary end/);

  const full = formatDraft(draft, undefined, { detail: "full", draftId: "d1" });
  assert.ok(full.length <= 40_000);
  assert.match(full, /chars omitted/);
  assert.throws(() => formatDraft(draft, undefined, { detail: "full" }), /requires a known range id/);

  const legacy = {
    ...draft,
    ranges: draft.ranges.map(range => ({ ...range, startPreview: "legacy prefix only", endPreview: "legacy prefix only" })),
  };
  const refreshed = formatDraft(legacy, undefined, { atoms });
  assert.match(refreshed, /user constraint/);
  assert.match(refreshed, /final conclusion/);
});

test("projection replaces only exact persisted message sequence", () => {
  const messages = [user("keep", 1), user("compress me", 2), assistant([{ type: "text", text: "old work" }], 3), user("recent", 4)];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  const draft = addDraftRange(emptyDraft("tx"), atoms, { start: "a0002", end: "a0003", summary: "old work summarized" });
  const range = draft.ranges[0];
  const state = {
    version: 1,
    createdAt: new Date().toISOString(),
    blocks: [{
      id: "c0001",
      summary: range.summary,
      entryIds: range.entryIds,
      messageKeys: range.messageKeys,
      createdAt: new Date().toISOString(),
      originalContentChars: range.originalContentChars,
      originalImageCount: range.originalImageCount,
      originalImagePayloadBytes: range.originalImagePayloadBytes,
      replacementContentChars: range.replacementContentChars,
      originalApproxTokens: range.originalApproxTokens,
      compressedApproxTokens: range.compressedApproxTokens,
    }],
  };
  const projected = projectMessages(messages, state);
  assert.equal(projected.length, 3);
  assert.equal(projected[0].content, "keep");
  assert.equal(projected[1].customType, "midcompact-summary");
  assert.match(projected[1].content, /midcompact_recall\(request=\{action:"recall_read", block:"c0001"\}\)/);
  assert.equal(projected[2].content, "recent");
});

test("state restoration is branch-local", () => {
  const state = { version: 1, createdAt: "x", blocks: [] };
  const beforeBranch = [{ type: "message", id: "t30", message: user("t30", 30) }];
  const afterBranch = [...beforeBranch, { type: "custom", id: "s1", customType: STATE_ENTRY, data: state }];
  assert.equal(restoreCompressionState(beforeBranch), undefined);
  assert.deepEqual(restoreCompressionState(afterBranch), state);
});

test("multiple compressed ranges preserve raw holes between them", () => {
  const messages = [
    user("old phase A", 1),
    assistant([{ type: "text", text: "noise A" }], 2),
    user("critical constraint: keep API compatible", 3),
    assistant([{ type: "text", text: "noise B" }], 4),
    user("current work", 5),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  let draft = emptyDraft("tx");
  draft = addDraftRange(draft, atoms, { start: "a0001", end: "a0002", summary: "phase A summarized" });
  draft = addDraftRange(draft, atoms, { start: "a0004", end: "a0004", summary: "phase B summarized" });
  const state = {
    version: 1,
    createdAt: new Date().toISOString(),
    blocks: draft.ranges.map((range, i) => ({
      id: `c000${i + 1}`,
      summary: range.summary,
      entryIds: range.entryIds,
      messageKeys: range.messageKeys,
      createdAt: new Date().toISOString(),
      originalContentChars: range.originalContentChars,
      originalImageCount: range.originalImageCount,
      originalImagePayloadBytes: range.originalImagePayloadBytes,
      replacementContentChars: range.replacementContentChars,
      originalApproxTokens: range.originalApproxTokens,
      compressedApproxTokens: range.compressedApproxTokens,
    })),
  };
  const projected = projectMessages(messages, state);
  assert.equal(projected.length, 4);
  assert.equal(projected[0].customType, "midcompact-summary");
  assert.equal(projected[1].content, "critical constraint: keep API compatible");
  assert.equal(projected[2].customType, "midcompact-summary");
  assert.equal(projected[3].content, "current work");
});

test("draft telemetry reports factual chars/images and Pi usage, not local token authority", () => {
  const tx = {
    version: 1,
    id: "tx-awareness",
    anchorEntryId: "e3",
    startedAt: "now",
    anchorUsage: { tokens: 70000, contextWindow: 100000, percent: 70, capturedAt: "now" },
  };
  const draft = {
    version: 1,
    transactionId: tx.id,
    revision: 1,
    ranges: [{
      id: "d1", startRef: "a0001", endRef: "a0002", startIndex: 0, endIndex: 1,
      summary: "short summary", entryIds: ["e1", "e2"], messageKeys: ["k1", "k2"],
      originalContentChars: 88000, originalImageCount: 2, originalImagePayloadBytes: 512,
      replacementContentChars: 140, startPreview: "start", endPreview: "end",
      originalApproxTokens: 22000, compressedApproxTokens: 1000,
    }],
  };
  const telemetry = draftTelemetry(tx, draft);
  assert.equal(telemetry.anchorUsage.tokens, 70000);
  assert.equal(telemetry.selectedOriginalContentChars, 88000);
  assert.equal(telemetry.selectedReplacementContentChars, 140);
  assert.equal(telemetry.selectedImageCount, 2);
  assert.equal(telemetry.selectedImagePayloadBytes, 512);
  assert.equal(telemetry.rangeCount, 1);
  assert.equal(telemetry.pendingSummaryCount, 0);
  // Legacy fields retained for backward-compatible readers.
  assert.equal(telemetry.estimatedSavedTokens, 21000);
  assert.equal(telemetry.projectedTokens, 49000);
  assert.equal(telemetry.projectedPercent, 49);
  assert.equal("target" in telemetry, false);
});

test("review text maps the linear atom stream to draft ranges and visible KEEP holes", () => {
  const messages = [
    user("phase one", 1),
    assistant([{ type: "text", text: "old exploration" }], 2),
    user("critical keep", 3),
    assistant([{ type: "text", text: "more old work" }], 4),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  let draft = emptyDraft("tx-review");
  draft = addDraftRange(draft, atoms, { start: "a0001", end: "a0002", summary: "phase one summarized" });
  draft = addDraftRange(draft, atoms, { start: "a0004", end: "a0004", summary: "more old work summarized" });
  const telemetry = draftTelemetry({
    version: 1, id: "tx-review", anchorEntryId: "e4", startedAt: "now",
    anchorUsage: { tokens: 40000, contextWindow: 100000, percent: 40, capturedAt: "now" },
  }, draft);
  const text = buildReviewText(atoms, draft, telemetry);
  assert.match(text, /d1 a0001/);
  assert.match(text, /KEEP a0003 \[user\].*critical keep/);
  assert.match(text, /d2 a0004/);
  assert.match(text, /awareness, not a target/i);
});

test("serializeReviewState maps atoms to ranges and tags range boundaries", () => {
  const messages = [
    user("phase one", 1),
    assistant([{ type: "text", text: "old exploration" }], 2),
    user("critical keep", 3),
    assistant([{ type: "text", text: "more old work" }], 4),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  let draft = emptyDraft("tx-web");
  draft = addDraftRange(draft, atoms, { start: "a0001", end: "a0002", summary: "phase one summarized", topic: "intro" });
  const telemetry = draftTelemetry({ version: 1, id: "tx-web", anchorEntryId: "e4", startedAt: "now" }, draft);
  const state = serializeReviewState(atoms, draft, telemetry);
  assert.equal(state.draft.revision, 1);
  assert.equal(state.draft.ranges.length, 1);
  const r = state.draft.ranges[0];
  assert.equal(r.id, "d1");
  assert.equal(r.topic, "intro");
  assert.equal(r.atomCount, 2);
  assert.equal(r.replacementNarrowChars + r.replacementWideChars, r.replacementContentChars);
  assert.ok(r.replacementContentChars > codePointCount(r.summary) + codePointCount(r.topic));
  const inRange = state.atoms.filter(a => a.owningRangeId === "d1");
  assert.equal(inRange.length, 2);
  assert.equal(inRange[0].isRangeStart, true);
  assert.equal(inRange[0].isRangeEnd, false);
  assert.equal(inRange[1].isRangeStart, false);
  assert.equal(inRange[1].isRangeEnd, true);
  const keep = state.atoms.find(a => a.ref === "a0003");
  assert.equal(keep.owningRangeId, undefined);
});

test("serializeReviewState exposes selection groups and factual atom metrics", () => {
  const messages = [user("phase one", 1), assistant([{ type: "text", text: "old exploration" }], 2)];
  const branch = messages.map((message, index) => entry(`e${index + 1}`, message));
  const atoms = buildAtoms(messages, branch);
  const draft = emptyDraft("tx-selection-web");
  const telemetry = draftTelemetry({ version: 1, id: "tx-selection-web", anchorEntryId: "e2", startedAt: "now" }, draft);

  const state = serializeReviewState(atoms, draft, telemetry, "selection");
  assert.equal(state.view, "selection");
  assert.equal(state.atoms[0].groupRef, "g0001");
  assert.match(state.atoms[0].groupLabel, /phase one/);
  assert.equal(state.atoms[0].contentChars, atoms[0].metrics.contentChars);
  assert.equal(state.atoms[0].imageCount, 0);
});

test("Web UI ends when its page liveness connection disappears", async () => {
  let ready;
  const readyUrl = new Promise((resolve) => { ready = resolve; });
  const ctx = {
    ui: {
      notify(text) {
        const match = text.match(/http:\/\/127\.0\.0\.1:\d+\/\?view=review/);
        if (match) ready(match[0]);
      },
    },
  };
  const draft = emptyDraft("tx-web-liveness");
  const telemetry = draftTelemetry({ version: 1, id: "tx-web-liveness", anchorEntryId: "e1", startedAt: "now" }, draft);
  const workbench = showReviewWebUi(
    ctx,
    [],
    () => ({ draft, telemetry }),
    { editSummary() {}, editTopic() {}, remove() {} },
    "review",
    { openBrowser() {}, livenessConnectTimeoutMs: 2_000, livenessPingIntervalMs: 20 },
  );
  const url = await readyUrl;
  const response = await fetch(new URL("/api/liveness", url));
  await response.body.cancel();

  let completed = false;
  try {
    await Promise.race([
      workbench.then(() => { completed = true; }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Web UI did not close after liveness disconnect.")), 500)),
    ]);
    assert.equal(completed, true);
  } finally {
    if (!completed) await fetch(new URL("/api/close", url), { method: "POST" }).catch(() => {});
  }
});

test("standalone Web UI server survives page disconnect and client Close", async () => {
  const draft = emptyDraft("tx-web-persistent");
  const telemetry = draftTelemetry({ version: 1, id: "tx-web-persistent", anchorEntryId: "e1", startedAt: "now" }, draft);
  const server = await startReviewWebUiServer(
    [],
    () => ({ draft, telemetry }),
    { editSummary() {}, editTopic() {}, remove() {} },
    "review",
    {
      lifecycle: "persistent",
      livenessPingIntervalMs: 20,
    },
  );

  try {
    const liveness = await fetch(new URL("/api/liveness", server.url));
    await liveness.body.cancel();
    const close = await fetch(new URL("/api/close", server.url), { method: "POST" });
    assert.equal(close.status, 200);
    const state = await fetch(new URL("/api/state", server.url));
    assert.equal(state.status, 200);
  } finally {
    await server.close();
  }
});

test("WebUI shutdown rejects queued liveness and edits whose bodies finish after closing", { timeout: 3000 }, async t => {
  const draft = emptyDraft("tx-closing");
  let mutations = 0;
  const server = await startReviewWebUiServer(
    [], () => ({ draft, telemetry: {} }),
    { applySelection() { mutations++; }, editSummary() {}, editTopic() {}, remove() {} },
    "selection", { livenessConnectTimeoutMs: 0 },
  );
  t.after(() => server.forceClose());
  const connect = async () => {
    const socket = net.connect(Number(new URL(server.url).port), "127.0.0.1");
    socket.on("error", () => {});
    t.after(() => socket.destroy());
    await once(socket, "connect");
    return socket;
  };
  const readUntil = (socket, pattern) => new Promise(resolve => {
    let response = "";
    const onData = chunk => {
      response += chunk.toString();
      if (pattern.test(response)) {
        socket.off("data", onData);
        resolve(response);
      }
    };
    socket.on("data", onData);
  });
  const edit = await connect();
  const body = JSON.stringify({ spans: [], keepRefs: [] });
  const accepted = readUntil(edit, /100 Continue/);
  edit.write(`POST /api/selection HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${Buffer.byteLength(body)}\r\nExpect: 100-continue\r\nConnection: close\r\n\r\n${body.slice(0, 5)}`);
  await accepted;

  const pipelined = await connect();
  const rejected = readUntil(pipelined, /410 Gone/);
  pipelined.write("POST /api/close HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\nGET /api/liveness HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
  const response = await rejected;
  assert.doesNotMatch(response, /text\/event-stream/);
  const editRejected = readUntil(edit, /WebUI is closing/);
  edit.write(body.slice(5));
  await editRejected;
  await server.closed;
  assert.equal(mutations, 0);
});

test("development fixtures cover distinct workbench states", () => {
  const fixtures = PREVIEW_FIXTURE_NAMES.map(createReviewWebUiFixture);
  assert.equal(fixtures.every((fixture) => fixture.atoms.length > 0), true);
  assert.equal(fixtures.find((fixture) => fixture.name === "review-pending").draft.ranges.some((range) => !range.summary), true);
  assert.equal(fixtures.find((fixture) => fixture.name === "selection-mixed").view, "selection");
  assert.equal(fixtures.find((fixture) => fixture.name === "no-telemetry").transaction.anchorUsage, undefined);
  assert.equal(fixtures.find((fixture) => fixture.name === "wide-content").atoms.some((atom) => atom.metrics.imageCount > 0), true);
});

// ---- Phase 2: factual content metrics ----

test("charClassCounts splits ASCII from non-ASCII code points", () => {
  const mix = charClassCounts("abc 中文\nplain");
  assert.equal(mix.narrowChars, 10); // "abc \nplain"
  assert.equal(mix.wideChars, 2); // 中文
  assert.equal(charClassCounts("😀").wideChars, 1); // surrogate pair = one code point
});

test("estimateTokens propagates the assumption band and widens with CJK share", () => {
  const mixed = estimateTokens({ narrowChars: 100, wideChars: 10 }, 1);
  assert.equal(mixed.point, 1184); // 100×0.26 + 10×0.75 + 1×1150
  assert.equal(mixed.low, 727); // 100×0.22 + 10×0.5 + 700
  assert.equal(mixed.high, 1640); // 100×0.30 + 10×1.0 + 1600
  // The ± spread is derived from composition, not a constant: ASCII-heavy
  // content stays near the tight end of the table, CJK-heavy near the wide end.
  const asciiHeavy = estimateTokens({ narrowChars: 1000, wideChars: 0 }, 0);
  const cjkHeavy = estimateTokens({ narrowChars: 0, wideChars: 1000 }, 0);
  const spread = (est) => (est.high - est.point) / est.point;
  assert.ok(spread(cjkHeavy) > spread(asciiHeavy));
  assert.ok(asciiHeavy.low <= asciiHeavy.point && asciiHeavy.point <= asciiHeavy.high);
});

test("serializeReviewState carries char-class mix and the estimation table", () => {
  const messages = [user("phase 中文", 1), assistant([{ type: "text", text: "old exploration" }], 2)];
  const branch = messages.map((message, index) => entry(`e${index + 1}`, message));
  const atoms = buildAtoms(messages, branch);
  const draft = emptyDraft("tx-char-mix");
  const telemetry = draftTelemetry({ version: 1, id: "tx-char-mix", anchorEntryId: "e2", startedAt: "now" }, draft);

  const state = serializeReviewState(atoms, draft, telemetry, "review");
  assert.deepEqual(state.est, TOKEN_ESTIMATE);
  // The mix must equal the char classes of the rendered full text, whatever
  // prefix renderMessage adds — wiring check, not format coupling.
  for (let i = 0; i < atoms.length; i += 1) {
    const expected = charClassCounts(renderMessage(messages[i]));
    assert.equal(state.atoms[i].narrowChars, expected.narrowChars);
    assert.equal(state.atoms[i].wideChars, expected.wideChars);
  }
  assert.ok(state.atoms[0].wideChars >= 2); // 中文 present in the user text
});

test("Web UI serves full atom text (not the truncated preview) and 404s unknown refs", async () => {
  // The distinctive marker sits in the middle of an >700-char text: the
  // 700-char preview truncates the middle away, so only the real full-text
  // contract can pass this assertion.
  const longText = "HEAD" + "x".repeat(400) + "MIDDLE_MARKER_FULL_TEXT" + "y".repeat(400) + "TAIL";
  const messages = [user(longText, 1), assistant([{ type: "text", text: "world" }], 2)];
  const branch = messages.map((message, index) => entry(`e${index + 1}`, message));
  const atoms = buildAtoms(messages, branch);
  const draft = emptyDraft("tx-web-atom");
  const telemetry = draftTelemetry({ version: 1, id: "tx-web-atom", anchorEntryId: "e1", startedAt: "now" }, draft);
  const callbacks = { editSummary() {}, editTopic() {}, remove() {} };
  const runtime = { openBrowser() {}, livenessConnectTimeoutMs: 5_000 };

  async function open(view) {
    let ready;
    const readyUrl = new Promise((resolve) => { ready = resolve; });
    const ctx = {
      ui: {
        notify(text) {
          const match = text.match(/http:\/\/127\.0\.0\.1:\d+\/\?view=(review|selection)/);
          if (match) ready(match[0]);
        },
      },
    };
    const workbench = showReviewWebUi(ctx, atoms, () => ({ draft, telemetry }), callbacks, view, runtime);
    return { url: await readyUrl, workbench };
  }

  for (const view of ["review", "selection"]) {
    const { url, workbench } = await open(view);
    try {
      const response = await fetch(new URL("/api/atom/a0001", url));
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.ref, "a0001");
      assert.equal(body.kind, "user");
      assert.ok(body.fullText.length > 700);
      assert.ok(body.fullText.includes("MIDDLE_MARKER_FULL_TEXT"));
      const missing = await fetch(new URL("/api/atom/a9999", url));
      assert.equal(missing.status, 404);
    } finally {
      await fetch(new URL("/api/close", url), { method: "POST" }).catch(() => {});
      await workbench.catch(() => {});
    }
  }
});

test("codePointCount counts Unicode code points, not UTF-16 units", () => {
  assert.equal(codePointCount("abc"), 3);
  assert.equal(codePointCount("中文"), 2);
  assert.equal(codePointCount("a😀b"), 3);
});

test("measureContentParts counts text/thinking/tool-call and never mixes image bytes into chars", () => {
  const expectedPngBytes = atob(PNG_1x1_BASE64).length;
  const metrics = measureContentParts([
    { type: "text", text: "hello" },
    { type: "thinking", thinking: "ponder" },
    { type: "toolCall", name: "read", arguments: { path: "a" } },
    { type: "image", mimeType: "image/png", data: PNG_1x1_BASE64 },
  ]);
  assert.equal(metrics.contentChars, 5 + 6 + 4 + codePointCount(JSON.stringify({ path: "a" })));
  assert.equal(metrics.imageCount, 1);
  assert.equal(metrics.images[0].mimeType, "image/png");
  assert.equal(metrics.images[0].payloadBytes, expectedPngBytes);
  assert.equal(metrics.images[0].width, 1);
  assert.equal(metrics.images[0].height, 1);
});

test("measureContentParts ignores unparseable image data but still records the image", () => {
  const metrics = measureContentParts([{ type: "image", mimeType: "image/png", data: "not-base64!!" }]);
  assert.equal(metrics.imageCount, 1);
  assert.equal(metrics.images[0].payloadBytes, 0);
});

test("readImageDimensions reads PNG and GIF headers", () => {
  function decode(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  assert.deepEqual(readImageDimensions(decode(PNG_1x1_BASE64)), { width: 1, height: 1 });
  assert.deepEqual(readImageDimensions(decode(GIF_1x1_BASE64)), { width: 1, height: 1 });
});

test("measureMessage counts bash command/output and custom summary fields", () => {
  const bash = measureMessage({ role: "bashExecution", command: "ls -la", output: "file1\nfile2" });
  assert.equal(bash.contentChars, codePointCount("ls -la") + codePointCount("file1\nfile2"));
  const custom = measureMessage({ role: "custom", customType: "note", content: "x", summary: "the summary" });
  assert.equal(custom.contentChars, codePointCount("x") + codePointCount("the summary"));
});

test("atom metrics aggregate message-level text and image facts across an exchange", () => {
  const messages = [
    assistant([
      { type: "text", text: "look" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "a" } },
    ], 1),
    result("t1", "read", "ok", 2),
    assistant([{ type: "image", mimeType: "image/png", data: PNG_1x1_BASE64 }], 3),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  // tool_exchange (a0001) + assistant image (a0002)
  assert.equal(atoms[0].metrics.contentChars > 0, true);
  assert.equal(atoms[1].metrics.imageCount, 1);
  assert.equal(atoms[1].metrics.images[0].payloadBytes, atob(PNG_1x1_BASE64).length);
});

test("aggregateMetrics re-indexes images sequentially", () => {
  const agg = aggregateMetrics([
    { contentChars: 5, imageCount: 1, images: [{ index: 0, mimeType: "image/png", payloadBytes: 10 }] },
    { contentChars: 3, imageCount: 1, images: [{ index: 0, mimeType: "image/gif", payloadBytes: 20 }] },
  ]);
  assert.equal(agg.contentChars, 8);
  assert.equal(agg.imageCount, 2);
  assert.deepEqual(agg.images.map(i => i.index), [0, 1]);
});

// ---- Phase 3: inventory ----

test("inventory groups by user message with a prefix group before the first user", () => {
  const messages = [
    assistant([{ type: "text", text: "system intro" }], 1), // before first user
    user("first task", 2),
    assistant([{ type: "text", text: "work" }], 3),
    user("second task", 4),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  const page = buildInventory(atoms, {}, {
    transaction: { version: 1, id: "tx", anchorEntryId: "e4", startedAt: "now" },
  });
  assert.equal(page.groups.length, 3);
  assert.equal(page.groups[0].isPrefix, true);
  assert.equal(page.groups[0].startAtomRef, "a0001");
  assert.equal(page.groups[1].label, "first task");
  assert.equal(page.groups[2].label, "second task");
  assert.equal(page.totals.atomCount, 4);
  assert.equal(page.totals.groupCount, 3);
  // No assistant body, summary text, tool body, or image base64 in output.
  const text = formatInventory(page);
  assert.doesNotMatch(text, /system intro/);
  assert.doesNotMatch(text, /iVBOR/);
  assert.match(text, /content chars/);
  assert.match(text, /bounded user landmarks/);
  assert.doesNotMatch(text, /no preview/);
});

test("inventory pagination defaults to 20 and caps at 50, cursor continues without gaps", () => {
  const messages = [];
  for (let i = 0; i < 30; i++) messages.push(user(`task ${i}`, i + 1));
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  const ctx = { transaction: { version: 1, id: "tx", anchorEntryId: "e30", startedAt: "now" } };
  const first = buildInventory(atoms, {}, ctx);
  assert.equal(first.pageSize, DEFAULT_PAGE_SIZE);
  assert.equal(first.groups.length, 20);
  assert.ok(first.nextCursor);
  const second = buildInventory(atoms, { cursor: first.nextCursor }, ctx);
  assert.equal(second.groups.length, 10);
  assert.equal(second.nextCursor, null);
  // No group appears twice across pages.
  const allRefs = [...first.groups, ...second.groups].map(g => g.ref);
  assert.equal(new Set(allRefs).size, allRefs.length);
  // Cursor over max page size is capped.
  const big = buildInventory(atoms, { pageSize: 999 }, ctx);
  assert.equal(big.pageSize, MAX_PAGE_SIZE);
});

test("inspect spans compares overlapping candidates within one output budget", () => {
  const messages = [
    user("begin implementation", 1),
    assistant([
      { type: "text", text: "checking" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "a" } },
      { type: "toolCall", id: "t2", name: "bash", arguments: { command: "test" } },
    ], 2),
    result("t1", "read", "A", 3),
    result("t2", "bash", "ok", 4),
    assistant([{ type: "text", text: "implementation complete" }], 5),
  ];
  const atoms = buildAtoms(messages, messages.map((message, index) => entry(`e${index + 1}`, message)));
  const spans = Array.from({ length: 100 }, () => ({ start: "a0001", end: "a0003" }));
  const text = formatSpanInspection(atoms, spans);

  assert.match(text, /100 requested/);
  assert.match(text, /1 tool exchanges · 2 tool calls/);
  assert.match(text, /user 1/);
  assert.match(text, /% of anchor factual content/);
  assert.match(text, /no per-span token estimate/);
  assert.match(text, /Output budget reached/);
  assert.ok((text.match(/a0001 → a0003/g) ?? []).length > 3, "span inspection must be budget-bound, not capped at three");
  assert.ok(text.length <= SPAN_INSPECTION_OUTPUT_LIMIT);
});

test("inventory reports Pi usage provenance and unavailable when absent", () => {
  const atoms = buildAtoms([user("x", 1)], [entry("e1", user("x", 1))]);
  const withUsage = buildInventory(atoms, {}, {
    transaction: { version: 1, id: "tx", anchorEntryId: "e1", startedAt: "now", anchorUsage: { tokens: 5, contextWindow: 10, percent: 50, capturedAt: "now" } },
  });
  assert.equal(withUsage.piUsage.available, true);
  assert.match(formatInventory(withUsage), /Pi reported/);
  const noUsage = buildInventory(atoms, {}, {
    transaction: { version: 1, id: "tx", anchorEntryId: "e1", startedAt: "now" },
  });
  assert.equal(noUsage.piUsage.available, false);
  assert.match(formatInventory(noUsage), /unavailable; not derived from local char counts/);
});

test("inventory counts protected and compressible atoms", () => {
  const messages = [user("task", 1), result("orphan", "read", "x", 2), assistant([{ type: "text", text: "ok" }], 3)];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  const page = buildInventory(atoms, {}, { transaction: { version: 1, id: "tx", anchorEntryId: "e3", startedAt: "now" } });
  // a0001 user, a0002 orphan_tool_result (protected), a0003 assistant -> all in one user-led group.
  const group = page.groups[0];
  assert.equal(group.protectedAtomCount, 1);
  assert.equal(group.compressibleAtomCount, 2);
});

// ---- Phase 5: selection core ----

test("expandSelection subtracts KEEP atoms and splits into ordinary spans", () => {
  const messages = [
    user("one", 1),
    assistant([{ type: "text", text: "two" }], 2),
    user("keep me", 3),
    assistant([{ type: "text", text: "four" }], 4),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  const out = expandSelection(atoms, { spans: [{ startRef: "a0001", endRef: "a0004" }], keepRefs: ["a0003"] });
  assert.deepEqual(out.spans.map(s => [s.startRef, s.endRef]), [["a0001", "a0002"], ["a0004", "a0004"]]);
});

test("expandSelection subtracts protected atoms and rejects compressing only protected", () => {
  const messages = [user("one", 1), result("orphan", "read", "x", 2), assistant([{ type: "text", text: "three" }], 3)];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  // Spanning across the protected orphan yields two ordinary spans around it.
  const out = expandSelection(atoms, { spans: [{ startRef: "a0001", endRef: "a0003" }], keepRefs: [] });
  assert.deepEqual(out.spans.map(s => [s.startRef, s.endRef]), [["a0001", "a0001"], ["a0003", "a0003"]]);
  // Selecting only the protected orphan is rejected.
  assert.throws(
    () => expandSelection(atoms, { spans: [{ startRef: "a0002", endRef: "a0002" }], keepRefs: [] }),
    /Cannot compress protected atom/,
  );
});

test("expandSelection merges adjacent fragments and drops empty ones", () => {
  const messages = [
    user("one", 1), assistant([{ type: "text", text: "two" }], 2),
    assistant([{ type: "text", text: "three" }], 3), assistant([{ type: "text", text: "four" }], 4),
  ];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  // Two adjacent requested spans with no KEEP between merge into one run.
  const out = expandSelection(atoms, { spans: [{ startRef: "a0001", endRef: "a0002" }, { startRef: "a0003", endRef: "a0004" }], keepRefs: [] });
  assert.deepEqual(out.spans.map(s => [s.startRef, s.endRef]), [["a0001", "a0004"]]);
});

test("expandSelection rejects unknown refs and reversed spans", () => {
  const messages = [user("one", 1), assistant([{ type: "text", text: "two" }], 2)];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  assert.throws(() => expandSelection(atoms, { spans: [{ startRef: "a0099", endRef: "a0001" }], keepRefs: [] }), /Unknown atom ref/);
  assert.throws(() => expandSelection(atoms, { spans: [{ startRef: "a0002", endRef: "a0001" }], keepRefs: [] }), /reversed/);
});

test("addPendingRanges creates ranges with empty (pending) summaries; isReviewReady only when filled", () => {
  const messages = [user("one", 1), assistant([{ type: "text", text: "two" }], 2), assistant([{ type: "text", text: "three" }], 3)];
  const branch = messages.map((m, i) => entry(`e${i + 1}`, m));
  const atoms = buildAtoms(messages, branch);
  const spans = [{ startRef: "a0001", endRef: "a0001" }, { startRef: "a0003", endRef: "a0003" }];
  let draft = addPendingRanges(emptyDraft("tx"), atoms, spans);
  assert.equal(draft.ranges.length, 2);
  assert.equal(draft.ranges.every(r => r.summary === ""), true);
  assert.equal(isReviewReady(draft), false);
  draft = { ...draft, ranges: draft.ranges.map((r, i) => ({ ...r, summary: `s${i}` })) };
  assert.equal(isReviewReady(draft), true);
});

// ---- Phase 6: state restore / compat ----

test("replaceDraftRanges preserves exact ranges and creates pending ranges for changed boundaries", () => {
  const messages = [
    user("phase one", 1),
    assistant([{ type: "text", text: "old exploration" }], 2),
    user("phase two", 3),
    assistant([{ type: "text", text: "more work" }], 4),
  ];
  const atoms = buildAtoms(messages, messages.map((message, index) => entry(`e${index + 1}`, message)));
  let draft = emptyDraft("tx-replace");
  draft = addDraftRange(draft, atoms, { start: "a0001", end: "a0002", summary: "keep this summary", topic: "phase one" });

  const replaced = replaceDraftRanges(draft, atoms, [
    { startRef: "a0001", endRef: "a0002" },
    { startRef: "a0003", endRef: "a0004" },
  ]);
  assert.equal(replaced.ranges.length, 2);
  assert.equal(replaced.ranges[0].summary, "keep this summary");
  assert.equal(replaced.ranges[0].topic, "phase one");
  assert.equal(replaced.ranges[1].summary, "");
  assert.equal(replaced.revision, draft.revision + 1);
});

test("defaultStartMode infers agent for old transactions", () => {
  assert.equal(defaultStartMode(undefined), "agent");
  assert.equal(defaultStartMode("user"), "user");
});

test("coerceDraftRange backfills factual fields for old DraftRange shapes", () => {
  const oldRange = { id: "d1", startRef: "a0001", endRef: "a0001", startIndex: 0, endIndex: 0, summary: "s", entryIds: [], messageKeys: [], originalApproxTokens: 10, compressedApproxTokens: 5, startPreview: "p", endPreview: "p" };
  const coerced = coerceDraftRange(oldRange);
  assert.equal(coerced.originalContentChars, 0);
  assert.equal(coerced.originalImageCount, 0);
  assert.equal(coerced.replacementContentChars, 0);
  assert.equal(coerced.originalApproxTokens, 10);
});

// ---- Planning lock (runtime mutex, not persisted) ----

test("planning lock: UI blocks Agent mutation and vice versa", () => {
  const lock = emptyPlanningLock();
  assert.equal(agentCanMutate(lock), true);
  assert.equal(tryAcquireUi(lock), true);
  assert.equal(lock.owner, "ui");
  // Agent cannot mutate while UI holds the lock.
  assert.equal(agentCanMutate(lock), false);
  // Re-acquiring UI is idempotent-ish: owner stays "ui".
  assert.equal(tryAcquireUi(lock), true);
});

test("planning lock: Agent blocks UI acquire", () => {
  const lock = emptyPlanningLock();
  acquireAgent(lock);
  assert.equal(lock.owner, "agent");
  assert.equal(tryAcquireUi(lock), false);
  assert.equal(lock.owner, "agent");
});

test("planning lock: releaseAgent on turn end frees the lock; releaseUi on disconnect frees it", () => {
  const agent = emptyPlanningLock();
  acquireAgent(agent);
  releaseAgent(agent);
  assert.equal(agent.owner, undefined);
  assert.equal(tryAcquireUi(agent), true);

  const ui = emptyPlanningLock();
  tryAcquireUi(ui);
  releaseUi(ui);
  assert.equal(ui.owner, undefined);
  assert.equal(agentCanMutate(ui), true);
});

test("planning lock: release is a no-op for the other owner", () => {
  const lock = emptyPlanningLock();
  acquireAgent(lock);
  releaseUi(lock); // UI release must not steal the Agent's lock
  assert.equal(lock.owner, "agent");
  // Agent release frees it; then UI can acquire and Agent release must not steal it.
  releaseAgent(lock);
  assert.equal(lock.owner, undefined);
  tryAcquireUi(lock);
  releaseAgent(lock); // Agent release must not steal the UI's lock
  assert.equal(lock.owner, "ui");
});

// ---- Extension settings ----

test("isVersionBelow compares numeric major.minor.patch and ignores unparsable versions", () => {
  assert.equal(MINIMUM_PI_VERSION, "1.6.0");
  assert.equal(isVersionBelow("1.5.0", MINIMUM_PI_VERSION), true);
  assert.equal(isVersionBelow("1.5.9", MINIMUM_PI_VERSION), true);
  assert.equal(isVersionBelow("v1.5.2", MINIMUM_PI_VERSION), true);
  assert.equal(isVersionBelow("1.6.0", MINIMUM_PI_VERSION), false);
  assert.equal(isVersionBelow("1.6.1", MINIMUM_PI_VERSION), false);
  assert.equal(isVersionBelow("1.10.0", MINIMUM_PI_VERSION), false);
  assert.equal(isVersionBelow("2.0.0", MINIMUM_PI_VERSION), false);
  assert.equal(isVersionBelow("1.6.0-beta", MINIMUM_PI_VERSION), false);
  assert.equal(isVersionBelow("dev", MINIMUM_PI_VERSION), false);
});

test("readMidcompactSettings defaults activateToolsOnDemand to true and flags non-boolean values", () => {
  assert.deepEqual(readMidcompactSettings(undefined), { settings: { activateToolsOnDemand: true }, invalid: false });
  assert.deepEqual(readMidcompactSettings({}), { settings: { activateToolsOnDemand: true }, invalid: false });
  assert.deepEqual(readMidcompactSettings({ [MIDCOMPACT_SETTINGS_KEY]: {} }), { settings: { activateToolsOnDemand: true }, invalid: false });
  assert.deepEqual(
    readMidcompactSettings({ [MIDCOMPACT_SETTINGS_KEY]: { activateToolsOnDemand: false } }),
    { settings: { activateToolsOnDemand: false }, invalid: false },
  );
  assert.deepEqual(
    readMidcompactSettings({ [MIDCOMPACT_SETTINGS_KEY]: { activateToolsOnDemand: true } }),
    { settings: { activateToolsOnDemand: true }, invalid: false },
  );
  assert.deepEqual(
    readMidcompactSettings({ [MIDCOMPACT_SETTINGS_KEY]: "bad" }),
    { settings: { activateToolsOnDemand: true }, invalid: true },
  );
  assert.deepEqual(
    readMidcompactSettings({ [MIDCOMPACT_SETTINGS_KEY]: { activateToolsOnDemand: "false" } }),
    { settings: { activateToolsOnDemand: true }, invalid: true },
  );
});
