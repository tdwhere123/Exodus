import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { BotId } from "./ids.ts";
import { EXODUS_PERSONA_QUERY_METHODS, PersonaCurrentQuery, PersonaHistoryQuery } from "./rpc.ts";
import {
  EditAboutMeCommand,
  EditAboutMePayload,
  PERSONA_DOCUMENT_MAX_BYTES,
  PUBLIC_BASELINE_CONTENT,
  PUBLIC_BASELINE_REVISION,
  PersonaBotCommands,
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
  ReadPersonaDocumentsCommand,
  ReadPersonaDocumentsPayload,
  ReadPersonaHistoryCommand,
  ReadPersonaHistoryPayload,
  ResetPersonaDocumentCommand,
  ResetPersonaDocumentPayload,
  RevertPersonaDocumentCommand,
  RevertPersonaDocumentPayload,
  SeedSelfAgreementCommand,
  SeedSelfAgreementPayload,
  UpdateSelfAgreementCommand,
  UpdateSelfAgreementPayload,
  UpdateSelfHabitsCommand,
  UpdateSelfHabitsPayload,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
  PERSONA_SELF_WRITE_TOOL_DESCRIPTION,
  PERSONA_SELF_WRITE_TOOL_NAMES,
  isPersonaBearingBindingKind,
  isPersonaSelfWriteToolName,
  personaSelfWriteCeilingId,
  documentKindFromSelector,
  emptyPersonaDocument,
  ownerFromSelector,
  personaVersionRefsFromDocuments,
} from "./persona.ts";

const timestamp = "2026-03-04T00:00:00.000Z";
const decodeView = Schema.decodeUnknownSync(PersonaDocumentView);
const decodeWrite = Schema.decodeUnknownSync(PersonaDocumentWriteResult);
const decodeSelector = Schema.decodeUnknownSync(PersonaDocumentSelector);
const decodeEdit = Schema.decodeUnknownSync(EditAboutMePayload);
const decodeSeed = Schema.decodeUnknownSync(SeedSelfAgreementPayload);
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
  it("publishes a size cap and a product baseline under that cap", () => {
    expect(PERSONA_DOCUMENT_MAX_BYTES).toBe(65_536);
    expect(PUBLIC_BASELINE_REVISION).toBe(1);
    expect(new TextEncoder().encode(PUBLIC_BASELINE_CONTENT).byteLength).toBeLessThan(
      PERSONA_DOCUMENT_MAX_BYTES,
    );
    expect(PUBLIC_BASELINE_CONTENT.length).toBeGreaterThan(0);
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

  it("maps selectors onto owners and keeps user and bot command names stable", () => {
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
    expect(ReadPersonaDocumentsCommand).toBe("persona.read");
    expect(UpdateSelfAgreementCommand).toBe("persona.self_agreement.update");
    expect(EXODUS_PERSONA_QUERY_METHODS.current).toBe("exodus.persona.current");
    expect(PersonaCurrentQuery.method).toBe(EXODUS_PERSONA_QUERY_METHODS.current);
    expect(PersonaHistoryQuery.method).toBe(EXODUS_PERSONA_QUERY_METHODS.history);
    expect(UpdateSelfAgreementToolName).toBe("update_self_agreement");
    expect(UpdateSelfHabitsToolName).toBe("update_self_habits");
    expect(PERSONA_SELF_WRITE_TOOL_NAMES).toEqual(["update_self_agreement", "update_self_habits"]);
    expect(isPersonaSelfWriteToolName("update_self_habits")).toBe(true);
    expect(isPersonaBearingBindingKind("bot_main")).toBe(true);
    expect(isPersonaBearingBindingKind("ephemeral_worker")).toBe(false);
    expect(personaSelfWriteCeilingId("update_self_agreement")).toBe(
      "mcp__t3-code__update_self_agreement",
    );
    expect(PERSONA_SELF_WRITE_TOOL_DESCRIPTION).toContain("long-term behavior");
    expect(PERSONA_SELF_WRITE_TOOL_DESCRIPTION).toContain("this/that");
    expect(PERSONA_SELF_WRITE_TOOL_DESCRIPTION).toContain("only after the save succeeds");
    expect(PERSONA_SELF_WRITE_TOOL_DESCRIPTION).toContain("not this time");
  });

  it("rejects blank ids and non-user-editable public baseline payloads", () => {
    expectRoundTrip(EditAboutMePayload, {
      actor: { kind: "user" },
      expectedRevision: null,
      content: "I prefer terse answers.",
    });
    expect(() =>
      decodeEdit({ actor: { kind: "peer" }, expectedRevision: null, content: "" }),
    ).toThrow();
    expectRoundTrip(SeedSelfAgreementPayload, {
      actor: { kind: "system" },
      botId: "bot-1",
      content: "You are Orchid.",
    });
    expect(() => decodeSeed({ actor: { kind: "system" }, botId: " ", content: "x" })).toThrow();
    expect(decodeQuery({})).toEqual({});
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

  it("publishes user and bot command names and empty-document helpers", () => {
    expect(PersonaUserCommands).toEqual([
      EditAboutMeCommand,
      RevertPersonaDocumentCommand,
      ResetPersonaDocumentCommand,
      ReadPersonaDocumentsCommand,
      ReadPersonaHistoryCommand,
    ]);
    expect(PersonaBotCommands).toEqual([
      UpdateSelfAgreementCommand,
      UpdateSelfHabitsCommand,
      SeedSelfAgreementCommand,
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
    expectRoundTrip(ReadPersonaDocumentsPayload, { actor: { kind: "user" } });
    expectRoundTrip(ReadPersonaHistoryPayload, {
      actor: { kind: "user" },
      selector: { kind: "about_me" },
    });
    expectRoundTrip(RevertPersonaDocumentPayload, {
      actor: { kind: "user" },
      selector: { kind: "about_me" },
      expectedRevision: 1,
    });
    expectRoundTrip(ResetPersonaDocumentPayload, {
      actor: { kind: "user" },
      selector: { kind: "self_habits", botId: "bot-1" },
      expectedRevision: null,
    });
    expectRoundTrip(UpdateSelfAgreementPayload, {
      actor: { kind: "bot" },
      botId: "bot-1",
      expectedRevision: 1,
      change: "Keep replies short.",
    });
    expectRoundTrip(UpdateSelfHabitsPayload, {
      actor: { kind: "bot" },
      botId: "bot-1",
      expectedRevision: null,
      change: "Ask before long edits.",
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
