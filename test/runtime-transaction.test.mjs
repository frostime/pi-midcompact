import test from "node:test";
import assert from "node:assert/strict";
import { makeBaseCtx, makeCommandCtx, setupRuntime, user, assistant } from "./runtime-helpers.mjs";
import { setMockPiVersion } from "../.test-dist/node_modules/@earendil-works/pi-coding-agent/index.js";

test("commit rejects a pending (empty) summary", async () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, message: user("phase one", 1) },
    { type: "message", id: "e2", parentId: "e1", message: assistant("old exploration", 2) },
  ];
  const { pi, toolCtx, commandCtx } = setupRuntime(entries);
  const tool = pi.tools.get("midcompact");
  await pi.emit("session_start", { reason: "startup" }, toolCtx);
  toolCtx.ui.selectResults = [0]; // Agent direct (first option)
  await pi.commands.get("midcompact:start").handler("", commandCtx);
  // Add a range but leave its summary empty (pending).
  await tool.execute("tc-add", { request: { action: "plan_add", start: "a0001", end: "a0002" } }, null, null, toolCtx);
  await pi.emit("agent_settled", { type: "agent_settled" }, toolCtx);
  await pi.commands.get("midcompact:commit").handler("", commandCtx);
  assert.match(toolCtx.ui.messages.at(-1).text, /empty.*summary|pending.*summary|commit rejected/i);
});

test("reload restores transaction startMode and draft", async () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, message: user("phase one", 1) },
    { type: "message", id: "e2", parentId: "e1", message: assistant("old exploration", 2) },
  ];
  const { sm, pi, toolCtx, commandCtx } = setupRuntime(entries);
  const tool = pi.tools.get("midcompact");
  await pi.emit("session_start", { reason: "startup" }, toolCtx);
  toolCtx.ui.selectResults = [1, 1]; // User manual, then TUI Selection
  toolCtx.ui.customInputs = ["s"];
  await pi.commands.get("midcompact:start").handler("", commandCtx);
  await tool.execute("tc-preadd", { request: { action: "plan_add", start: "a0001", end: "a0002" } }, null, null, toolCtx);

  // Simulate a reload on a fresh context.
  const freshCtx = makeBaseCtx(sm);
  const freshCommandCtx = makeCommandCtx(pi, sm, freshCtx);
  await pi.emit("session_start", { reason: "reload" }, freshCtx);
  await pi.commands.get("midcompact:status").handler("", freshCommandCtx);
  const statusNotify = freshCtx.ui.messages.at(-1).text;
  assert.match(statusNotify, /user-first/);
  assert.match(statusNotify, /d1/);
  assert.equal(pi.getActiveTools().includes("midcompact"), true);
});

test("on-demand tool activation preserves unrelated active tools and deactivates planning on abort", async () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, message: user("phase one", 1) },
    { type: "message", id: "e2", parentId: "e1", message: assistant("old exploration", 2) },
  ];
  const { pi, toolCtx, commandCtx } = setupRuntime(entries, {
    initialActiveTools: ["read", "bash", "tool_search", "mcp__demo__ping"],
  });

  await pi.emit("session_start", { reason: "startup" }, toolCtx);
  assert.deepEqual(pi.getActiveTools(), ["read", "bash", "tool_search", "mcp__demo__ping"]);
  assert.equal(pi.setActiveToolsCalls.length, 0, "clean startup must not call setActiveTools redundantly");

  toolCtx.ui.selectResults = [0]; // Agent direct
  await pi.commands.get("midcompact:start").handler("", commandCtx);
  assert.deepEqual(pi.getActiveTools(), ["read", "bash", "tool_search", "mcp__demo__ping", "midcompact"]);

  await pi.emit("agent_settled", { type: "agent_settled" }, toolCtx);
  await pi.commands.get("midcompact:abort").handler("", commandCtx);
  assert.deepEqual(pi.getActiveTools(), ["read", "bash", "tool_search", "mcp__demo__ping"]);
});

