import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { BotId } from "../../../src/protocol/identity/ids.ts";
import {
  ExodusRpcGroup,
  EXODUS_PERSONA_QUERY_METHODS,
} from "../../../src/protocol/rpc/exodusRpc.ts";
import {
  BOT_COGNITIVE_SEEDS,
  selectCognitiveSeedByIndex,
} from "../../../src/bot/persona/cognitiveSeeds.ts";
import {
  EditAboutMeCommand,
  EditAboutMePayload,
  PERSONA_DOCUMENT_MAX_BYTES,
  PUBLIC_BASELINE_CONTENT,
  PUBLIC_BASELINE_REVISION,
  PersonaBotDocuments,
  PersonaCurrentQueryRequest,
  PersonaCurrentQueryResponse,
  PersonaDocumentSelector,
  PersonaDocumentTooLargeError,
  PersonaDocumentView,
  PersonaGcReport,
  PersonaHistoryEntry,
  PersonaHistoryQueryRequest,
  PersonaHistoryQueryResponse,
  PersonaIntegrityError,
  PersonaKindNotWritableError,
  PersonaUserCommands,
  PersonaDocumentWriteResult,
  ResetPersonaDocumentCommand,
  ResetPersonaDocumentPayload,
  RevertPersonaDocumentCommand,
  RevertPersonaDocumentPayload,
  SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION,
  SELF_HABITS_WRITE_TOOL_DESCRIPTION,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
  PERSONA_SELF_WRITE_TOOL_NAMES,
  isPersonaBearingBindingKind,
  isPersonaSelfWriteToolName,
  personaSelfWriteCeilingId,
  documentKindFromSelector,
  emptyPersonaDocument,
  ownerFromSelector,
  personaVersionRefsFromDocuments,
} from "../../../src/bot/persona/persona.ts";

const timestamp = "2026-03-04T00:00:00.000Z";
const decodeView = Schema.decodeUnknownSync(PersonaDocumentView);
const decodeWrite = Schema.decodeUnknownSync(PersonaDocumentWriteResult);
const decodeSelector = Schema.decodeUnknownSync(PersonaDocumentSelector);
const decodeEdit = Schema.decodeUnknownSync(EditAboutMePayload);
const decodeHistory = Schema.decodeUnknownSync(PersonaHistoryEntry);
const decodeBotDocuments = Schema.decodeUnknownSync(PersonaBotDocuments);
const decodeQuery = Schema.decodeUnknownSync(PersonaCurrentQueryRequest);
const decodeIntegrity = Schema.decodeSync(PersonaIntegrityError);
const encodeIntegrity = Schema.encodeSync(PersonaIntegrityError);
const decodeTooLarge = Schema.decodeSync(PersonaDocumentTooLargeError);
const decodeNotWritable = Schema.decodeSync(PersonaKindNotWritableError);

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

const emptyAboutMe = {
  selector: { kind: "about_me" },
  revision: null,
  content: "",
  digest: null,
  byteLength: 0,
  charLength: 0,
  updatedAt: null,
  triggerSource: null,
  sourceRef: null,
  previousRevision: null,
  integrity: "ok",
} as const;

