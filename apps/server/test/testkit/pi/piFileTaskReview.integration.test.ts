// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify pinned Pi executable for this fixture.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import { SegmentSwitchProjectCommand } from "@exodus/contracts/conversation";
import { CommandId, ProjectId, RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { declaredMainTools, mainToolReply } from "../model/installedMainTools.ts";
import { mainToolAdapters, mainToolsPrincipal, startMainTools } from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live("freezes a restricted human task and leaves originals untouched through real Pi", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const dispatch = yield* makeCommandDispatch(mainToolsPrincipal);
      const main = yield* MainService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(pi.cwd);
      const { bot } = yield* (yield* BotService).createBot({
        name: "Review fixture",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      const projectId = ProjectId.make("project-file-review-pi");
      yield* (yield* ProjectService).create({
        commandId: CommandId.make("register-file-review-pi"),
        projectId,
        title: "Review fixture",
        workspaceRoot: root,
      });
      expect(
        (yield* grantProject("grant-file-review-pi", {
          botId: bot.botId,
          projectId,
          access: "work",
        })).outcome.kind,
      ).toBe("success");
      const target = path.join(root, "note.txt");
      yield* fs.writeFileString(target, "review this text\n");
      pi.endpoint.enqueue({ chunks: [{ text: "Ready." }] });
      yield* send("initialize-file-review", { botId: bot.botId, text: "Initialize" });
      const beforeSwitch = (yield* main.getState(bot.botId))?.binding;
      assert(beforeSwitch);
      const switched = yield* dispatch({
        command: SegmentSwitchProjectCommand,
        requestId: RequestId.make("switch-file-review-pi"),
        expectedVersion: beforeSwitch.version,
        payload: { botId: bot.botId, projectId },
      });
      expect(switched.outcome.kind).toBe("success");
      const selected = (yield* main.getState(bot.botId))?.binding;
      assert(selected?.projectId === projectId);
      // This is ordinary, user-provided advice in the same project conversation,
      // not a newly dispatched Worker or an injected native transcript.
      const suggestion = "A suggestion: use a warm maple greeting.";
      const acknowledged = "Noted the proposed wording: Welcome, maple morning.";
      pi.endpoint.enqueue({ chunks: [{ text: acknowledged }] });
      const prior = yield* send(
        "discuss-file-review",
        { botId: bot.botId, text: suggestion },
        selected.version,
      );
      expect(prior.snapshot.fileTaskReview).toBeUndefined();
      expect(JSON.stringify(prior.requests[0]!.body)).toContain(suggestion);
      const projections = yield* ProjectionStoreV2;
      const priorProjection = yield* projections.getThreadProjection(prior.threadId);
      const priorRun = priorProjection.runs.find(
        ({ userMessageId }) => userMessageId === prior.messageId,
      );
      const priorNativeId = priorProjection.providerThreads.find(
        ({ id }) => id === priorRun?.providerThreadId,
      )?.nativeThreadRef?.nativeId;
      assert(priorNativeId);
      const reviewBinding = (yield* main.getState(bot.botId))?.binding;
      assert(reviewBinding?.bindingId === prior.bindingId);
      expect(reviewBinding.projectId).toBe(projectId);
      expect(yield* fs.readFileString(target)).toBe("review this text\n");

      pi.endpoint.enqueue(
        mainToolReply("read-review-fixture", "read", { path: target }),
        mainToolReply("review-must-not-write", "write", {
          path: target,
          content: "unexpected change\n",
        }),
        { chunks: [{ text: "Prepared for review." }] },
      );
      const turn = yield* send(
        "review-file",
        {
          botId: bot.botId,
          text: "Prepare file edits for human review.",
          fileTaskReview: true,
        },
        reviewBinding.version,
      );
      expect(turn.threadId).toBe(prior.threadId);
      expect(turn.bindingId).toBe(prior.bindingId);
      expect(turn.bindingGeneration).toBe(prior.bindingGeneration);
      const reviewProjection = yield* projections.getThreadProjection(turn.threadId);
      const reviewRun = reviewProjection.runs.find(
        ({ userMessageId }) => userMessageId === turn.messageId,
      );
      expect(
        reviewProjection.providerThreads.find(({ id }) => id === reviewRun?.providerThreadId)
          ?.nativeThreadRef?.nativeId,
      ).toBe(priorNativeId);
      // The actual provider request must contain both earlier visible messages.
      // Neither witness was repeated in the marked request text.
      const reviewRequest = JSON.stringify(turn.requests[0]!.body);
      expect(reviewRequest).toContain(suggestion);
      expect(reviewRequest).toContain(acknowledged);
      expect(turn.snapshot.fileTaskReview).toBeDefined();
      expect(turn.snapshot.allowedSkillIds).toEqual([]);
      expect(declaredMainTools(turn.requests[0]!.body)).toContain("read");
      for (const name of ["write", "edit", "bash", "mcp__exodus__exodus_start_worker"]) {
        expect(declaredMainTools(turn.requests[0]!.body)).not.toContain(name);
      }
      expect(yield* fs.readFileString(target)).toBe("review this text\n");
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);
