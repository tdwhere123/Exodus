import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import { BindingId, Revision, ToolId } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";

import * as ExperiencePort from "../experience/ExperiencePort.ts";
import {
  fixtureFault,
  input,
  layer,
  layerWithPersona,
  persona,
} from "./ContextAssembler.testkit.ts";
import { ContextAssembler } from "./ContextAssembler.ts";
import { recordContextSubmission } from "./contextEvidence.ts";
import type { LoadPersonaContext } from "./contextMaterial.ts";

it.effect(
  "renders the stable prefix in a fixed order across different requests and bindings",
  () => {
    const load: LoadPersonaContext = (botId, versions) => {
      assert.equal(botId, input.caller.botId);
      assert.deepEqual(versions, input.personaVersionRefs);
      return Effect.succeed(persona);
    };
    return Effect.gen(function* () {
      const { assemble } = yield* ContextAssembler;
      const search = ToolId.make("search");
      const read = ToolId.make("read");
      const first = yield* assemble({ ...input, capabilities: { allowedToolIds: [search, read] } });
      const second = yield* assemble({
        ...input,
        caller: {
          ...input.caller,
          bindingId: BindingId.make("new-binding"),
          threadId: ThreadId.make("new-thread"),
          generation: 2,
        },
        capabilities: { allowedToolIds: [read, search, read] },
        current: { author: { kind: "user" }, text: "request:second at 2026-11-24T02:00:00Z" },
        references: [
          { category: "handoff_summary", text: "volatile task list", author: { kind: "system" } },
        ],
      });
      assert(first.kind === "prepared" && second.kind === "prepared");
      assert.equal(first.stablePrefix, second.stablePrefix);
      assert.notEqual(first.evidence.assemblyId, second.evidence.assemblyId);
      assert.deepEqual(first.stablePrefix.match(/^## .+$/gm), [
        "## identity_and_scene",
        "## public_baseline",
        "## about_me",
        "## self_agreement",
        "## self_habits",
        "## capabilities",
      ]);
      assert.deepEqual(first.evidence.personaVersionRefs, persona.personaVersionRefs);
      for (const volatile of [
        "request:second",
        "2026-11-24T02:00:00Z",
        "new-binding",
        "new-thread",
        "volatile task list",
      ]) {
        assert.isFalse(second.stablePrefix.includes(volatile));
      }
      assert.include(second.currentRequest, "request:second at 2026-11-24T02:00:00Z");
      assert.include(second.dynamicContext, "volatile task list");
    }).pipe(Effect.provide(layerWithPersona(load)));
  },
);

it.effect("uses only Worker framing and never loads the parent persona", () =>
  Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const result = yield* assemble({
      ...input,
      caller: { ...input.caller, kind: "ephemeral_worker" },
      current: { author: { kind: "system" }, text: "worker-only task" },
    });
    assert(result.kind === "prepared");
    assert.deepEqual(result.stablePrefix.match(/^## .+$/gm), [
      "## identity_and_scene",
      "## capabilities",
    ]);
    assert.notInclude(result.stablePrefix, input.caller.botId);
    assert.include(result.currentRequest, "## worker_brief");
    assert.include(result.currentRequest, "worker-only task");
    assert.deepEqual(result.evidence.personaVersionRefs, {
      publicBaselineVersion: null,
      aboutMeVersion: null,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    });
    assert.deepEqual(
      result.evidence.stableSectionStatus
        .filter(({ status }) => status === "omitted")
        .map(({ section }) => section),
      ["public_baseline", "about_me", "self_agreement", "self_habits"],
    );
  }).pipe(Effect.provide(layerWithPersona(() => Effect.die("Worker attempted to load persona")))),
);

it.effect("omits unset or empty persona documents and keeps the frozen empty revision", () => {
  const loaded = {
    ...persona,
    personaVersionRefs: { ...persona.personaVersionRefs, aboutMeVersion: null },
    aboutMe: null,
    selfAgreement: "",
  };
  return Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const result = yield* assemble({ ...input, personaVersionRefs: loaded.personaVersionRefs });
    assert(result.kind === "prepared");
    assert.notInclude(result.stablePrefix, "## about_me");
    assert.notInclude(result.stablePrefix, "## self_agreement");
    assert.include(result.stablePrefix, "## self_habits");
    assert.deepEqual(result.evidence.personaVersionRefs, loaded.personaVersionRefs);
  }).pipe(Effect.provide(layerWithPersona(() => Effect.succeed(loaded))));
});

