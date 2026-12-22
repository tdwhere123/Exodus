import { expect, it } from "@effect/vitest";
import {
  RICH_UI_COMPONENT_KINDS,
  RICH_UI_TABLE_MAX_CELL_CHARS,
  RICH_UI_TABLE_MAX_COLUMNS,
  RICH_UI_VIEW_MAX_BYTES,
  RICH_UI_VIEW_MAX_DEPTH,
  RICH_UI_VIEW_MAX_NODES,
  RichActionId,
  RichComponentId,
  RichViewId,
  RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import { Revision, SourceId } from "@exodus/contracts/protocol/identity";
import { EntityVersion } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

import {
  formatRichViewWriteFailure,
  validateRichViewActionContinuation,
  validateRichViewWriteInput,
} from "../../../src/content/rich/richContentValidation.ts";
import {
  collectRichUiNodes,
  extractDegradedRichComponentIds,
  extractReferencedSourcesFromNodes,
  isSafeRichUiText,
  parseRichViewNodes,
} from "../../../src/content/rich/richPrimitiveValidation.ts";

const cid = (id: string) => RichComponentId.make(id);

it("validates all 16 primitives and normalizes compact Tuple-JSON AST shorthands", () => {
  expect(RICH_UI_COMPONENT_KINDS).toHaveLength(16);

  const parsed = validateRichViewWriteInput({
    title: "Release Summary",
    state: { tab: "metrics", chosen: "a", count: 3, enabled: true },
    savedName: "Daily Release",
    nodes: [
      [
        "stack",
        { dir: "v", gap: "sm" },
        ["text", "Status ready"],
        ["divider"],
        ["badge", { label: "OK", tone: "success" }],
        [
          "grid",
          { cols: 2 },
          ["metric", { label: "Latency", value: 18, unit: "ms", ratio: 0.4 }],
          ["steps", { steps: [{ title: "Compile", status: "done" }] }],
        ],
        [
          "tabs",
          { bind: "tab", items: [{ id: "metrics", label: "Metrics" }] },
          [
            "chart",
            {
              chartType: "sparkline",
              labels: ["1", "2"],
              series: [{ name: "qps", values: [10, 20] }],
            },
          ],
        ],
        [
          "table",
          {
            columns: [{ key: "k", label: "Key" }],
            rows: [{ rowId: "r1", cells: { k: "v" } }],
          },
        ],
        [
          "excerpt",
          {
            id: "ex-1",
            sourceRef: { sourceId: SourceId.make("s1"), revision: Revision.make(1) },
            author: { kind: "user" },
            snippet: "Verified snippet.",
          },
        ],
        [
          "artifact",
          {
            id: "art-1",
            sourceRef: { sourceId: SourceId.make("s2"), revision: Revision.make(1) },
            title: "Build report",
          },
        ],
        ["field", { name: "note", label: "Note", fieldType: "text", bind: "note" }],
        [
          "choice",
          {
            bind: "chosen",
            mode: "single",
            options: [{ optionId: "a", label: "Alpha" }],
          },
        ],
        [
          "button",
          { id: "btn-1", label: "Submit", action: ["@Submit", { actionKind: "continue" }] },
        ],
      ],
    ],
  });

  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  const flat = collectRichUiNodes(parsed.nodes);
  expect(flat.some((n) => n[0] === "degraded")).toBe(false);
  expect(extractReferencedSourcesFromNodes(parsed.nodes)).toHaveLength(2);
});

it("degrades individual malformed/unsafe/oversized/deep nodes without crashing valid siblings", () => {
  expect(isSafeRichUiText("Plain deployment note")).toBe(true);
  expect(isSafeRichUiText("<script>alert(1)</script>")).toBe(false);
  expect(isSafeRichUiText("javascript:alert(1)")).toBe(false);

  const parsed = parseRichViewNodes([
    ["text", { id: "good-text", text: "Valid sibling text" }],
    ["unknown_widget", { id: "bad-widget" }],
    ["text", { id: "xss-text", text: "<img src=x onerror=alert(1)>" }],
    ["text", { id: "style-inject", text: "ok", style: "color:red" }],
    ["text", { id: "good-text", text: "Duplicate ID" }],
    [
      "table",
      {
        id: "big-cell",
        columns: [{ key: "k", label: "K" }],
        rows: [{ rowId: "r1", cells: { k: "x".repeat(RICH_UI_TABLE_MAX_CELL_CHARS + 1) } }],
      },
    ],
    [
      "table",
      {
        id: "too-many-cols",
        columns: Array.from({ length: RICH_UI_TABLE_MAX_COLUMNS + 1 }, (_, i) => ({
          key: `c${i}`,
          label: `C${i}`,
        })),
        rows: [],
      },
    ],
  ]);

  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.nodes[0]).toMatchObject(["text", { id: "good-text", text: "Valid sibling text" }]);
  expect(parsed.nodes[1]).toMatchObject([
    "degraded",
    { id: "bad-widget", originalKind: "unknown_widget", reason: "unsupported_primitive" },
  ]);
  expect(parsed.nodes[2]).toMatchObject(["degraded", { id: "xss-text", reason: "unsafe_content" }]);
  expect(parsed.nodes[3]).toMatchObject([
    "degraded",
    { id: "style-inject", reason: "unsafe_content" },
  ]);
  expect(parsed.nodes[4]).toMatchObject(["degraded", { reason: "duplicate_component_id" }]);
  expect(parsed.nodes[5]).toMatchObject([
    "degraded",
    { id: "big-cell", reason: "size_limit_exceeded" },
  ]);
  expect(parsed.nodes[6]).toMatchObject([
    "degraded",
    { id: "too-many-cols", reason: "size_limit_exceeded" },
  ]);
  expect(extractDegradedRichComponentIds(parsed.nodes)).toHaveLength(6);
});

