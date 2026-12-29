// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact at registration.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { readCurrentMainBindingInTx } from "../../../src/conversation/main/mainStore.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../../../src/execution/sessions/ProviderSessionManager.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { mainToolAdapters, mainToolsPrincipal, startMainTools } from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const organize = Effect.fn("MainMatterTest.organize")(function* (id: string) {
  return yield* changeMatter(mainToolsPrincipal, {
    action: "organize",
    requestId: RequestId.make(id),
    draft: {
      text: {
        title: id,
        goal: "Private owner goal",
        decisions: "Private decision",
        progress: "Private notes",
        next: "Private next step",
        questions: [],
      },
      sources: [],
      documentIds: [],
    },
  });
});

it.live("resumes only A's history after switching to B and closing A's Pi session", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const manager = yield* ProviderSessionManagerV2;
      const projections = yield* ProjectionStoreV2;
      const {
        bot: { botId },
      } = yield* (yield* BotService).createBot({
        name: "Maple",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      const sessionsBefore = pi.launches.length;
      for (let index = 0; index < 100; index++) {
        yield* organize(`idle-matter-${index}`);
      }
      expect(pi.launches).toHaveLength(sessionsBefore);
      expect(pi.endpoint.requestCount).toBe(0);
      const a = yield* organize("owner-matter-amber");
      const b = yield* organize("owner-matter-birch");
      pi.endpoint.enqueue(
        { chunks: [{ text: "AMBER-REPLY" }] },
        { chunks: [{ text: "BIRCH-REPLY" }] },
        { chunks: [{ text: "Back in amber." }] },
      );
      const first = yield* send("start-amber", {
        botId,
        matterId: a.matterId,
        text: "AMBER-QUESTION",
      });
      const currentA = yield* readCurrentMainBindingInTx(first.conversationId);
      assert.isDefined(currentA);
      const projection = yield* projections.getThreadProjection(first.threadId);
      const session = projection.providerThreads.find(
        ({ id }) => id === projection.thread.activeProviderThreadId,
      )?.providerSessionId;
      assert.isNotNull(session);
      assert.isDefined(session);
      const second = yield* send(
        "switch-birch",
        { botId, matterId: b.matterId, text: "BIRCH-QUESTION" },
        currentA.pointerVersion,
      );
      expect(second.bindingId).not.toBe(first.bindingId);
      expect(second.conversationId).toBe(first.conversationId);
      expect(second.requests).toHaveLength(1);
      expect(second.requests[0]!.rawBody).not.toContain("AMBER-");
      expect(yield* manager.isLive(session)).toBe(true);
      yield* manager.close(session);
      expect(yield* manager.isLive(session)).toBe(false);
      const currentB = yield* readCurrentMainBindingInTx(first.conversationId);
      assert.isDefined(currentB);
      expect(currentB.cwd).toBe(currentA.cwd);
      const resumed = yield* send(
        "return-amber",
        { botId, matterId: a.matterId, text: "Continue the earlier answer." },
        currentB.pointerVersion,
      );
      expect(resumed).toMatchObject({
        bindingId: first.bindingId,
        threadId: first.threadId,
        bindingCreated: false,
      });
      expect(resumed.requests).toHaveLength(1);
      const body = resumed.requests[0]!.rawBody;
      expect(body).toContain("AMBER-QUESTION");
      expect(body).toContain("AMBER-REPLY");
      expect(body).not.toContain("BIRCH-");
      expect(pi.endpoint.requestCount).toBe(3);
      for (const request of pi.endpoint.requests) {
        expect(request.rawBody).not.toContain("idle-matter-");
        expect(request.rawBody).not.toContain("Private owner goal");
        expect(request.rawBody).not.toContain("Private notes");
      }
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);
