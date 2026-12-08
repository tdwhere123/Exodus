// @effect-diagnostics nodeBuiltinImport:off - suite registration checks the pinned executable.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { MessageId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import { readContextEvidence } from "../../../src/execution/context/contextEvidence.ts";
import {
  mainMessageSourceId,
  publishMainUserMessage,
} from "../../../src/source/reader/mainMessageSources.ts";
import {
  grantProject,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { fixture, launch, layer } from "./piGuardedSession.testkit.ts";
import { requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live.each(["different project", "older digest"] as const)(
  "does not attach current user authority for a source with %s",
  (reason) =>
    Effect.gen(function* () {
      const pi = yield* fixture([{ chunks: [{ text: "Acknowledged." }] }]);
      if (reason === "different project") {
        expect(
          (yield* grantProject("grant-other-readable-project", { projectId: projectB })).outcome
            .kind,
        ).toBe("success");
      }
      const session = yield* launch(pi);
      const messageId = MessageId.make(`${session.runId}-message`);
      const text = "Current request after editing";
      yield* publishMainUserMessage({
        botId: mainCaller.botId,
        projectId: reason === "different project" ? projectB : projectA,
        threadId: mainCaller.threadId,
        messageId,
        text: reason === "older digest" ? "Original request before editing" : text,
        createdAt: "2026-11-20T00:00:00.000Z",
      });
      yield* session.start(text);
      expect(yield* session.settle).toMatchObject({ type: "turn.terminal", status: "completed" });
      expect(pi.harness.endpoint.requests).toHaveLength(1);
      const modelBody = JSON.stringify(pi.harness.endpoint.requests[0]?.body);
      expect(modelBody).toContain(text);
      expect(modelBody).not.toContain(mainMessageSourceId(messageId));
      expect(modelBody).not.toContain("Original request before editing");
      const [evidence] = yield* readContextEvidence(session.runId);
      expect(evidence?.selectedSources).toEqual([]);
    }).pipe(Effect.provide(layer)),
);

it.live("does not send a current project source after its grant is revoked", () =>
  Effect.gen(function* () {
    const pi = yield* fixture([]);
    const session = yield* launch(pi);
    const messageId = MessageId.make(`${session.runId}-message`);
    const text = "Project request blocked before delivery";
    yield* publishMainUserMessage({
      botId: mainCaller.botId,
      projectId: projectA,
      threadId: mainCaller.threadId,
      messageId,
      text,
      createdAt: "2026-11-20T00:00:00.000Z",
    });
    expect((yield* revokeProject("revoke-current-source-project")).outcome.kind).toBe("success");

    const failure = yield* session.start(text).pipe(Effect.flip);
    expect(failure).toMatchObject({ _tag: "ProviderAdapterTurnStartError" });
    expect(pi.harness.endpoint.requestCount).toBe(0);
    expect(yield* readContextEvidence(session.runId)).toMatchObject([
      { status: "rejected", selectedSources: [] },
    ]);
  }).pipe(Effect.provide(layer)),
);