it("enforces depth, node count, and UTF-8 byte budgets cleanly", () => {
  // Depth > 10 degrades inner node without throwing
  let deep: unknown = ["text", { id: "leaf-deep", text: "Too deep" }];
  for (let i = 0; i < RICH_UI_VIEW_MAX_DEPTH + 1; i += 1) {
    deep = ["stack", { id: `d-${i}` }, deep];
  }
  const deepParsed = parseRichViewNodes([deep, ["text", { id: "sibling", text: "Ok" }]]);
  expect(deepParsed.ok).toBe(true);
  if (deepParsed.ok) {
    const degraded = collectRichUiNodes(deepParsed.nodes).find((n) => n[0] === "degraded");
    expect(degraded?.[1]).toMatchObject({ reason: "depth_limit_exceeded" });
  }

  // Over max node count fails top-level write cleanly
  const tooMany = Array.from({ length: RICH_UI_VIEW_MAX_NODES + 5 }, (_, i) => [
    "text",
    { id: `n-${i}`, text: "x" },
  ]);
  const tooManyResult = validateRichViewWriteInput({ nodes: tooMany });
  expect(tooManyResult).toEqual({
    ok: false,
    error: { _tag: "invalid_view", reason: "too_many_nodes" },
  });

  // All-degraded view fails with no_renderable_component & helpful message
  const allBad = [["table", { id: "t-bad" }]];
  const badWrite = validateRichViewWriteInput({ nodes: allBad });
  expect(badWrite).toEqual({
    ok: false,
    error: { _tag: "invalid_view", reason: "no_renderable_component" },
  });
  expect(formatRichViewWriteFailure(allBad, "no_renderable_component")).toContain("table:");

  // View byte limit
  expect(RICH_UI_VIEW_MAX_BYTES).toBe(262_144);
  const giant = validateRichViewWriteInput({
    nodes: [["text", { id: "huge", text: "a".repeat(RICH_UI_VIEW_MAX_BYTES) }]],
  });
  expect(giant).toEqual({
    ok: false,
    error: { _tag: "invalid_view", reason: "view_size_exceeded" },
  });
});

