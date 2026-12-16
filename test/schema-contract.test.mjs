import test from "node:test";
import assert from "node:assert/strict";
import { setupRuntime } from "./runtime-helpers.mjs";

// Locks the provider-facing schema shape: a root `type: "object"` wrapping the
// request union. These invariants keep root-union-intolerant providers (e.g.
// DeepSeek) working and keep cross-action parameters schema-rejected; a
// TypeBox upgrade or a "simplification" must not silently break them.
// See src/SPEC.md (tool contract) and CHANGELOG (Unreleased).

function assertClosedRequestUnion(tool, expectedActions) {
  assert.equal(tool.defaultActive, false, `${tool.name} must register with defaultActive: false`);
  const schema = tool.parameters;

  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);

  const request = schema.properties.request;
  assert.ok(Array.isArray(request.anyOf), `${tool.name} request must be a discriminated union`);

  const actions = request.anyOf.map((branch) => {
    assert.equal(branch.type, "object");
    assert.equal(branch.additionalProperties, false);
    const discriminant = branch.properties.action;
    assert.ok(
      Array.isArray(discriminant.enum) && discriminant.enum.length === 1,
      "branch discriminant must be a single-value enum",
    );
    assert.equal(discriminant.const, undefined, "discriminant must not serialize as const");
    return discriminant.enum[0];
  });

  assert.deepEqual(actions.sort(), expectedActions);
  return request;
}

test("midcompact parameters: root object wrapping the 9-action planning union", () => {
  const { pi } = setupRuntime([]);
  const request = assertClosedRequestUnion(pi.tools.get("midcompact"), [
    "inspect",
    "locate_ref",
    "locate_search",
    "measure",
    "plan_add",
    "plan_read",
    "plan_remove",
    "plan_show",
    "plan_update",
  ]);

  const measure = request.anyOf.find((branch) => branch.properties.action.enum[0] === "measure");
  assert.equal(measure.properties.candidates.minItems, 1, "measure candidates must require at least one span");
});

test("midcompact_recall parameters: root object wrapping the 2-action recall union", () => {
  const { pi } = setupRuntime([]);
  assertClosedRequestUnion(pi.tools.get("midcompact_recall"), [
    "recall_list",
    "recall_read",
  ]);
});