describe("persona contracts", () => {
  it("publishes a size cap, minimal product baseline, and open-ended cognitive seed pool", () => {
    expect(PERSONA_DOCUMENT_MAX_BYTES).toBe(65_536);
    expect(PUBLIC_BASELINE_REVISION).toBe(2);
    expect(new TextEncoder().encode(PUBLIC_BASELINE_CONTENT).byteLength).toBeLessThan(
      PERSONA_DOCUMENT_MAX_BYTES,
    );
    expect(PUBLIC_BASELINE_CONTENT.length).toBeGreaterThan(0);
    expect(PUBLIC_BASELINE_CONTENT).not.toContain("Stay in character");

    expect(BOT_COGNITIVE_SEEDS.length).toBeGreaterThanOrEqual(16);
    for (const seed of BOT_COGNITIVE_SEEDS) {
      expect(seed.trim().length).toBeGreaterThan(0);
      expect(seed.length).toBeLessThan(96);
      expect(seed).not.toMatch(/^(You are|Act as|Always|Never)\b/i);
    }
    expect(selectCognitiveSeedByIndex(0)).toBe(BOT_COGNITIVE_SEEDS[0]);
    expect(selectCognitiveSeedByIndex(BOT_COGNITIVE_SEEDS.length)).toBe(BOT_COGNITIVE_SEEDS[0]);
    expect(selectCognitiveSeedByIndex(-1)).toBe(BOT_COGNITIVE_SEEDS.at(-1));
  });

  it("round-trips document views, history, write results, and selectors", () => {
    expectRoundTrip(PersonaDocumentView, emptyAboutMe);
    const written = {
      selector: { kind: "self_agreement", botId: "bot-1" },
      revision: 2,
      content: "Keep replies short.",
      digest: "a".repeat(64),
      byteLength: 19,
      charLength: 19,
      updatedAt: timestamp,
      triggerSource: "bot_self_agreement",
      sourceRef: "source-1",
      previousRevision: 1,
      integrity: "ok",
    } as const;
    expectRoundTrip(PersonaDocumentView, written);
    expect(() => decodeView({ ...emptyAboutMe, integrity: "tampered" })).toThrow();
    expect(() => decodeView({ ...written, revision: 0 })).toThrow();

    expectRoundTrip(PersonaHistoryEntry, {
      revision: 1,
      createdAt: timestamp,
      triggerSource: "seed",
      sourceRef: null,
      previousRevision: null,
      digest: "b".repeat(64),
      byteLength: 4,
      charLength: 4,
      content: "seed",
    });
    expect(() => decodeHistory({ triggerSource: "product_release" })).toThrow();

    expectRoundTrip(PersonaDocumentWriteResult, { kind: "committed", document: written });
    expectRoundTrip(PersonaDocumentWriteResult, {
      kind: "conflict",
      expectedRevision: 1,
      latest: written,
    });
    expect(() => decodeWrite({ kind: "conflict", expectedRevision: 1 })).toThrow();
    expect(decodeSelector({ kind: "public_baseline" })).toEqual({ kind: "public_baseline" });
    expect(() => decodeSelector({ kind: "self_habits" })).toThrow();
  });

  it("maps selectors onto owners and keeps user command and bot tool names stable", () => {
    expect(ownerFromSelector({ kind: "public_baseline" })).toEqual({ kind: "product" });
    expect(ownerFromSelector({ kind: "about_me" })).toEqual({ kind: "user" });
    expect(ownerFromSelector({ kind: "self_habits", botId: BotId.make("bot-1") })).toEqual({
      kind: "bot",
      botId: BotId.make("bot-1"),
    });
    expect(documentKindFromSelector({ kind: "self_agreement", botId: BotId.make("bot-1") })).toBe(
      "self_agreement",
    );
    expect(EditAboutMeCommand).toBe("persona.about_me.edit");
    expect(RevertPersonaDocumentCommand).toBe("persona.revert");
    expect(ResetPersonaDocumentCommand).toBe("persona.reset");
    expect(EXODUS_PERSONA_QUERY_METHODS.current).toBe("exodus.persona.current");
    expect(ExodusRpcGroup.requests.has(EXODUS_PERSONA_QUERY_METHODS.current)).toBe(true);
    expect(ExodusRpcGroup.requests.has(EXODUS_PERSONA_QUERY_METHODS.history)).toBe(true);
    expect(UpdateSelfAgreementToolName).toBe("update_self_agreement");
    expect(UpdateSelfHabitsToolName).toBe("update_self_habits");
    expect(PERSONA_SELF_WRITE_TOOL_NAMES).toEqual(["update_self_agreement", "update_self_habits"]);
    expect(isPersonaSelfWriteToolName("update_self_habits")).toBe(true);
    expect(isPersonaBearingBindingKind("bot_main")).toBe(true);
    expect(isPersonaBearingBindingKind("ephemeral_worker")).toBe(false);
    expect(personaSelfWriteCeilingId("update_self_agreement")).toBe(
      "mcp__exodus__update_self_agreement",
    );
    expect(SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION).toContain("long-term agreements");
    expect(SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION).toContain("this/that");
    expect(SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION).toContain("after the write succeeds");
    expect(SELF_AGREEMENT_WRITE_TOOL_DESCRIPTION).toContain("not this time");
    expect(SELF_HABITS_WRITE_TOOL_DESCRIPTION).toContain("self-identity");
    expect(SELF_HABITS_WRITE_TOOL_DESCRIPTION).toContain("without needing consistency");
    expect(SELF_HABITS_WRITE_TOOL_DESCRIPTION).toContain("after the write succeeds");
  });

  it("requires a current query selector or Bot and accepts actor-free edits", () => {
    expectRoundTrip(EditAboutMePayload, {
      expectedRevision: null,
      content: "I prefer terse answers.",
    });
    expectRoundTrip(EditAboutMePayload, {
      expectedRevision: null,
      content: "",
    });
    expect(() =>
      decodeEdit({ actor: { kind: "bot" }, expectedRevision: null, content: "" }),
    ).toThrow();
    expect(() => decodeQuery({})).toThrow();
    expect(() => decodeQuery({ botId: " " })).toThrow();
    expectRoundTrip(PersonaBotDocuments, {
      publicBaseline: { ...emptyAboutMe, selector: { kind: "public_baseline" } },
      aboutMe: emptyAboutMe,
      selfAgreement: {
        ...emptyAboutMe,
        selector: { kind: "self_agreement", botId: "bot-1" },
      },
      selfHabits: {
        ...emptyAboutMe,
        selector: { kind: "self_habits", botId: "bot-1" },
      },
    });
    expect(() => decodeBotDocuments({ aboutMe: emptyAboutMe })).toThrow();
  });

  it("round-trips integrity, size, and writability errors without embedding file bytes", () => {
    const integrity = {
      _tag: "PersonaIntegrityError",
      anomaly: "tampered",
      documentKind: "about_me",
      revision: 3,
    } as const;
    expect(encodeIntegrity(decodeIntegrity(integrity))).toEqual(integrity);
    expect(decodeIntegrity(integrity).message).toContain("tampered");
    expect(
      decodeTooLarge({ _tag: "PersonaDocumentTooLargeError", byteLength: 70_000, maxBytes: 65_536 })
        .message,
    ).toContain("65536");
    expect(
      decodeNotWritable({
        _tag: "PersonaKindNotWritableError",
        documentKind: "public_baseline",
        operation: "edit",
      }).message,
    ).toContain("public_baseline");
  });

  it("publishes user command names and empty-document helpers", () => {
    expect(PersonaUserCommands).toEqual([
      EditAboutMeCommand,
      RevertPersonaDocumentCommand,
      ResetPersonaDocumentCommand,
    ]);
    expect(emptyPersonaDocument({ kind: "about_me" })).toEqual(emptyAboutMe);
    const documents = decodeBotDocuments({
      publicBaseline: { ...emptyAboutMe, selector: { kind: "public_baseline" } },
      aboutMe: emptyAboutMe,
      selfAgreement: { ...emptyAboutMe, selector: { kind: "self_agreement", botId: "bot-1" } },
      selfHabits: { ...emptyAboutMe, selector: { kind: "self_habits", botId: "bot-1" } },
    });
    expect(personaVersionRefsFromDocuments(documents)).toEqual({
      publicBaselineVersion: null,
      aboutMeVersion: null,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    });
    expectRoundTrip(RevertPersonaDocumentPayload, {
      selector: { kind: "about_me" },
      expectedRevision: 1,
    });
    expectRoundTrip(ResetPersonaDocumentPayload, {
      selector: { kind: "self_habits", botId: "bot-1" },
      expectedRevision: null,
    });
    expectRoundTrip(PersonaGcReport, { removed: 0 });
    expectRoundTrip(PersonaHistoryQueryRequest, { selector: { kind: "about_me" } });
    expectRoundTrip(PersonaHistoryQueryResponse, {
      selector: { kind: "about_me" },
      entries: [],
    });
    expectRoundTrip(PersonaCurrentQueryResponse, emptyAboutMe);
  });
});
