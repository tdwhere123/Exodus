// @effect-diagnostics nodeBuiltinImport:off - require the pinned artifact at suite registration.
import { documentFiles } from "../../work/document/documentFiles.testkit.ts";
import { workbenchDocuments } from "../../../src/work/document/workbenchDocuments.ts";
import { mainReplySourceId } from "../../../src/source/reader/mainMessageSources.ts";
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthSettingsWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { MainSendCommand, MainSendResult } from "@exodus/contracts/conversation";
import { EditorDisclosure } from "@exodus/contracts/observation";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import {
  DocumentExecutor,
  manageDocumentExtensions,
} from "../../../src/observation/documentExtensions.ts";
import {
  BindingId,
  type BotId,
  CommandId,
  type MessageId,
  Revision,
  ProjectId,
  RequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { personaRootFromStateDir } from "../../../src/bot/persona/storage/PersonaFiles.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  insertMainBindingInTx,
  nextMainGenerationInTx,
  switchMainPointerInTx,
} from "../../../src/conversation/main/mainStore.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { readEditorMaterialSummary } from "../../../src/execution/context/editorMaterialEvidence.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { ProviderRuntimeRecoveryService } from "../../../src/execution/reactions/ProviderRuntimeRecoveryService.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { readContentRevision } from "../../../src/workspace/files/fs/fileContentRevision.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject, revokeProject } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { layerReaderDatabase } from "../sqlite/SqliteRouting.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeDisclosure = Schema.decodeUnknownEffect(EditorDisclosure);
const decodeMainResult = Schema.decodeUnknownEffect(MainSendResult);

const editorSender = Effect.fn("EditorDisclosureFixture.sender")(function* (
  reader: BotId,
  target: EditorDisclosure,
) {
  const send = yield* makeCommandDispatch(
    verifyHumanOperatePrincipal({
      sessionId: "editor-human",
      subject: "owner",
      scopes: [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
        AuthFilesystemWriteScope,
      ],
    }),
  );
  type ProjectSelection = Extract<EditorDisclosure, { projectId: ProjectId }>;
  type Disclosure =
    | boolean
    | "translate"
    | "draft"
    | NonNullable<ProjectSelection["extractor"]>
    | Required<Pick<ProjectSelection, "extractor" | "provider">>;
  const ask = (botId: BotId, text: string, disclose: Disclosure = true) =>
    send({
      command: MainSendCommand,
      requestId: RequestId.make(text),
      expectedVersion: null,
      payload: {
        botId,
        text,
        ...(disclose === "draft"
          ? { documentDraft: true as const }
          : disclose
            ? {
                editorDisclosure:
                  disclose === true
                    ? target
                    : {
                        ...target,
                        ...(typeof disclose === "object" && "provider" in disclose
                          ? disclose
                          : {
                              translateSelection: true as const,
                              ...(typeof disclose === "object" ? { extractor: disclose } : {}),
                            }),
                      },
              }
            : {}),
      },
    });
  const wait = Effect.fn("EditorDisclosureFixture.wait")(function* (
    text: string,
    disclose: Disclosure = true,
  ) {
    const { outcome } = yield* ask(reader, text, disclose);
    if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
    const { threadId, messageId } = yield* decodeMainResult(outcome.value);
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
        // Pre-provider disclosure rejections retry through EffectWorker (5 attempts,
        // ~14.6s locally), leaving too little headroom under 15s on loaded runners.
        Effect.timeout("30 seconds"),
      );
    const { event } = Option.getOrThrow(result);
    if (event.type !== "run.created" && event.type !== "run.updated")
      throw new Error("Missing run");
    return event.payload;
  });
  return { ask, wait };
});

