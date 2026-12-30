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
import { type BotId, EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { managedSkillDigest } from "@exodus/shared/exodusSkills";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { readManagedSkillPackages } from "../../../src/host/settings/managedSkillPackages.ts";
import {
  makeManagedSkillFiles,
  readManagedSkillFile,
} from "../../../src/execution/binding/skillResolution.ts";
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
import { declaredMainTools, mainToolReply, mainToolResult } from "../model/installedMainTools.ts";
import { startMainTools } from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeMainSend = Schema.decodeUnknownEffect(MainSendResult);
const decodeMessages = Schema.decodeUnknownEffect(
  Schema.Struct({ messages: Schema.Array(Schema.Unknown) }),
);
const isPackagePayload = Schema.is(ManageSkillPackagePayload);

it.live(
  "isolates skill files by Bot and revision across revocation, re-enablement and upgrade in one projectless Pi Main",
  () =>
    Effect.gen(function* () {
      const document =
        "---\nname: city-guide\ndescription: Read city information\n---\nUse references/guide.md.";
      const guide = { path: "references/guide.md", contents: "PRIVATE_CITY_GUIDE_TEXT" };
      const script = { path: "scripts/check.py", contents: "PRIVATE_CODE_ONLY" };
      const files = [guide, script];
      const digest = managedSkillDigest(document, files);
      const name = "mcp__exodus__" + ManagedSkillFileToolName;
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const bots = yield* BotService;
        const defaultModel = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;
        const { bot } = yield* bots.createBot({
          name: "Planner",
          identityColor: "sage",
          defaultModel,
        });
        const { bot: other } = yield* bots.createBot({
          name: "Neighbor",
          identityColor: "blue",
          defaultModel,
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
        const enableForPlanner = Effect.fn("SkillFilesTest.enableForPlanner")(function* (
          id: typeof skillId,
        ) {
          const enable = yield* dispatch({
            command: ManageSkillPackageCommand,
            requestId: RequestId.make("enable-" + id),
            expectedVersion: EntityVersion.make(1),
            payload: { operation: "enable", skillId: id },
          });
          expect(enable.outcome.kind).toBe("success");
          const grant = yield* dispatch({
            command: SetBotSkillEnabledCommand,
            requestId: RequestId.make("grant-" + id),
            expectedVersion: null,
            payload: { botId: bot.botId, skillId: id, enabled: true },
          });
          expect(grant.outcome.kind).toBe("success");
        });
        yield* enableForPlanner(skillId);

        const sql = yield* SqlClient.SqlClient;
        const ask = "Use $city-guide for my trip.";
        pi.endpoint.enqueue(
          mainToolReply("list", "tool_search", { query: ManagedSkillFileToolName }),
          mainToolReply("read", name, { digest, path: guide.path }),
          { chunks: [{ text: "Guide consulted." }] },
        );
        const granted = yield* send("ask-guide", { botId: bot.botId, text: ask });
        expect(granted.projectId).toBeNull();
        expect(granted.snapshot.allowedSkillIds).toEqual([skillId]);
        expect(granted.snapshot.allowedToolIds).toContain(name);
        expect(granted.requests).toHaveLength(3);
        const [initial, discovered, read] = granted.requests;
        expect(declaredMainTools(initial!.body)).not.toContain(name);
        expect(initial!.rawBody).toContain(digest);
        expect(initial!.rawBody).toContain(guide.path);
        expect(initial!.rawBody).not.toContain(guide.contents);
        expect(declaredMainTools(discovered!.body)).toContain(name);
        expect(discovered!.rawBody).not.toContain(guide.contents);
        expect(mainToolResult(read!.body, "read")).toContain(guide.contents);

        // Attempt both known paths even if discovery refuses to disclose the tool.
        const deniedTurn = Effect.fn("SkillFilesTest.deniedTurn")(function* (
          botId: BotId,
          id: string,
        ) {
          const search = id + "-list";
          pi.endpoint.enqueue(
            mainToolReply(search, "tool_search", { query: ManagedSkillFileToolName }),
            {
              chunks: [
                {
                  toolCalls: files.map(({ path }, index) => ({
                    id: id + "-read-" + index,
                    name,
                    arguments: { digest, path },
                  })),
                },
              ],
            },
            { chunks: [{ text: "Guide unavailable." }] },
          );
          const turn = yield* send(id, { botId, text: ask });
          expect(turn.projectId).toBeNull();
          expect(turn.snapshot.allowedSkillIds).toEqual([]);
          expect(turn.snapshot.allowedToolIds).not.toContain(name);
          expect(turn.requests).toHaveLength(3);
          for (const request of turn.requests) {
            expect(declaredMainTools(request.body)).not.toContain(name);
          }
          const searchResult = mainToolResult(turn.requests[1]!.body, search);
          expect(searchResult).toContain("No matching tools");
          expect(searchResult).not.toContain(name);
          for (const [index, file] of files.entries()) {
            const result = mainToolResult(turn.requests[2]!.body, id + "-read-" + index);
            expect(result).toContain("not found");
            expect(result).not.toContain(file.contents);
          }
          return turn;
        });

        const neighbor = yield* deniedTurn(other.botId, "other-ask-guide");
        expect(neighbor.requests[0]!.rawBody).not.toContain(digest);
        expect(neighbor.requests[0]!.rawBody).not.toContain(guide.path);
        for (const request of neighbor.requests)
          expect(request.rawBody).not.toContain(guide.contents);
        expect(
          yield* Effect.flip(readManagedSkillFile(sql, neighbor.snapshot, digest, guide.path)),
        ).toEqual({ _tag: "target_invalidated" });

        const revoke = yield* dispatch({
          command: SetBotSkillEnabledCommand,
          requestId: RequestId.make("revoke-skill"),
          expectedVersion: EntityVersion.make(1),
          payload: { botId: bot.botId, skillId, enabled: false },
        });
        expect(revoke.outcome.kind).toBe("success");
        expect(
          yield* Effect.flip(readManagedSkillFile(sql, granted.snapshot, digest, script.path)),
        ).toEqual({ _tag: "target_invalidated" });

        const revoked = yield* deniedTurn(bot.botId, "revoked-ask-guide");
        expect(revoked.threadId).toBe(granted.threadId);
        // Separate the previous turn's authorized read from the new prompt and tool results.
        const resumed = revoked.requests[0]!.body;
        expect(mainToolResult(resumed, "read")).toContain(guide.contents);
        const lastMessage = JSON.stringify((yield* decodeMessages(resumed)).messages.at(-1));
        expect(lastMessage).toContain(ask);
        expect(lastMessage).not.toContain(digest);
        expect(lastMessage).not.toContain(guide.path);
        expect(lastMessage).not.toContain(guide.contents);

        const restore = yield* dispatch({
          command: SetBotSkillEnabledCommand,
          requestId: RequestId.make("restore-skill"),
          expectedVersion: EntityVersion.make(2),
          payload: { botId: bot.botId, skillId, enabled: true },
        });
        expect(restore.outcome.kind).toBe("success");
        // Pi restores previously discovered tools on this branch within the new Run's ceiling.
        pi.endpoint.enqueue(mainToolReply("restored-read", name, { digest, path: guide.path }), {
          chunks: [{ text: "Guide consulted again." }],
        });
        const restored = yield* send("restored-ask-guide", { botId: bot.botId, text: ask });
        expect(restored.threadId).toBe(granted.threadId);
        expect(restored.snapshot.allowedSkillIds).toEqual([skillId]);
        expect(restored.snapshot.allowedToolIds).toContain(name);
        expect(restored.requests).toHaveLength(2);
        expect(declaredMainTools(restored.requests[0]!.body)).toContain(name);
        expect(mainToolResult(restored.requests[1]!.body, "restored-read")).toContain(
          guide.contents,
        );
        expect(
          yield* Effect.flip(readManagedSkillFile(sql, revoked.snapshot, digest, guide.path)),
        ).toEqual({ _tag: "target_invalidated" });

        // Keep the name, instructions and path identical. Only the reference changes.
        const replacement = { ...guide, contents: "UPDATED_PRIVATE_GUIDE" };
        const updatedFiles = [replacement, script];
        const updatedDigest = managedSkillDigest(document, updatedFiles);
        const upgrade = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("upgrade-skill"),
          expectedVersion: EntityVersion.make(2),
          payload: {
            operation: "upgrade",
            skillId,
            document,
            directory: { files: updatedFiles, digest: updatedDigest },
          },
        });
        if (
          upgrade.command !== ManageSkillPackageCommand ||
          upgrade.outcome.kind !== "success" ||
          !upgrade.outcome.value
        )
          return yield* Effect.die("Skill upgrade failed");
        const next = upgrade.outcome.value;
        expect(next.skillId).not.toBe(skillId);
        expect(next.enabled).toBe(false);
        const disabled = yield* deniedTurn(bot.botId, "upgraded-before-grant");
        expect(disabled.threadId).toBe(granted.threadId);
        for (const request of disabled.requests) {
          expect(request.rawBody).not.toContain(updatedDigest);
          expect(request.rawBody).not.toContain(replacement.contents);
        }

        yield* enableForPlanner(next.skillId);
        expect(
          yield* Effect.flip(
            readManagedSkillFile(sql, restored.snapshot, updatedDigest, guide.path),
          ),
        ).toEqual({ _tag: "target_invalidated" });
        pi.endpoint.enqueue(
          mainToolReply("old-reference", name, { digest, path: guide.path }),
          mainToolReply("new-reference", name, { digest: updatedDigest, path: guide.path }),
          { chunks: [{ text: "Updated guide consulted." }] },
        );
        const updated = yield* send("ask-updated-guide", { botId: bot.botId, text: ask });
        expect(updated.threadId).toBe(granted.threadId);
        expect(updated.snapshot.allowedSkillIds).toEqual([next.skillId]);
        expect(updated.requests).toHaveLength(3);
        expect(updated.requests[0]!.rawBody).toContain(updatedDigest);
        expect(updated.requests[1]!.rawBody).not.toContain(replacement.contents);
        const stale = mainToolResult(updated.requests[1]!.body, "old-reference");
        expect(stale).toContain("unavailable");
        expect(stale).not.toContain(guide.contents);
        expect(mainToolResult(updated.requests[2]!.body, "new-reference")).toContain(
          replacement.contents,
        );
        for (const request of pi.endpoint.requests)
          expect(request.rawBody).not.toContain(script.contents);
      }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi)));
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
