// @effect-diagnostics nodeBuiltinImport:off -- Explicit real Pi artifact fixture and pinned executable.
import * as NodeFS from "node:fs";
import { vi } from "vite-plus/test";
import * as adapter from "../../../src/execution/provider/host/doItEntry.ts";
import * as DateTime from "effect/DateTime";
import { BindingId, CommandId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  insertMainBindingInTx,
  nextMainGenerationInTx,
  switchMainPointerInTx,
} from "../../../src/conversation/main/mainStore.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject } from "../../access/session/Authorization.testkit.ts";
import { packageRoot, readDoItPackage } from "./doItPackage.testkit.ts";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import {
  ManageSkillPackageCommand,
  ManageSkillPackagePayload,
  SetBotSkillEnabledCommand,
} from "@exodus/contracts/bot";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { managedSkillDigest } from "@exodus/shared/exodusSkills";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { readManagedSkillPackages } from "../../../src/host/settings/managedSkillPackages.ts";
import { makeManagedSkillFiles } from "../../../src/execution/binding/skillResolution.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { listExecutionAdoptions } from "../../../src/execution/binding/executionAdoption.ts";
import { ProviderSessionManagerV2 } from "../../../src/execution/sessions/ProviderSessionManager.ts";
import { layerReaderDatabase } from "../sqlite/SqliteRouting.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { ManagedSkillFileToolName } from "../../../src/access/tool-policy/toolCatalog.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeMainSend = Schema.decodeUnknownEffect(MainSendResult);
const decodeMessages = Schema.decodeUnknownEffect(
  Schema.Struct({ messages: Schema.Array(Schema.Unknown) }),
);
const isPackagePayload = Schema.is(ManageSkillPackagePayload);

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
        bundledDefaults: true,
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

