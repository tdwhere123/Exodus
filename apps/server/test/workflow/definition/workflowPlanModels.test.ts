import { WorkflowPlan } from "@exodus/contracts/workflow";
import type { ServerProvider } from "@exodus/contracts/host";
import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";

import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { validateWorkflowPlanModels } from "../../../src/workflow/definition/planModels.ts";
import { compileWorkflowPlan } from "../../../src/workflow/definition/plan.ts";

const decode = Schema.decodeUnknownSync(WorkflowPlan, { onExcessProperty: "error" });
const instanceId = ProviderInstanceId.make("pi-fixture");
const gpt = { instanceId, model: "openai/gpt-fixture", effort: "high" };
const gemini = { instanceId, model: "google/gemini-fixture", effort: null };
const rawPlan = (worker = {}) => ({
  name: "compare",
  version: 1,
  botId: "bot:compare",
  nodes: [
    { id: "gpt", kind: "worker", parameter: "Analyze", inputs: [], ...worker },
    { id: "gemini", kind: "worker", parameter: "Review", inputs: [], modelSelection: gemini },
    { id: "output", kind: "output", parameter: "", inputs: [{ from: "gpt", when: "always" }] },
  ],
});

const catalog: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: "1.12.0",
  status: "ready",
  availability: "available",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-12-31T00:00:00.000Z",
  models: [
    {
      slug: gpt.model,
      name: "GPT",
      isCustom: false,
      aliases: ["openai/retired-fixture"],
      capabilities: {
        optionDescriptors: [
          {
            id: "thinking",
            label: "Thinking",
            type: "select",
            options: [{ id: "high", label: "High" }],
          },
        ],
      },
    },
    { slug: gemini.model, name: "Gemini", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
};
const preflight = (plan: WorkflowPlan, provider = catalog) =>
  validateWorkflowPlanModels(plan).pipe(
    Effect.provide(
      Layer.mock(ProviderRegistry)({
        getProviders: Effect.succeed([provider]),
      }),
    ),
  );

it("preserves old plans and accepts distinct concrete Worker model selections", () => {
  expect(decode(rawPlan()).nodes[0]?.modelSelection).toBeUndefined();
  const proposed = rawPlan({ modelSelection: gpt });
  const compiled = compileWorkflowPlan(JSON.stringify(proposed), "compare.1.flow.json");
  expect(compiled.plan.nodes.map((node) => node.modelSelection)).toEqual([gpt, gemini, undefined]);
  for (const input of [
    { modelSelection: { ...gpt, toolIds: ["bash"] } },
    { modelSelection: { ...gpt, options: [{ id: "unsafe", value: true }] } },
    { modelSelection: { ...gpt, model: "default" } },
    { modelSelection: { ...gpt, effort: "unlimited" } },
    { kind: "read", modelSelection: gpt },
  ]) {
    expect(() =>
      compileWorkflowPlan(JSON.stringify(rawPlan(input)), "compare.1.flow.json"),
    ).toThrow();
  }
});

it.effect("preflights exact catalog choices and rejects stale aliases and disabled providers", () =>
  Effect.gen(function* () {
    yield* preflight(decode(rawPlan({ modelSelection: gpt })));
    for (const selection of [
      { ...gpt, model: "openai/unknown-fixture" },
      { ...gpt, model: "openai/retired-fixture" },
      { ...gpt, instanceId: "pi-unconfigured" },
      { ...gpt, effort: "max" },
    ]) {
      const problem = yield* preflight(decode(rawPlan({ modelSelection: selection }))).pipe(
        Effect.flip,
      );
      expect(problem.reason).toContain("Worker step gpt");
    }
    const disabled = yield* preflight(decode(rawPlan({ modelSelection: gpt })), {
      ...catalog,
      enabled: false,
    }).pipe(Effect.flip);
    expect(disabled.reason).toContain("unavailable model");
  }),
);

it("freezes the selected project only for plans with Workers", () => {
  const personal = compileWorkflowPlan(JSON.stringify(rawPlan()), "compare.1.flow.json");
  expect(personal.plan.projectId).toBeUndefined();
  expect(personal.agent?.projectId).toBeNull();
  const scoped = compileWorkflowPlan(
    JSON.stringify({ ...rawPlan(), projectId: "project:review" }),
    "compare.1.flow.json",
  );
  expect(scoped.agent).toMatchObject({ projectId: "project:review", target: { kind: "worker" } });
  const explicitPersonal = decode({ ...rawPlan(), projectId: null });
  expect(explicitPersonal.projectId).toBeNull();
  const dataOnly = {
    name: "report",
    version: 1,
    botId: null,
    projectId: "project:review",
    nodes: [{ id: "output", kind: "output", parameter: "", inputs: [] }],
  };
  expect(() => decode(dataOnly)).toThrow();
});
