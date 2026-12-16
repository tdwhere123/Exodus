// @effect-diagnostics nodeBuiltinImport:off -- Explicit real Pi artifact fixture and pinned executable.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { ManageSkillPackageCommand, SetBotSkillEnabledCommand } from "@exodus/contracts/bot";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { reviewedPiPackage, managedSkillDigest } from "@exodus/shared/exodusSkills";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { readManagedSkillPackages } from "../../../src/host/settings/managedSkillPackages.ts";
import { layerReaderDatabase } from "../sqlite/SqliteRouting.ts";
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

const packageRoot = NodeProcess.env.EXODUS_TEST_DO_IT_PI;
// External artifact is opt-in. CI does not require a separate do-it checkout.
it.live.skipIf(!packageRoot)(
  "mounts the reviewed do-it Pi package only for an authorized Run and retires its hooks",
  () =>
    Effect.gen(function* () {
      const root = packageRoot!;
      const paths = [
        "package.json",
        "LICENSE",
        ...["skills", "agents", "extensions", "hooks"].flatMap((part) =>
          NodeFS.readdirSync(NodePath.join(root, part), { recursive: true, encoding: "utf8" })
            .map((item) => part + "/" + item)
            .filter((path) => NodeFS.lstatSync(NodePath.join(root, path)).isFile()),
        ),
      ];
      const files = paths.map((path) => ({
        path,
        contents: NodeFS.readFileSync(NodePath.join(root, path), "utf8"),
      }));
      const { digest, document, components } = reviewedPiPackage(files);
      expect(components.skills).toHaveLength(10);
      expect(components.prompts).toHaveLength(8);
      expect(components.references).toContain("skills/references/host-pi.md");
      const pi = yield* makePiTestHarness({
        replies: Array.from({ length: 3 }, () => ({ chunks: [{ text: "Ready." }] })),
      });
      yield* pi.instance.snapshot.refresh;
      const memo = yield* Layer.makeMemoMap;
      yield* Layer.buildWithMemoMap(layerReaderDatabase, memo, yield* Effect.scope);
      const boot = () =>
        Layer.fromBuild((_, scope) => Layer.buildWithMemoMap(productionPiLayer(pi), memo, scope));
      const owner = makeCommandDispatch(
        verifyHumanOperatePrincipal({
          sessionId: "owner",
          subject: "owner",
          scopes: [
            AuthOrchestrationOperateScope,
            AuthOrchestrationReadScope,
            AuthSettingsWriteScope,
          ],
        }),
      );
      const installPackage = Effect.gen(function* () {
        const dispatch = yield* owner;
        const install = {
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("native-install"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document,
            piPackage: { digest, files, acceptNativeHooks: true },
          },
        } as const;
        const altered = yield* dispatch({
          ...install,
          requestId: RequestId.make("altered"),
          payload: {
            ...install.payload,
            piPackage: { ...install.payload.piPackage, files: files.slice(1) },
          },
        });
        expect(altered.outcome.kind).toBe("error");
        const result = yield* dispatch(install);
        if (
          result.command !== ManageSkillPackageCommand ||
          result.outcome.kind !== "success" ||
          !result.outcome.value
        )
          return yield* Effect.die(JSON.stringify(result.outcome));
        expect(result.outcome.value).toMatchObject({
          components,
          source: "pi_package",
          enabled: false,
        });
        return result.outcome.value.skillId;
      });
      const installedId = yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Planner",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const dispatch = yield* owner;
        const skillId = yield* installPackage;
        expect(yield* readManagedSkillPackages(yield* SqlClient.SqlClient)).toMatchObject([
          { skillId, components, enabled: false },
        ]);
        const change = Effect.fn("Test.changePackage")(function* (
          operation: "enable" | "disable" | "remove",
          version: number,
        ) {
          const response = yield* dispatch({
            command: ManageSkillPackageCommand,
            requestId: RequestId.make(operation),
            expectedVersion: EntityVersion.make(version),
            payload: { operation, skillId },
          });
          expect(response.outcome.kind).toBe("success");
        });
        const send = Effect.fn("Test.packageTurn")(function* (index: number) {
          const { outcome } = yield* dispatch({
            command: MainSendCommand,
            requestId: RequestId.make("ask-" + index),
            expectedVersion: null,
            payload: {
              botId: bot.botId,
              text:
                index === 1
                  ? "Use $do-it-architecture for the project plan."
                  : "Check the project plan " + index,
            },
          });
          if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
          const { threadId, messageId } = yield* decodeMainSend(outcome.value);
          const event = yield* (yield* EventSinkV2)
            .stream({ bounded: true, threadId, afterSequence: 0 })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  (event.type === "run.created" || event.type === "run.updated") &&
                  event.payload.userMessageId === messageId &&
                  ["completed", "failed", "interrupted", "cancelled"].includes(
                    event.payload.status,
                  ),
              ),
              Stream.runHead,
              Effect.timeout("30 seconds"),
            );
          const terminal = Option.getOrThrow(event).event.payload;
          expect(terminal, JSON.stringify(terminal)).toMatchObject({ status: "completed" });
          return pi.endpoint.requests[index]!.rawBody;
        });
        const reminder = "Preserve the user's goal, settled decisions, and authorization boundary.";
        yield* change("enable", 1);
        expect(yield* send(0)).not.toContain(reminder);
        const grant = yield* dispatch({
          command: SetBotSkillEnabledCommand,
          requestId: RequestId.make("grant-native"),
          expectedVersion: null,
          payload: { botId: bot.botId, skillId, enabled: true },
        });
        expect(grant.outcome.kind).toBe("success");
        const authorized = yield* send(1);
        expect(authorized).toContain(reminder);
        expect(authorized).toContain("Locate the load-bearing path from entry through mutation");
        expect(authorized).not.toContain("do-it-retrospective/SKILL.md");
        yield* change("disable", 2);
        expect(yield* send(2)).not.toContain(reminder);
        return skillId;
      }).pipe(Effect.scoped, Effect.provide(boot()));
      yield* Effect.gen(function* () {
        const dispatch = yield* owner;
        expect(yield* readManagedSkillPackages(yield* SqlClient.SqlClient)).toMatchObject([
          { skillId: installedId, components, enabled: false, version: 3 },
        ]);
        const removed = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("uninstall"),
          expectedVersion: EntityVersion.make(3),
          payload: { operation: "remove", skillId: installedId },
        });
        expect(removed.outcome.kind).toBe("success");
      }).pipe(Effect.scoped, Effect.provide(boot()));
      yield* Effect.gen(function* () {
        expect(yield* readManagedSkillPackages(yield* SqlClient.SqlClient)).toEqual([]);
        const dispatch = yield* owner;
        const standalone = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("standalone"),
          expectedVersion: null,
          payload: { operation: "install", document },
        });
        if (
          standalone.command !== ManageSkillPackageCommand ||
          standalone.outcome.kind !== "success" ||
          !standalone.outcome.value
        )
          return yield* Effect.die("Standalone install failed");
        const version = EntityVersion.make(1);
        const native = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("restore-package"),
          expectedVersion: version,
          payload: {
            operation: "upgrade",
            document,
            skillId: standalone.outcome.value.skillId,
            piPackage: { digest, files, acceptNativeHooks: true },
          },
        });
        if (
          native.command !== ManageSkillPackageCommand ||
          native.outcome.kind !== "success" ||
          !native.outcome.value
        )
          return yield* Effect.die("Package replacement failed");
        expect(native.outcome.value.skillId).not.toBe(installedId);
        expect(native.outcome.value.enabled).toBe(false);
        const collision = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("duplicate-child"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document: files.find((file) => file.path === "skills/do-it-review/SKILL.md")!.contents,
          },
        });
        expect(collision.outcome.kind).toBe("error");
        const rollback = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("restore-standalone"),
          expectedVersion: version,
          payload: { operation: "upgrade", document, skillId: native.outcome.value.skillId },
        });
        expect(rollback.outcome).toMatchObject({
          kind: "success",
          value: {
            source: "local_markdown",
            enabled: false,
            digest: standalone.outcome.value.digest,
          },
        });
      }).pipe(Effect.scoped, Effect.provide(boot()));
    }).pipe(Effect.provide(piTestServices)),
);