// External artifact is opt-in. CI does not require a separate do-it checkout.
for (const { project, reprepare } of [
  { project: false, reprepare: false },
  { project: true, reprepare: false },
  { project: false, reprepare: true },
])
  it.live.skipIf(!packageRoot)(
    "mounts the reviewed do-it Pi package only for an authorized Run and retires its hooks (project=" +
      project +
      ", reprepare=" +
      reprepare +
      ")",
    () =>
      Effect.gen(function* () {
        const { files, digest, document, components } = readDoItPackage();
        expect(components.skills).toHaveLength(10);
        expect(components.prompts).toHaveLength(8);
        expect(components.references).toContain("skills/references/host-pi.md");
        const fragment = (i: number) => "// TODO retained\nconst n = " + i + ";";
        const pi = yield* makePiTestHarness({
          replies: !project
            ? Array.from({ length: 3 }, () => ({ chunks: [{ text: "Ready." }] }))
            : [0, 1, 2].flatMap((i) => [
                {
                  chunks: [
                    {
                      toolCalls: [
                        {
                          id: "edit" + i,
                          name: "edit",
                          arguments: {
                            path: "example.ts",
                            edits: [
                              {
                                oldText: fragment(i),
                                newText:
                                  "// Previously fixture " +
                                  i +
                                  "\nexport const marker" +
                                  i +
                                  " = 1;\n" +
                                  fragment(i + 1),
                              },
                            ],
                          },
                        },
                      ],
                    },
                  ],
                },
                { chunks: [{ text: "Ready." }] },
              ]),
        });
        const trace = pi.home + "/events";
        let replacementPaths: readonly string[] = [];
        const events = () =>
          NodeFS.existsSync(trace) ? NodeFS.readFileSync(trace, "utf8").trim().split("\n") : [];
        // Observe only completed calls to the actual extension in the test child.
        const original = adapter.doItEntry;
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi.spyOn(adapter, "doItEntry").mockImplementation(
              (worker) =>
                original(worker).replace("export default function register", "function register") +
                `\nimport {appendFileSync} from "node:fs";
        export default function observe(pi) {
          register({...pi,on(name,handler){
            pi.on(name,async (...args)=>{
              const result=await handler(...args);
              appendFileSync(${JSON.stringify(trace)},name+"\\n");
              return result;
            });
          }});
        }`,
            ),
          ),
          (spy) =>
            Effect.sync(() => {
              spy.mockRestore();
            }),
        );
        const file = pi.cwd + "/example.ts";
        NodeFS.writeFileSync(file, fragment(0) + "\n");
        if (project) {
          // A Git command using this checkout cannot even read its config.
          NodeFS.mkdirSync(pi.cwd + "/.git/objects", { recursive: true });
          NodeFS.mkdirSync(pi.cwd + "/.git/refs");
          NodeFS.writeFileSync(pi.cwd + "/.git/HEAD", "ref: refs/heads/main\n");
          NodeFS.writeFileSync(pi.cwd + "/.git/config", "[invalid config\n");
        }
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
          const {
            bot,
            mainConversation: { conversationId },
          } = yield* (yield* BotService).createBot({
            name: "Planner",
            identityColor: "sage",
            defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
          });
          const dispatch = yield* owner;
          if (project) {
            const projectId = ProjectId.make("hooks");
            yield* (yield* ProjectService).create({
              commandId: CommandId.make("hooks"),
              projectId,
              title: "Hooks",
              workspaceRoot: pi.cwd,
            });
            const botId = bot.botId;
            expect(
              (yield* grantProject("grant-hooks", { botId, projectId, access: "work" })).outcome
                .kind,
            ).toBe("success");
            yield* (yield* SqlClient.SqlClient).withTransaction(
              Effect.gen(function* () {
                const now = DateTime.formatIso(yield* DateTime.now);
                const { binding } = yield* insertMainBindingInTx({
                  bindingId: BindingId.make("hooks"),
                  conversationId,
                  botId,
                  cwd: pi.cwd,
                  threadId: ThreadId.make("hooks"),
                  projectId,
                  now,
                  generation: yield* nextMainGenerationInTx(conversationId),
                });
                yield* switchMainPointerInTx(binding, undefined, now);
              }),
            );
          }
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
            if (!project) return pi.endpoint.requests[index]!.rawBody;
            const request = pi.endpoint.requests[index * 2 + 1]!;
            expect(NodeFS.readFileSync(file, "utf8"), request?.rawBody.slice(-600)).toContain(
              "const n = " + (index + 1) + ";",
            );
            const { messages } = yield* decodeMessages(request.body);
            const reply = JSON.stringify(messages.at(-1));
            if (index === 1) {
              expect(reply).toContain(
                "do-it write-quality-lint (submitted changes): narrative-comment",
              );
              expect(reply).not.toMatch(/orphan-todo|no-consumer|live-path|scan-/);
            } else expect(reply).not.toContain("write-quality-lint");
            return request.rawBody;
          });
          const reminder =
            "Preserve the user's goal, settled decisions, and authorization boundary.";
          yield* change("enable", 1);
          expect(yield* send(0)).not.toContain(reminder);
          expect(events()).toEqual([]);
          const grant = yield* dispatch({
            command: SetBotSkillEnabledCommand,
            requestId: RequestId.make("grant-native"),
            expectedVersion: null,
            payload: { botId: bot.botId, skillId, enabled: true },
          });
          expect(grant.outcome.kind).toBe("success");
          const authorized = yield* Effect.gen(function* () {
            if (!reprepare) return yield* send(1);
            const manager = yield* ProviderSessionManagerV2;
            const sql = yield* SqlClient.SqlClient;
            const prepare = yield* makeManagedSkillFiles(sql);
            const open = manager.open;
            let checked = false;
            let retriedRunId: Parameters<typeof listExecutionAdoptions>[0] | undefined;
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                vi.spyOn(manager, "open").mockImplementation((input) =>
                  Effect.gen(function* () {
                    if (checked || !input.execution?.skills.length) return yield* open(input);
                    checked = true;
                    const { runId } = input.execution.identity;
                    const snapshot = yield* readExecutionSnapshot({ runId }).pipe(
                      Effect.provideService(SqlClient.SqlClient, sql),
                    );
                    if (!snapshot) return yield* Effect.die("Missing frozen snapshot");
                    // Simulate a recovered start that already opened the same frozen Run.
                    // The actual permit still owns its independently prepared replacement.
                    const oldSkills = yield* prepare(snapshot);
                    const priorInput = {
                      ...input,
                      execution: { ...input.execution, skills: oldSkills },
                    };
                    const before = pi.endpoint.requests.length;
                    const prior = yield* open(priorInput);
                    expect(yield* open(priorInput)).toBe(prior);
                    expect(yield* prior.observeExecution!).toMatchObject({
                      skills: oldSkills.map(({ name, path }) => ({ name, path })),
                    });
                    const replacement = yield* open(input);
                    replacementPaths = input.execution.skills.map(({ path }) => path);
                    expect(replacement).not.toBe(prior);
                    expect(pi.endpoint.requests).toHaveLength(before);
                    expect(yield* replacement.observeExecution!).toMatchObject({
                      skills: input.execution.skills.map(({ name, path }) => ({ name, path })),
                    });
                    for (const skill of oldSkills)
                      expect(NodeFS.existsSync(skill.path)).toBe(false);
                    for (const skill of input.execution.skills)
                      expect(NodeFS.existsSync(skill.path)).toBe(true);
                    expect(
                      yield* readExecutionSnapshot({ runId }).pipe(
                        Effect.provideService(SqlClient.SqlClient, sql),
                      ),
                    ).toEqual(snapshot);
                    retriedRunId = runId;
                    return replacement;
                  }).pipe(Effect.scoped, Effect.orDie),
                ),
              ),
              (spy) => Effect.sync(() => spy.mockRestore()),
            );
            const result = yield* send(1);
            expect(checked).toBe(true);
            if (!retriedRunId) return yield* Effect.die("Missing retried Run");
            const adoptions = yield* listExecutionAdoptions(retriedRunId);
            expect(adoptions).toHaveLength(1);
            expect(adoptions[0]!.discrepancies).toEqual([]);
            return result;
          }).pipe(Effect.scoped);
          for (const path of replacementPaths) expect(NodeFS.existsSync(path)).toBe(true);
          expect(authorized).toContain(reminder);
          expect(authorized).toContain("Locate the load-bearing path from entry through mutation");
          if (!project) expect(authorized).not.toContain("do-it-retrospective/SKILL.md");
          expect(authorized).not.toContain("Find the decision that changed the outcome.");
          expect(events().filter((name) => name !== "session_shutdown")).toEqual([
            ...(reprepare ? ["session_start"] : []),
            "session_start",
            "before_agent_start",
            "context",
            ...(project ? ["tool_result", "context"] : []),
          ]);
          yield* change("disable", 2);
          expect(yield* send(2)).not.toContain(reminder);
          expect(pi.endpoint.requests).toHaveLength(project ? 6 : 3);
          return skillId;
        }).pipe(Effect.scoped, Effect.provide(boot()));
        for (const path of replacementPaths) expect(NodeFS.existsSync(path)).toBe(false);
        expect(events()).toEqual([
          ...(reprepare ? ["session_start", "session_shutdown"] : []),
          "session_start",
          "before_agent_start",
          "context",
          ...(project ? ["tool_result", "context"] : []),
          "session_shutdown",
        ]);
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
          const originalId = standalone.outcome.value.skillId;
          const upgrade = {
            operation: "upgrade",
            document,
            skillId: originalId,
            piPackage: { digest, files, acceptNativeHooks: true },
          } as const;
          expect(isPackagePayload({ ...upgrade, piPackage: { digest, files } })).toBe(false);
          const duplicate = yield* dispatch({
            command: ManageSkillPackageCommand,
            requestId: RequestId.make("duplicate-core"),
            expectedVersion: null,
            payload: { operation: "install", document, piPackage: upgrade.piPackage },
          });
          expect(duplicate.outcome.kind).toBe("error");
          const stale = yield* dispatch({
            command: ManageSkillPackageCommand,
            requestId: RequestId.make("stale-version"),
            expectedVersion: EntityVersion.make(2),
            payload: upgrade,
          });
          expect(stale.outcome.kind).toBe("error");
          const sql = yield* SqlClient.SqlClient;
          expect(yield* readManagedSkillPackages(sql)).toMatchObject([
            { skillId: originalId, source: "local_markdown" },
          ]);
          const native = yield* dispatch({
            command: ManageSkillPackageCommand,
            requestId: RequestId.make("restore-package"),
            expectedVersion: version,
            payload: upgrade,
          });
          if (
            native.command !== ManageSkillPackageCommand ||
            native.outcome.kind !== "success" ||
            !native.outcome.value
          )
            return yield* Effect.die("Package replacement failed");
          expect(native.outcome.value.skillId).not.toBe(installedId);
          expect(native.outcome.value.skillId).not.toBe(originalId);
          expect(yield* readManagedSkillPackages(sql)).toMatchObject([
            { skillId: native.outcome.value.skillId, source: "pi_package" },
          ]);
          expect(native.outcome.value.enabled).toBe(false);
          const collision = yield* dispatch({
            command: ManageSkillPackageCommand,
            requestId: RequestId.make("duplicate-child"),
            expectedVersion: null,
            payload: {
              operation: "install",
              document: files.find((file) => file.path === "skills/do-it-review/SKILL.md")!
                .contents,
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
          expect(yield* readManagedSkillPackages(sql)).toMatchObject([
            { source: "local_markdown", enabled: false, digest: standalone.outcome.value.digest },
          ]);
        }).pipe(Effect.scoped, Effect.provide(boot()));
      }).pipe(Effect.provide(piTestServices)),
  );
