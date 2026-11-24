import {
  EditAboutMeCommand,
  ReadPersonaDocumentsCommand,
  RequestId,
  ResetPersonaDocumentCommand,
  SeedSelfAgreementCommand,
  UpdateSelfHabitsCommand,
  type CommandEnvelope,
} from "@t3tools/contracts/exodus";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { makePersonaCommandHandlers } from "./PersonaCommands.ts";
import { layer } from "./Persona.testkit.ts";
import * as PersonaDocuments from "./PersonaDocuments.ts";
import * as Persona from "./index.ts";

const envelope = (command: string, payload: CommandEnvelope["payload"]): CommandEnvelope => ({
  requestId: RequestId.make(`request:${command}`),
  expectedVersion: null,
  command,
  payload,
});

describe("persona command handlers", () => {
  it.effect("edits about_me for a user and rejects a bot actor", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const handlers = Persona.makePersonaCommandHandlers(documents);
      expect(handlers.get(EditAboutMeCommand)).toBeDefined();
      const write = handlers.get(EditAboutMeCommand)!;
      const allowed = yield* write(
        envelope(EditAboutMeCommand, {
          actor: { kind: "user" },
          expectedRevision: null,
          content: "I keep notes short.",
        }),
      );
      expect(allowed.changes).toEqual([]);
      expect(allowed.value).toMatchObject({
        kind: "committed",
        document: { content: "I keep notes short." },
      });
      const denied = yield* Effect.result(
        write(
          envelope(EditAboutMeCommand, {
            actor: { kind: "bot" },
            expectedRevision: 1,
            content: "nope",
          }),
        ),
      );
      expect(Result.isFailure(denied)).toBe(true);
      if (Result.isFailure(denied)) expect(denied.failure).toEqual({ _tag: "permission_denied" });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("maps a public baseline reset to permission_denied and seeds for system", () =>
    Effect.gen(function* () {
      const documents = yield* PersonaDocuments.PersonaDocuments;
      const handlers = makePersonaCommandHandlers(documents);
      const reset = yield* Effect.result(
        handlers.get(ResetPersonaDocumentCommand)!(
          envelope(ResetPersonaDocumentCommand, {
            actor: { kind: "user" },
            selector: { kind: "public_baseline" },
            expectedRevision: 1,
          }),
        ),
      );
      expect(Result.isFailure(reset)).toBe(true);
      if (Result.isFailure(reset)) expect(reset.failure).toEqual({ _tag: "permission_denied" });
      const seeded = yield* handlers.get(SeedSelfAgreementCommand)!(
        envelope(SeedSelfAgreementCommand, {
          actor: { kind: "system" },
          botId: "bot-orchid",
          content: "You are Orchid.",
        }),
      );
      expect(seeded.value).toMatchObject({
        kind: "committed",
        document: { content: "You are Orchid.", triggerSource: "seed" },
      });
      const habits = yield* handlers.get(UpdateSelfHabitsCommand)!(
        envelope(UpdateSelfHabitsCommand, {
          actor: { kind: "bot" },
          botId: "bot-orchid",
          expectedRevision: null,
          change: "Ask before long edits.",
        }),
      );
      expect(habits.value).toMatchObject({
        kind: "committed",
        document: { content: "Ask before long edits." },
      });
      const current = yield* handlers.get(ReadPersonaDocumentsCommand)!(
        envelope(ReadPersonaDocumentsCommand, {
          actor: { kind: "user" },
          botId: "bot-orchid",
        }),
      );
      expect(current.value).toMatchObject({
        selfAgreement: { content: "You are Orchid." },
        selfHabits: { content: "Ask before long edits." },
      });
    }).pipe(Effect.provide(layer)),
  );
});