it("validates @Submit server action payloads against active field & choice bounds", () => {
  const validated = validateRichViewWriteInput({
    state: { env: "prod", count: 5 },
    nodes: [
      [
        "choice",
        {
          id: "c-env",
          bind: "env",
          mode: "single",
          min: 1,
          options: [
            { optionId: "staging", label: "Staging" },
            { optionId: "prod", label: "Production", disabled: true },
          ],
        },
      ],
      [
        "field",
        {
          id: "f-count",
          name: "count",
          label: "Count",
          fieldType: "range",
          bind: "count",
          min: 1,
          max: 10,
        },
      ],
      [
        "button",
        {
          id: "btn-go",
          label: "Go",
          action: ["@Submit", { include: ["env", "count"], actionKind: "continue" }],
        },
      ],
    ],
  });
  expect(validated.ok).toBe(true);
  if (!validated.ok) return;

  const decodeEnv = Schema.decodeUnknownSync(RichViewServerActionEnvelope);

  const disabledOpt = validateRichViewActionContinuation(
    decodeEnv({
      channel: "server",
      actionId: RichActionId.make("a-1"),
      viewId: RichViewId.make("v-1"),
      sourceVersion: EntityVersion.make(1),
      componentId: cid("btn-go"),
      actionKind: "continue",
      payload: { values: { env: "prod", count: 5 } },
    }),
    validated.nodes,
    validated.state,
  );
  expect(disabledOpt).toEqual({ ok: false, reason: "invalid_selection" });

  const outOfRange = validateRichViewActionContinuation(
    decodeEnv({
      channel: "server",
      actionId: RichActionId.make("a-2"),
      viewId: RichViewId.make("v-1"),
      sourceVersion: EntityVersion.make(1),
      componentId: cid("btn-go"),
      actionKind: "continue",
      payload: { values: { env: "staging", count: 99 } },
    }),
    validated.nodes,
    validated.state,
  );
  expect(outOfRange).toEqual({ ok: false, reason: "invalid_form_values" });

  const valid = validateRichViewActionContinuation(
    decodeEnv({
      channel: "server",
      actionId: RichActionId.make("a-3"),
      viewId: RichViewId.make("v-1"),
      sourceVersion: EntityVersion.make(1),
      componentId: cid("btn-go"),
      actionKind: "continue",
      payload: { values: { env: "staging", count: 4 } },
    }),
    validated.nodes,
    validated.state,
  );
  expect(valid.ok).toBe(true);
  if (valid.ok) {
    expect(valid.continuation?.summaryText).toContain("Staging");
    expect(valid.continuation?.summaryText).toContain("Count: 4");
  }
});

it("coerces string shorthand for select field options and user excerpt author", () => {
  const validated = validateRichViewWriteInput({
    state: { volume: "状态篇" },
    nodes: [
      [
        "field",
        {
          id: "f-vol",
          name: "volume",
          label: "卷选择",
          fieldType: "select",
          bind: "volume",
          options: ["状态篇", "资源篇"],
        },
      ],
      [
        "excerpt",
        {
          id: "ex-1",
          sourceRef: { sourceId: "main-message:msg-1", revision: 1 },
          author: "user",
          snippet: "已经授权，你去看看这些论文",
        },
      ],
    ],
  });
  expect(validated.ok).toBe(true);
  if (!validated.ok) return;
  expect(validated.nodes.some((node) => node[0] === "degraded")).toBe(false);
  const fieldNode = validated.nodes[0];
  expect(fieldNode?.[0]).toBe("field");
  if (fieldNode?.[0] === "field") {
    expect(fieldNode[1].options).toEqual([
      { value: "状态篇", label: "状态篇" },
      { value: "资源篇", label: "资源篇" },
    ]);
  }
  const excerptNode = validated.nodes[1];
  expect(excerptNode?.[0]).toBe("excerpt");
  if (excerptNode?.[0] === "excerpt") {
    expect(excerptNode[1].author).toEqual({ kind: "user" });
  }
});