test("activateToolsOnDemand: false keeps both midcompact tools always active", async () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, message: user("phase one", 1) },
    { type: "message", id: "e2", parentId: "e1", message: assistant("old exploration", 2) },
  ];
  const { pi, toolCtx, commandCtx } = setupRuntime(entries, {
    settings: { "npm:pi-midcompact": { activateToolsOnDemand: false } },
  });

  await pi.emit("session_start", { reason: "startup" }, toolCtx);
  assert.equal(pi.getActiveTools().includes("midcompact"), true);
  assert.equal(pi.getActiveTools().includes("midcompact_recall"), true);

  toolCtx.ui.selectResults = [0]; // Agent direct
  await pi.commands.get("midcompact:start").handler("", commandCtx);
  await pi.emit("agent_settled", { type: "agent_settled" }, toolCtx);
  await pi.commands.get("midcompact:abort").handler("", commandCtx);
  assert.equal(pi.getActiveTools().includes("midcompact"), true);
  assert.equal(pi.getActiveTools().includes("midcompact_recall"), true);
});

test("invalid activateToolsOnDemand warns once per session and falls back to on-demand behavior", async () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, message: user("phase one", 1) },
    { type: "message", id: "e2", parentId: "e1", message: assistant("old exploration", 2) },
  ];
  const { pi, toolCtx, commandCtx } = setupRuntime(entries, {
    settings: { "npm:pi-midcompact": { activateToolsOnDemand: "no" } },
  });

  await pi.emit("session_start", { reason: "startup" }, toolCtx);
  const warnings = toolCtx.ui.messages.filter(m => m.level === "warning" && /activateToolsOnDemand/.test(m.text));
  assert.equal(warnings.length, 1);
  assert.equal(pi.getActiveTools().includes("midcompact"), false);
  assert.equal(pi.getActiveTools().includes("midcompact_recall"), false);

  await commandCtx.navigateTree("e1", { summarize: false });
  const warningsAfterTree = toolCtx.ui.messages.filter(m => m.level === "warning" && /activateToolsOnDemand/.test(m.text));
  assert.equal(warningsAfterTree.length, 1, "tree navigation must not repeat the invalid-settings warning");
});

test("session_start warns when Pi is older than the minimum version, then keeps working", async () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, message: user("phase one", 1) },
    { type: "message", id: "e2", parentId: "e1", message: assistant("old exploration", 2) },
  ];
  try {
    setMockPiVersion("1.5.2");
    const { pi, toolCtx, commandCtx } = setupRuntime(entries);
    await pi.emit("session_start", { reason: "startup" }, toolCtx);
    const warnings = toolCtx.ui.messages.filter(m => m.level === "warning" && /requires Pi 1\.6\.0/.test(m.text));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].text, /running 1\.5\.2/);
    assert.match(warnings[0].text, /downgrade npm:pi-midcompact/);

    toolCtx.ui.selectResults = [0]; // Agent direct
    await pi.commands.get("midcompact:start").handler("", commandCtx);
    assert.equal(pi.getActiveTools().includes("midcompact"), true);
  } finally {
    setMockPiVersion("1.6.0");
  }

  const supported = setupRuntime(entries);
  await supported.pi.emit("session_start", { reason: "startup" }, supported.toolCtx);
  const versionWarnings = supported.toolCtx.ui.messages.filter(m => m.level === "warning" && /requires Pi/.test(m.text));
  assert.equal(versionWarnings.length, 0);
});

test("midcompact_recall rejects cross-branch fields via runtime closure backstop", async () => {
  const entries = [{ type: "message", id: "e1", parentId: null, message: user("phase one", 1) }];
  const { pi, toolCtx } = setupRuntime(entries);
  const recallTool = pi.tools.get("midcompact_recall");

  const listWithBlock = await recallTool.execute("tc-r1", { request: { action: "recall_list", block: "c0001" } }, null, null, toolCtx);
  assert.match(listWithBlock.content[0].text, /Error: recall_list does not accept: block/);

  const readWithPattern = await recallTool.execute("tc-r2", { request: { action: "recall_read", block: "c0001", pattern: "foo" } }, null, null, toolCtx);
  assert.match(readWithPattern.content[0].text, /Error: recall_read does not accept: pattern/);
});
