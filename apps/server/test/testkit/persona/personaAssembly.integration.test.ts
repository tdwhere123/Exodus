// @effect-diagnostics nodeBuiltinImport:off - suite registration needs the pinned Pi artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  PERSONA_DOCUMENT_MAX_BYTES,
  PUBLIC_BASELINE_CONTENT,
  type PersonaDocumentWriteResult,
} from "@exodus/contracts/bot";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  persistProjectSource,
  projectSource,
} from "../../execution/context/ContextAssembler.testkit.ts";
import { assembleExodusTurn } from "../../../src/execution/context/turnContext.ts";
import {
  botId,
  grantProject,
  insertSource,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { fixture, launch } from "../pi/piGuardedSession.testkit.ts";
import { piTestServices, requirePinnedPiExecutable } from "../pi/piTestHarness.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const layer = Layer.merge(piTestServices, personaRuntimeLayer);
const aboutMe = "USER_ABOUT_ME_MARKER_f4c1";
const agreement = "SELF_AGREEMENT_MARKER_a91b";
const habits = "SELF_HABITS_MARKER_c3e2";
const kept = "KEEP_SOURCE_ONCE";
const dropped = "DROP_DUPLICATE_SOURCE";
const revoked = "REVOKED_PROJECT_TEXT";
const huge = `HUGE_DYNAMIC_MATERIAL_${"z".repeat(8_000)}`;
const budget = {
  totalBudget: 4_000,
  reservedOutputBudget: 200,
  maxPersonaDocumentChars: PERSONA_DOCUMENT_MAX_BYTES,
  maxStableSectionBudget: 8_000,
} as const;

const committed = (result: PersonaDocumentWriteResult) => {
  expect(result.kind).toBe("committed");
  if (result.kind !== "committed") throw new Error("expected commit");
  return result.document;
};

const contentText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => contentText(part)).join("");
  }
  if (typeof content === "object" && content !== null && "text" in content) {
    return String((content as { text: unknown }).text);
  }
  return "";
};

const systemText = (body: unknown) => {
  const messages =
    (body as { messages?: Array<{ role?: string; content?: unknown }> })?.messages ?? [];
  return messages
    .filter((message) => message.role === "system")
    .map((message) => contentText(message.content))
    .join("\n");
};

