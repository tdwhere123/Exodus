import { describe, expect, it } from "@effect/vitest";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { BotId, CommandEnvelope, Revision } from "@t3tools/contracts/exodus";
import * as Schema from "effect/Schema";

import * as EnvironmentRegistry from "../../connection/registry.ts";
import { Persona } from "../index.ts";

const botId = BotId.make("bot-1");
const revision1 = Revision.make(1);
const revision2 = Revision.make(2);

const decodeEnvelope = Schema.decodeSync(CommandEnvelope);

describe("persona client helpers", () => {
  it("binds persona dispatch to the operate permission", () => {
    const dispatch = Persona.createPersonaDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only reads command metadata"),
        ),
      ),
    );
    const envelope = Persona.makeEditAboutMeEnvelope({
      requestId: "request-1",
      expectedRevision: null,
      content: "I prefer terse answers.",
    });
    expect(dispatch.requiredScopes(envelope)).toEqual([AuthOrchestrationOperateScope]);
    expect(decodeEnvelope(envelope)).toEqual(envelope);
    expect(envelope.command).toBe("persona.about_me.edit");
  });

  it("builds revert, reset, read, and history envelopes", () => {
    const revert = Persona.makeRevertPersonaEnvelope({
      requestId: "request-2",
      selector: { kind: "about_me" },
      expectedRevision: revision2,
      targetRevision: revision1,
    });
    expect(revert.command).toBe("persona.revert");
    expect(revert.payload).toMatchObject({
      actor: { kind: "user" },
      targetRevision: revision1,
    });
    const reset = Persona.makeResetPersonaEnvelope({
      requestId: "request-3",
      selector: { kind: "self_habits", botId },
      expectedRevision: revision1,
    });
    expect(reset.command).toBe("persona.reset");
    const read = Persona.makeReadPersonaEnvelope({
      requestId: "request-4",
      botId,
    });
    expect(read.command).toBe("persona.read");
    const history = Persona.makeReadPersonaHistoryEnvelope({
      requestId: "request-5",
      selector: { kind: "about_me" },
    });
    expect(history.command).toBe("persona.history");
    expect(Persona.personaCurrentQuery.method).toBe("exodus.persona.current");
    expect(Persona.personaHistoryQuery.request({ kind: "about_me" })).toEqual({
      selector: { kind: "about_me" },
    });
  });

  it("reads write results and empty documents", () => {
    const empty = Persona.emptyPersonaDocument({ kind: "about_me" });
    expect(empty.revision).toBeNull();
    expect(empty.content).toBe("");
    const committed = {
      kind: "committed" as const,
      document: { ...empty, revision: revision1, content: "hi", digest: "a".repeat(64) },
    };
    const conflict = {
      kind: "conflict" as const,
      expectedRevision: revision1,
      latest: committed.document,
    };
    expect(Persona.committedPersonaDocument(committed)?.content).toBe("hi");
    expect(Persona.isPersonaWriteConflict(conflict)).toBe(true);
    expect(Persona.isPersonaWriteConflict(committed)).toBe(false);
    const documents = {
      publicBaseline: Persona.emptyPersonaDocument({ kind: "public_baseline" }),
      aboutMe: committed.document,
      selfAgreement: Persona.emptyPersonaDocument({
        kind: "self_agreement",
        botId,
      }),
      selfHabits: Persona.emptyPersonaDocument({ kind: "self_habits", botId }),
    };
    expect(Persona.currentPersonaDocument(documents, "aboutMe").content).toBe("hi");
    expect(Persona.personaVersionRefsFromDocuments(documents)).toEqual({
      publicBaselineVersion: null,
      aboutMeVersion: revision1,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    });
  });
});
