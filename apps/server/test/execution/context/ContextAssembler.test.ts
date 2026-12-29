import { assert, it } from "@effect/vitest";
import { ThreadId, BindingId, Revision } from "@exodus/contracts/protocol/identity";
import { ToolId } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";

import {
  fixtureFault,
  input,
  layer,
  layerWithPersona,
  persona,
} from "./ContextAssembler.testkit.ts";
import { ContextAssembler } from "../../../src/execution/context/ContextAssembler.ts";
import type { LoadPersonaContext } from "../../../src/execution/context/contextMaterial.ts";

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
      const search = ToolId.make("mcp__exodus__exodus_history_search");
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
      assert.equal(second.dynamicContext, "");
      assert.include(first.stablePrefix, "without needing to stay consistent");
      assert.include(first.stablePrefix, "exodus_history_search");
      assert.notInclude(first.stablePrefix, "exodus_history_read");
      assert.notInclude(first.stablePrefix, '"read"');
      assert.include(first.stablePrefix, "read-only History");
      assert.include(first.stablePrefix, "across earlier Segments, Forks, or active Rooms");
      assert.notInclude(first.stablePrefix, "Stay in character");
    }).pipe(Effect.provide(layerWithPersona(load)));
  },
);

it.effect(
  "specializes room_member capabilities history scope to the Room's committed history",
  () =>
    Effect.gen(function* () {
      const { assemble } = yield* ContextAssembler;
      const capabilities = { allowedToolIds: [ToolId.make("mcp__exodus__exodus_history_read")] };
      const noTools = yield* assemble(input);
      assert(noTools.kind === "prepared");
      assert.notInclude(noTools.stablePrefix, "exodus_history_");
      const roomResult = yield* assemble({
        ...input,
        capabilities,
        caller: { ...input.caller, kind: "room_member" },
      });
      assert(roomResult.kind === "prepared");
      assert.include(roomResult.stablePrefix, "for this Room's committed history");
      assert.notInclude(roomResult.stablePrefix, "across earlier Segments, Forks, or active Rooms");

      const forkResult = yield* assemble({
        ...input,
        capabilities,
        caller: { ...input.caller, kind: "bot_fork" },
      });
      assert(forkResult.kind === "prepared");
      assert.include(forkResult.stablePrefix, "across earlier Segments, Forks, or active Rooms");
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "frames an initial cognitive seed in self_habits as open-ended and non-binding, distinct from autonomous updates",
  () =>
    Effect.gen(function* () {
      const seeded = yield* Effect.gen(function* () {
        const { assemble } = yield* ContextAssembler;
        return yield* assemble({
          ...input,
          personaVersionRefs: { ...persona.personaVersionRefs, selfAgreementVersion: null },
        });
      }).pipe(
        Effect.provide(
          layerWithPersona(() =>
            Effect.succeed({
              ...persona,
              personaVersionRefs: { ...persona.personaVersionRefs, selfAgreementVersion: null },
              selfAgreement: null,
              selfHabits: "A window opens both ways.",
              selfHabitsTriggerSource: "seed" as const,
            }),
          ),
        ),
      );
      assert(seeded.kind === "prepared");
      assert.notInclude(seeded.stablePrefix, "## self_agreement");
      assert.include(seeded.stablePrefix, "Initial cognitive seed");
      assert.include(seeded.stablePrefix, "not a roleplay prompt");
      assert.include(seeded.stablePrefix, "A window opens both ways.");

      const evolved = yield* Effect.gen(function* () {
        const { assemble } = yield* ContextAssembler;
        return yield* assemble(input);
      }).pipe(
        Effect.provide(
          layerWithPersona(() =>
            Effect.succeed({
              ...persona,
              selfHabits: "I prefer thinking aloud before settling on a view.",
              selfHabitsTriggerSource: "bot_self_habits" as const,
            }),
          ),
        ),
      );
      assert(evolved.kind === "prepared");
      assert.include(evolved.stablePrefix, "Self-identity and habits you maintain autonomously");
      assert.notInclude(evolved.stablePrefix, "Initial cognitive seed");
      assert.include(evolved.stablePrefix, "I prefer thinking aloud before settling on a view.");
    }),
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
    assert.notInclude(result.stablePrefix, "exodus_history_search");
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

it.effect("excludes source-less handoff bodies and records body-free evidence", () =>
  Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const result = yield* assemble({
      ...input,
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
    assert.equal(result.dynamicContext, "");
    assert.deepEqual(evidence.excludedMaterials, [
      {
        category: "handoff_summary",
        materialKey: "handoff_summary:0",
        reason: "unverified_handoff_source",
      },
    ]);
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
  }).pipe(Effect.provide(layer)),
);