it.live(
  "discloses a pinned selection once and denies retries, overflow, another Bot, stale file and revoked grant",
  () =>
    Effect.gen(function* () {
      const draft = buildDocumentPackage({
        manifest: {
          apiVersion: 1,
          id: "personal.capitals",
          version: "1.0.0",
          provides: { name: "personal.capitals", major: 1 },
          input: { name: "document.extract", major: 1 },
        },
        title: "Capital letters",
        permissions: ["selection"],
        program: { apiVersion: 1, steps: [{ op: "uppercase" }] },
        tests: [{ input: "abc", expected: "ABC" }],
      });
      const pi = yield* makePiTestHarness({
        modelOptions: { promptCache: { short: 11 } },
        replies: [
          { chunks: [{ text: "Please check the separator." }] },
          { chunks: [{ text: "OK." }] },
          { chunks: [{ text: "Done." }] },
          { chunks: [{ text: "Checked." }] },
          { chunks: [{ text: draft }] },
          { chunks: [{ text: "Verified." }] },
          { status: 429, message: "Rate limit exceeded. Please try again." },
          { status: 400, message: "This model's maximum context length is 65536 tokens." },
          { chunks: [{ text: "Unexpected continuation without editor data." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "editor-selected-" }),
      );
      const relativePath = "private-name-42.json";
      const file = path.join(directory, relativePath);
      const prefix = '{ "private": "outside-42 🌱",\r\n "value": "';
      const marker = "# missing value only-selected-42";
      yield* fs.writeFileString(file, prefix + marker + '" !!! }');
      const from = prefix.replace("\r\n", "\n").length;
      const projectId = ProjectId.make("project:editor");
      const target = yield* decodeDisclosure({
        projectId,
        directory,
        relativePath,
        revision: yield* Effect.promise(() => readContentRevision(file)),
        selection: { from, to: from + marker.length },
        diagnostics: true,
        includeName: false,
      });
      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        yield* (yield* ProjectService).create({
          commandId: CommandId.make("editor-project"),
          projectId,
          title: "Editor",
          workspaceRoot: directory,
        });
        const bots = yield* BotService;
        const create = (name: string) =>
          bots.createBot({
            name,
            identityColor: "sage",
            defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
          });
        const { bot } = yield* create("Reader");
        const { bot: other } = yield* create("Other");
        const grant = { botId: bot.botId, projectId };
        expect((yield* grantProject("editor-grant", grant)).outcome.kind).toBe("success");
        expect(
          (yield* revokeProject("deny-other-editor-reader", {
            botId: other.botId,
            projectId,
            expectedVersion: null,
          })).outcome.kind,
        ).toBe("success");
        const { ask, wait } = yield* editorSender(bot.botId, target);
        expect((yield* ask(other.botId, "Read without a grant")).outcome.kind).toBe("error");
        expect(pi.endpoint.requestCount).toBe(0);
        const answered = yield* wait("Why does this file fail to parse?");
        expect(answered.status).toBe("completed");
        const materialViewer = verifyHumanOperatePrincipal({
          sessionId: "material-viewer",
          subject: "owner",
          scopes: [
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
            AuthFilesystemReadScope,
          ],
        });
        const summaryInput = { threadId: answered.threadId, messageId: answered.userMessageId! };
        expect(yield* readEditorMaterialSummary(materialViewer, summaryInput)).toMatchObject({
          kind: "summary",
          attempts: [{ processed: false, provided: "request_attached", modelRead: "unknown" }],
        });
        const store = yield* ProjectionStoreV2;
        const projection = yield* store.getThreadProjection(answered.threadId);
        const session = projection.providerThreads.find(
          ({ id }) => id === answered.providerThreadId,
        )?.nativeThreadRef?.nativeId;
        expect(session).toEqual(expect.any(String));
        expect(yield* fs.readFileString(session!)).not.toContain(marker);
        const usage = projection.providerTurns.find(
          ({ nodeId }) => nodeId === answered.rootNodeId,
        )?.tokenUsage;
        expect(usage?.usedTokens).toBeGreaterThan(0);
        expect(usage?.promptCacheTtlMs).toBeUndefined();
        const first = pi.endpoint.requests[0]!;
        expect(first.rawBody).toContain(marker);
        expect(first.rawBody).toContain("JSON.parse");
        expect(first.rawBody).toContain("invalid");
        expect(first.rawBody).not.toContain("outside-42");
        expect(first.rawBody).not.toContain(relativePath);
        expect((first.body as { tools?: unknown[] }).tools ?? []).toEqual([]);
        const ordinary = yield* wait("Next question", false);
        expect(ordinary.status).toBe("completed");
        const next = yield* store.getThreadProjection(ordinary.threadId);
        expect(
          next.providerTurns.find(({ nodeId }) => nodeId === ordinary.rootNodeId)?.tokenUsage
            ?.promptCacheTtlMs,
        ).toBe(11_000);
        expect(pi.endpoint.requests[1]!.rawBody).not.toContain(marker);
        expect(
          (yield* ask(other.botId, "Translate without access", "translate")).outcome.kind,
        ).toBe("error");
        expect((yield* wait("Translate approved excerpt", "translate")).status).toBe("completed");
        const translated = pi.endpoint.requests[2]!.rawBody;
        expect(translated).toContain("缺失 值 only-selected-42");
        expect(translated).not.toContain("# 缺失");
        expect(translated).not.toContain(marker);
        expect(translated).not.toContain("outside-42");
        const executor = yield* DocumentExecutor;
        const owner = verifyHumanOperatePrincipal({
          sessionId: "document-owner",
          subject: "owner",
          scopes: [
            AuthSettingsWriteScope,
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
          ],
        });
        const id = "local.markdown";
        const json = buildDocumentPackage({
          manifest: {
            apiVersion: 1,
            id,
            version: "1.0.0",
            provides: { name: "document.extract", major: 1 },
            input: "document",
          },
          title: "Document terms",
          permissions: ["selection"],
          program: {
            apiVersion: 1,
            steps: [{ op: "replace", find: "# missing", with: "required" }],
          },
          tests: [{ input: "# missing value", expected: "required value" }],
        });
        const manage = (request: Parameters<typeof manageDocumentExtensions>[1]) =>
          manageDocumentExtensions(owner, request, executor);
        expect(
          yield* manageDocumentExtensions(undefined, { action: "inspect", json }, executor),
        ).toMatchObject({ kind: "rejected" });
        const trial = yield* manage({ action: "inspect", json });
        if (trial.kind !== "trial" || !trial.passed) throw new Error("Expected successful trial");
        const digest = trial.digest;
        for (const request of [
          { action: "publish", id, digest, json, expectedRevision: 0 },
          { action: "install", id, digest, expectedRevision: 1 },
          { action: "enable", id, expectedRevision: 2 },
          { action: "grant", id, botId: bot.botId, expectedRevision: 3 },
        ] as const)
          expect((yield* manage(request)).kind).toBe("catalog");
        const provider = { id, digest, revision: 4 };
        expect((yield* wait("Use the approved document extension", provider)).status).toBe(
          "completed",
        );
        const custom = pi.endpoint.requests[3]!.rawBody;
        expect(custom).toContain("必填 值 only-selected-42");
        expect(custom).not.toContain(marker);
        expect(custom).not.toContain("outside-42");
        expect(
          (yield* manage({ action: "revoke", id, botId: bot.botId, expectedRevision: 4 })).kind,
        ).toBe("catalog");
        expect((yield* wait("Use the revoked extension", provider)).status).toBe("failed");
        expect(pi.endpoint.requestCount).toBe(4);
        const written = yield* wait("Draft a document package that capitalizes text", "draft");
        expect(written.status).toBe("completed");
        const creation = pi.endpoint.requests[4]!;
        expect((creation.body as { tools?: unknown[] }).tools ?? []).toEqual([]);
        expect(creation.rawBody).not.toContain(marker);
        const reply = (yield* store.getThreadProjection(written.threadId)).messages.find(
          (item) => item.role === "assistant" && item.runId === written.id,
        );
        if (!reply) throw new Error("Missing document draft");
        expect(reply.text).toBe(draft);
        const checked = yield* manage({ action: "inspect", json: reply.text });
        if (checked.kind !== "trial" || !checked.passed) throw new Error("Unusable draft");
        const catalog = yield* manage({ action: "list" });
        if (catalog.kind !== "catalog") throw new Error("Missing catalog");
        expect(catalog.extensions.map((item) => item.id).sort()).toEqual(["exodus.markdown", id]);
        expect(
          yield* manage({
            action: "installLocal",
            json: reply.text,
            id: checked.id,
            digest: checked.digest,
            expectedRevision: 0,
          }),
        ).toMatchObject({
          kind: "catalog",
          extensions: expect.arrayContaining([
            expect.objectContaining({ id: checked.id, enabled: false, botIds: [] }),
          ]),
        });
        for (const action of ["enable", "grant"] as const) {
          expect(
            (yield* manage(
              action === "enable"
                ? { action, id: checked.id, expectedRevision: 1 }
                : { action, id: checked.id, botId: bot.botId, expectedRevision: 2 },
            )).kind,
          ).toBe("catalog");
        }
        const chain = {
          extractor: { id: checked.id, digest: checked.digest, revision: 3 },
          provider: { ...provider, revision: 6 },
        };
        expect((yield* wait("Missing upstream grant", chain)).status).toBe("failed");
        expect(pi.endpoint.requestCount).toBe(5);
        yield* manage({ action: "grant", id, botId: bot.botId, expectedRevision: 5 });
        const chained = yield* wait("Read through two services", chain);
        expect(chained.status).toBe("completed");
        expect(
          yield* readEditorMaterialSummary(materialViewer, {
            threadId: chained.threadId,
            messageId: chained.userMessageId!,
          }),
        ).toMatchObject({
          kind: "summary",
          attempts: [{ processed: true, provided: "request_attached", modelRead: "unknown" }],
        });
        const processed = pi.endpoint.requests[5]!;
        expect(processed.rawBody).toContain("REQUIRED VALUE ONLY-SELECTED-42");
        expect(processed.rawBody).not.toContain("outside-42");
        expect(processed.rawBody).not.toContain(marker);
        expect((processed.body as { tools?: unknown[] }).tools ?? []).toEqual([]);
        yield* manage({ action: "uninstall", id, expectedRevision: 6 });
        expect((yield* wait("Try after upstream removal", chain)).status).toBe("failed");
        expect(pi.endpoint.requestCount).toBe(6);
        // Retrying through agent.continue would skip before_agent_start. Neither
        // a provider replay nor a continuation without the selection may run.
        for (const reason of ["rate limit", "context overflow"]) {
          const before = pi.endpoint.requestCount;
          expect((yield* wait("Check the selected JSON under " + reason)).status).toBe("failed");
          expect(pi.endpoint.requestCount).toBe(before + 1);
          expect(pi.endpoint.requests[before]!.rawBody).toContain(marker);
        }
        yield* fs.writeFileString(file, "replacement-42");
        expect(yield* readEditorMaterialSummary(materialViewer, summaryInput)).toEqual({
          kind: "unavailable",
        });
        expect((yield* wait("Check previous revision")).status).toBe("failed");
        expect((yield* revokeProject("editor-revoke", grant)).outcome.kind).toBe("success");
        expect((yield* ask(bot.botId, "Try after revoke")).outcome.kind).toBe("error");
        expect(pi.endpoint.requestCount).toBe(8);
      }).pipe(Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "restores the same Main after host restart and compacts history without its private selection",
  () =>
    Effect.gen(function* () {
      const secret = "only-in-first-editor-request";
      const publicReply = "public-review-complete";
      const summary = "public-compact-checkpoint";
      const pi = yield* makePiTestHarness({
        replies: [
          { chunks: [{ text: publicReply }] },
          { chunks: [{ text: "Public follow-up." }] },
          // Pi may summarize both the older turns and the prefix of a split turn.
          { chunks: [{ text: summary }] },
          { chunks: [{ text: summary }] },
          { chunks: [{ text: "Final reply." }] },
        ],
      });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(pi.agentDir, "settings.json"),
        '{"compaction":{"keepRecentTokens":1},"cacheWarming":"off"}',
      );
      yield* pi.instance.snapshot.refresh;
      const directory = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "editor-restart-" }),
      );
      const projectId = ProjectId.make("project:editor-restart");
      const threadId = ThreadId.make("thread:editor-restart");
      const relativePath = "excerpt.txt";
      const file = path.join(directory, relativePath);
      yield* fs.writeFileString(file, secret + " and other text");
      const target = yield* decodeDisclosure({
        projectId,
        directory,
        relativePath,
        revision: yield* Effect.promise(() => readContentRevision(file)),
        selection: { from: 0, to: secret.length },
        diagnostics: false,
        includeName: false,
      });

      // The test server owns a disposable state directory. Preserve the fixture's
      // persona blobs alongside the SQLite revisions and the Pi harness's session.
      const personas = yield* fs.makeTempDirectoryScoped({ prefix: "editor-personas-" });
      const memo = yield* Layer.makeMemoMap;
      yield* Layer.buildWithMemoMap(layerReaderDatabase, memo, yield* Effect.scope);
      const boot = () =>
        Layer.fromBuild((_, scope) => Layer.buildWithMemoMap(productionPiLayer(pi), memo, scope));
      const first = yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        yield* (yield* ProjectService).create({
          commandId: CommandId.make("create-editor-restart"),
          projectId,
          title: "Restart",
          workspaceRoot: directory,
        });
        const { bot, mainConversation } = yield* (yield* BotService).createBot({
          name: "Reader",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const { botId } = bot;
        const { conversationId } = mainConversation;
        expect((yield* grantProject("restart-grant", { botId, projectId })).outcome.kind).toBe(
          "success",
        );
        // The test server's scratch directory dies at shutdown. Bind the Main to
        // the scoped managed project, which survives both host instances.
        const sql = yield* SqlClient.SqlClient;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now);
            const { binding } = yield* insertMainBindingInTx({
              bindingId: BindingId.make("binding:editor-restart"),
              conversationId,
              botId,
              cwd: directory,
              threadId,
              projectId,
              now,
              generation: yield* nextMainGenerationInTx(conversationId),
            });
            yield* switchMainPointerInTx(binding, undefined, now);
          }),
        );
        const { wait } = yield* editorSender(botId, target);
        const run = yield* wait("Review this excerpt once");
        expect(run.status).toBe("completed");
        expect(pi.endpoint.requests).toHaveLength(1);
        expect(pi.endpoint.requests[0]!.rawBody).toContain(secret);
        const history = yield* (yield* ProjectionStoreV2).getThreadProjection(threadId);
        const native = history.providerThreads.find(({ id }) => id === run.providerThreadId)
          ?.nativeThreadRef?.nativeId;
        if (!native) throw new Error("Expected persisted Pi session");
        expect(yield* fs.readFileString(native)).not.toContain(secret);
        yield* fs.copy(personaRootFromStateDir(path, (yield* ServerConfig).stateDir), personas);
        return { botId, native, runId: run.id, sink: yield* EventSinkV2 };
      }).pipe(Effect.scoped, Effect.provide(boot()));

      yield* Effect.gen(function* () {
        expect(yield* EventSinkV2).not.toBe(first.sink);
        yield* fs.copy(personas, personaRootFromStateDir(path, (yield* ServerConfig).stateDir));
        const store = yield* ProjectionStoreV2;
        const restored = yield* store.getThreadProjection(threadId);
        expect(restored.runs.at(-1)?.id).toBe(first.runId);
        // The first runtime may have stopped during checkpoint.capture after the
        // terminal Run event. Reconcile process-owned work before accepting sends.
        yield* (yield* ProviderRuntimeRecoveryService).recover;
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const { wait } = yield* editorSender(first.botId, target);
        expect((yield* wait("Follow up after restart", false)).status).toBe("completed");
        expect(pi.endpoint.requests).toHaveLength(2);
        expect(pi.endpoint.requests[1]!.rawBody).toContain(publicReply);
        expect((yield* wait("/compact", false)).status).toBe("completed");
        const compacted = pi.endpoint.requests.slice(2);
        expect(compacted.some(({ rawBody }) => rawBody.includes(publicReply))).toBe(true);
        const native = yield* fs.readFileString(first.native);
        expect(native).toContain(summary);
        expect(native).not.toContain(secret);
        const question = "Continue after compaction";
        expect((yield* wait(question, false)).status).toBe("completed");
        expect(pi.endpoint.requestCount).toBe(3 + compacted.length);
        const last = pi.endpoint.requests.at(-1)!.rawBody;
        expect(last).toContain(question);
        expect(last).toContain(summary);
        for (const request of pi.endpoint.requests.slice(1)) {
          expect(request.rawBody).not.toContain(secret);
        }
      }).pipe(Effect.scoped, Effect.provide(boot()));
    }).pipe(Effect.provide(piTestServices)),
);