it.effect("rejects text loaded for a different frozen persona revision", () =>
  Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const result = yield* assemble({
      ...input,
      personaVersionRefs: { ...input.personaVersionRefs, selfHabitsVersion: Revision.make(8) },
    });
    assert(result.kind === "rejected");
    assert.deepEqual(result.rejection, {
      kind: "persona_version_mismatch",
      section: "self_habits",
    });
    assert.isFalse("stablePrefix" in result);
  }).pipe(Effect.provide(layer)),
);

it.effect("records a persona load failure without releasing a payload", () =>
  Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const result = yield* assemble(input);
    assert(result.kind === "rejected");
    assert.deepEqual(result.rejection, { kind: "persona_load_fault" });
    assert.deepEqual(result.evidence.selectedSources, []);
  }).pipe(Effect.provide(layerWithPersona(() => Effect.fail(fixtureFault)))),
);

it.effect("reports an oversized persona document with its unsliced character count", () =>
  Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const cap = persona.selfAgreement.length - 1;
    const result = yield* assemble({
      ...input,
      budget: { ...input.budget, maxPersonaDocumentChars: cap },
    });
    assert(result.kind === "rejected");
    assert.deepEqual(result.rejection, {
      kind: "persona_document_limit_exceeded",
      section: "self_agreement",
      charCount: persona.selfAgreement.length,
      limit: cap,
    });
    assert.deepInclude(result.evidence.stableSectionStatus, {
      section: "self_agreement",
      status: "over_document_limit",
      charCount: persona.selfAgreement.length,
    });
    assert.isFalse("stablePrefix" in result);
    assert.notInclude(JSON.stringify(result), persona.selfAgreement);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "reports stable and current section overflows and preserves required sections at the exact limit",
  () =>
    Effect.gen(function* () {
      const { assemble } = yield* ContextAssembler;
      const baseline = yield* assemble(input);
      assert(baseline.kind === "prepared");
      const { stableChars, currentRequestChars, reservedOutputBudget } =
        baseline.evidence.budgetSummary;
      const stableOverflow = yield* assemble({
        ...input,
        budget: { ...input.budget, maxStableSectionBudget: stableChars - 1 },
      });
      assert(stableOverflow.kind === "rejected");
      assert.deepEqual(stableOverflow.rejection, {
        kind: "stable_budget_exceeded",
        section: "stable_prefix",
        charCount: stableChars,
        limit: stableChars - 1,
      });
      const exact = {
        ...input.budget,
        totalBudget: stableChars + currentRequestChars + reservedOutputBudget,
      };
      const currentOverflow = yield* assemble({
        ...input,
        budget: { ...exact, totalBudget: exact.totalBudget - 1 },
      });
      assert(currentOverflow.kind === "rejected");
      assert.deepEqual(currentOverflow.rejection, {
        kind: "stable_budget_exceeded",
        section: "current_request",
        charCount: currentRequestChars,
        limit: currentRequestChars - 1,
      });
      const sufficient = yield* assemble({ ...input, budget: exact });
      assert(sufficient.kind === "prepared");
      assert.equal(sufficient.stablePrefix, baseline.stablePrefix);
      assert.equal(sufficient.currentRequest, baseline.currentRequest);
      assert.equal(sufficient.evidence.budgetSummary.remainingDynamicBudget, 0);
    }).pipe(Effect.provide(layer)),
);

it.effect("records body-free evidence and marks outcomes from prepared evidence", () =>
  Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const experience = yield* ExperiencePort.DisabledExperiencePort.retrieve({
      query: "fixture query",
    });
    assert(experience.kind === "disabled");
    const result = yield* assemble({
      ...input,
      experience,
      references: [
        {
          category: "handoff_summary",
          author: { kind: "system" },
          text: "HANDOFF durable content",
        },
      ],
    });
    assert(result.kind === "prepared");
    const { evidence } = result;
    assert.equal(evidence.status, "prepared");
    assert.deepEqual(Object.keys(evidence).sort(), [
      "assemblyId",
      "budgetSummary",
      "excludedMaterials",
      "personaVersionRefs",
      "selectedSources",
      "stableSectionStatus",
      "status",
    ]);
    const recorded = JSON.stringify(evidence);
    for (const body of [
      persona.publicBaseline,
      persona.aboutMe,
      persona.selfAgreement,
      persona.selfHabits,
      input.current.text,
      "HANDOFF durable content",
    ]) {
      assert.notInclude(recorded, body);
    }
    assert.deepEqual(recordContextSubmission(evidence, "submitted"), {
      ...evidence,
      status: "submitted",
    });
    assert.deepEqual(recordContextSubmission(evidence, "unknown"), {
      ...evidence,
      status: "unknown",
    });
    assert.equal(evidence.status, "prepared");
  }).pipe(Effect.provide(layer)),
);
