// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned executable before opening an isolated host.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { ManageSkillPackageCommand, SetBotSkillEnabledCommand } from "@exodus/contracts/bot";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { managedSkillDigest } from "@exodus/shared/exodusSkills";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { ManagedSkillFileToolName } from "../../../src/access/tool-policy/toolExposurePolicy.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeMainSend = Schema.decodeUnknownEffect(MainSendResult);

it.live(
  "reads one approved reference in a projectless Pi Main without attaching sibling sources",
  () =>
    Effect.gen(function* () {
      const document =
        "---\nname: city-guide\ndescription: Read city information\n---\nUse references/guide.md.";
      const guide = { path: "references/guide.md", contents: "PRIVATE_CITY_GUIDE_TEXT" };
      const script = { path: "scripts/check.py", contents: "PRIVATE_CODE_ONLY" };
      const files = [guide, script];
      const digest = managedSkillDigest(document, files);
      const name = "mcp__exodus__" + ManagedSkillFileToolName;
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [
              {
                toolCalls: [
                  {
                    id: "list",
                    name: "tool_search",
                    arguments: { query: ManagedSkillFileToolName },
                  },
                ],
              },
            ],
          },
          {
            chunks: [
              { toolCalls: [{ id: "read", name, arguments: { digest, path: guide.path } }] },
            ],
          },
          { chunks: [{ text: "Guide consulted." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Planner",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const dispatch = yield* makeCommandDispatch(
          verifyHumanOperatePrincipal({
            sessionId: "skill-owner",
            subject: "owner",
            scopes: [
              AuthOrchestrationOperateScope,
              AuthOrchestrationReadScope,
              AuthSettingsWriteScope,
            ],
          }),
        );
        const install = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("install-skill"),
          expectedVersion: null,
          payload: { operation: "install", document, directory: { files, digest } },
        });
        if (
          install.command !== ManageSkillPackageCommand ||
          install.outcome.kind !== "success" ||
          !install.outcome.value
        )
          return yield* Effect.die("Skill installation failed");
        const { skillId } = install.outcome.value;
        const enable = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("enable-skill"),
          expectedVersion: EntityVersion.make(1),
          payload: { operation: "enable", skillId },
        });
        expect(enable.outcome.kind).toBe("success");
        const grant = yield* dispatch({
          command: SetBotSkillEnabledCommand,
          requestId: RequestId.make("grant-skill"),
          expectedVersion: null,
          payload: { botId: bot.botId, skillId, enabled: true },
        });
        expect(grant.outcome.kind).toBe("success");
        const { outcome } = yield* dispatch({
          command: MainSendCommand,
          requestId: RequestId.make("ask-guide"),
          expectedVersion: null,
          payload: { botId: bot.botId, text: "Use $city-guide for my trip." },
        });
        if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
        const { threadId, messageId, projectId } = yield* decodeMainSend(outcome.value);
        expect(projectId).toBeNull();
        const result = yield* (yield* EventSinkV2)
          .stream({ bounded: true, threadId, afterSequence: 0 })
          .pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.created" || event.type === "run.updated") &&
                event.payload.userMessageId === messageId &&
                ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status),
            ),
            Stream.runHead,
            Effect.timeout("30 seconds"),
          );
        const { event } = Option.getOrThrow(result);
        if (event.type !== "run.created" && event.type !== "run.updated")
          throw new Error("Missing Run");
        expect(event.payload.status).toBe("completed");
        const requests = pi.endpoint.requests;
        expect(requests).toHaveLength(3);
        expect(requests[0]!.rawBody).toContain(digest);
        expect(requests[0]!.rawBody).toContain(guide.path);
        expect(requests[0]!.rawBody).not.toContain(guide.contents);
        expect(requests[1]!.rawBody).toContain(name);
        expect(requests[1]!.rawBody).not.toContain(guide.contents);
        expect(requests[2]!.rawBody).toContain(guide.contents);
        for (const request of requests) expect(request.rawBody).not.toContain(script.contents);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