it.live("limits a personal workbench selection to its owner's single Main question", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: [
        { chunks: [{ text: "Read." }] },
        { chunks: [{ text: "Next." }] },
        { chunks: [{ text: "Rewritten.\nAnother line." }] },
      ],
    });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const bots = yield* BotService;
      const create = (name: string) =>
        bots.createBot({
          name,
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
      const { bot } = yield* create("Author");
      const { bot: other } = yield* create("Reader");
      const { baseDir } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = path.join(baseDir, "documents", bot.botId);
      yield* fs.makeDirectory(dir, { recursive: true });
      const file = path.join(dir, "private-title.md");
      const marker = "selected-workbench-73";
      const saved = yield* workbenchDocuments({
        action: "create",
        name: "private-title.md",
        botId: bot.botId,
        contents: marker + "\nnever-disclose-73",
      });
      if (saved.kind !== "saved") return yield* Effect.die(saved);
      const { documentId } = saved.document;
      const target = yield* decodeDisclosure({
        documentId,
        ownerBotId: bot.botId,
        revision: yield* Effect.promise(() => readContentRevision(file)),
        selection: { from: 0, to: marker.length },
        includeName: false,
        diagnostics: false,
      });
      const { ask, wait } = yield* editorSender(bot.botId, target);
      expect((yield* ask(other.botId, "Read another Bot's document")).outcome.kind).toBe("error");
      expect(pi.endpoint.requestCount).toBe(0);
      const question = yield* wait("Check this paragraph");
      expect(question.status).toBe("completed");
      expect(pi.endpoint.requests[0]!.rawBody).toContain(marker);
      expect(pi.endpoint.requests[0]!.rawBody).not.toContain("never-disclose-73");
      expect(pi.endpoint.requests[0]!.rawBody).not.toContain("private-title.md");
      expect((yield* wait("Other topic", false)).status).toBe("completed");
      expect(pi.endpoint.requests[1]!.rawBody).not.toContain(marker);
      const principal = verifyHumanOperatePrincipal({
        sessionId: "editor-human",
        subject: "owner",
        scopes: [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthFilesystemReadScope,
          AuthFilesystemWriteScope,
        ],
      })!;
      const apply = {
        action: "applyReply",
        documentId,
        expectedDigest: saved.digest,
        expectedMtimeNs: saved.mtimeNs,
        mode: { kind: "commit", editor: "clean" },
        protectedLines: [],
        runId: question.id,
      } as const;
      expect(yield* workbenchDocuments(apply, principal)).toEqual({ kind: "denied" });
      const editor = yield* editorSender(
        bot.botId,
        yield* decodeDisclosure({
          ...target,
          replaceSelection: true,
        }),
      );
      const edit = yield* editor.wait("Rewrite the selection and return only replacement text");
      const request = { ...apply, runId: edit.id };
      const sql = yield* SqlClient.SqlClient;
      const [reply] = yield* sql<{ messageId: MessageId }>`SELECT message_id AS messageId
        FROM exodus_messages WHERE run_id=${edit.id} AND role='assistant'`;
      expect(
        yield* workbenchDocuments(
          {
            action: "delivery",
            source: {
              sourceId: mainReplySourceId(reply!.messageId),
              revision: Revision.make(1),
            },
          },
          principal,
        ),
      ).toMatchObject({ kind: "delivery", reply: { documentId, runId: edit.id } });
      expect(
        yield* workbenchDocuments(
          { ...request, mode: { kind: "preview", draft: marker + "\nnever-disclose-73" } },
          principal,
        ),
      ).toMatchObject({
        kind: "preview",
        contents: "Rewritten.\nAnother line.\nnever-disclose-73",
      });
      expect(
        yield* workbenchDocuments(
          { ...request, mode: { kind: "commit", editor: "taken_over" } },
          principal,
        ),
      ).toEqual({ kind: "paused" });
      const applied = yield* workbenchDocuments(request, principal);
      expect(applied.kind).toBe("revised");
      expect(yield* workbenchDocuments({ action: "history", documentId })).toMatchObject({
        edits: [{ runId: edit.id, beforeDigest: saved.digest }],
      });
      expect(yield* fs.readFileString(file)).toBe("Rewritten.\nAnother line.\nnever-disclose-73");
      expect(yield* workbenchDocuments(request, principal)).toEqual(applied);
      if (applied.kind !== "revised") return yield* Effect.die(applied);
      const undo = yield* workbenchDocuments({
        action: "undo",
        documentId,
        beforeDigest: saved.digest,
        afterDigest: applied.digest,
        expectedDigest: applied.digest,
        expectedMtimeNs: applied.mtimeNs,
        protectedLines: [],
        mode: apply.mode,
      });
      if (undo.kind !== "revised") return yield* Effect.die(undo);
      expect(undo.digest).toBe(saved.digest);
      expect(
        yield* workbenchDocuments({ ...request, expectedMtimeNs: undo.mtimeNs }, principal),
      ).toEqual({ kind: "conflict" });
      yield* fs.writeFileString(file, "different");
      expect((yield* wait("Stale selection")).status).toBe("failed");
      expect(pi.endpoint.requestCount).toBe(3);
    }).pipe(Effect.provide(documentFiles().pipe(Layer.provideMerge(productionPiLayer(pi)))));
  }).pipe(Effect.provide(piTestServices)),
);