const payloadText = (body: unknown) => JSON.stringify(body ?? {});
const sectionOrder = (text: string) =>
  [...text.matchAll(/^## (.+)$/gm)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
const stableSlice = (text: string) => {
  const start = text.indexOf("## identity_and_scene");
  const cap = text.indexOf("## capabilities");
  expect(start).toBeGreaterThanOrEqual(0);
  expect(cap).toBeGreaterThan(start);
  const fromCap = text.slice(cap);
  const blank = fromCap.indexOf("\n\n");
  return text.slice(start, blank === -1 ? undefined : cap + blank);
};

const seedPersona = Effect.fn("PersonaAssembly.seed")(function* () {
  const documents = yield* PersonaDocuments;
  committed(yield* documents.editAboutMe({ expectedRevision: null, content: aboutMe }));
  committed(
    yield* documents.updateSelfAgreement({
      botId,
      expectedRevision: null,
      change: agreement,
    }),
  );
  committed(yield* documents.updateSelfHabits({ botId, expectedRevision: null, change: habits }));
});

it.live("sends stable persona sections in order and unchanged across two Pi turns", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([
      { chunks: [{ text: "First prefix" }] },
      { chunks: [{ text: "Second prefix" }] },
    ]);
    yield* seedPersona();
    const first = yield* launch(pi, { ordinal: 1 });
    yield* first.start("First stable turn");
    expect(yield* first.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    const second = yield* launch(pi, { ordinal: 2 });
    yield* second.start("Second stable turn");
    expect(yield* second.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(pi.harness.endpoint.requests).toHaveLength(2);
    const texts = pi.harness.endpoint.requests.map((request) => systemText(request.body));
    const payload = pi.harness.endpoint.requests.map((request) => payloadText(request.body));
    for (const [index, text] of texts.entries()) {
      const order = sectionOrder(text).filter((section) =>
        [
          "identity_and_scene",
          "public_baseline",
          "about_me",
          "self_agreement",
          "self_habits",
          "capabilities",
        ].includes(section),
      );
      expect(order).toEqual([
        "identity_and_scene",
        "public_baseline",
        "about_me",
        "self_agreement",
        "self_habits",
        "capabilities",
      ]);
      expect(text).toContain(PUBLIC_BASELINE_CONTENT);
      expect(text).not.toContain("Stay in character");
      expect(text).not.toContain("coding agent harness");
      expect(text).not.toContain("Ordinary coding tasks");
      expect(text).not.toContain("pull_request_linking");
      expect(text).toContain(aboutMe);
      expect(text).toContain(agreement);
      expect(text).toContain(habits);
      expect(payload[index]).toContain(aboutMe);
      expect(payload[index]).toContain(agreement);
      expect(payload[index]).toContain(habits);
    }
    expect(stableSlice(texts[0]!)).toBe(stableSlice(texts[1]!));
  }).pipe(Effect.provide(layer)),
);

it.live("trims over-budget dynamic context without truncating persona", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([{ chunks: [{ text: "Trimmed" }] }]);
    yield* seedPersona();
    const keepSource = projectSource("keep-once");
    const revokedSource = projectSource("revoked-project", projectB);
    yield* insertSource({
      sourceId: keepSource.sourceId,
      ownerKind: "project",
      ownerId: projectA,
      nativeKind: "project_file",
      scopeId: projectA,
      nativeId: "keep.md",
    });
    yield* insertSource({
      sourceId: revokedSource.sourceId,
      ownerKind: "project",
      ownerId: projectB,
      nativeKind: "project_file",
      scopeId: projectB,
      nativeId: "revoked.md",
    });
    yield* grantProject("grant-dynamic-b", { projectId: projectB });
    const hugeSource = projectSource("huge");
    yield* persistProjectSource(hugeSource);
    const references = [
      { category: "explicit_reference" as const, source: hugeSource, text: huge },
      { category: "explicit_reference" as const, source: keepSource, text: kept },
      { category: "explicit_reference" as const, source: keepSource, text: dropped },
      { category: "explicit_reference" as const, source: revokedSource, text: revoked },
    ];
    const session = yield* launch(pi, { references, budget });
    yield* revokeProject("revoke-dynamic-b", { projectId: projectB });
    const documents = yield* PersonaDocuments;
    const refs = yield* documents.resolveVersionRefs(botId);
    const prepared = yield* assembleExodusTurn({
      caller: mainCaller,
      personaVersionRefs: refs,
      allowedToolIds: [],
      current: { author: { kind: "user" }, text: "Assemble the next reply." },
      references,
      budget,
    });
    expect(prepared.kind).toBe("prepared");
    expect(
      prepared.evidence.excludedMaterials.some((item) => item.reason === "budget_exceeded"),
    ).toBe(true);
    expect(
      prepared.evidence.excludedMaterials.some((item) => item.reason === "duplicate_source"),
    ).toBe(true);
    expect(
      prepared.evidence.excludedMaterials.some(
        (item) =>
          item.reason === "project_grant_missing" ||
          item.reason === "project_grant_revoked" ||
          item.reason === "binding_invalidated",
      ),
    ).toBe(true);
    yield* session.start("Assemble the next reply.");
    expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
    const text = systemText(pi.harness.endpoint.requests[0]?.body);
    const payload = payloadText(pi.harness.endpoint.requests[0]?.body);
    expect(payload.indexOf("## capabilities")).toBeLessThan(
      payload.indexOf("## explicit_reference"),
    );
    expect(payload.indexOf("## explicit_reference")).toBeLessThan(
      payload.indexOf("## current_request"),
    );
    expect(text).toContain(PUBLIC_BASELINE_CONTENT);
    expect(text).toContain(aboutMe);
    expect(text).toContain(agreement);
    expect(text).toContain(habits);
    expect(payload).toContain(aboutMe);
    expect(payload).toContain(kept);
    expect(payload).not.toContain(huge);
    expect(payload).not.toContain(dropped);
    expect(payload).not.toContain(revoked);
  }).pipe(Effect.provide(layer)),
);
