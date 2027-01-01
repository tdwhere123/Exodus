import { verifyPersonalReadRoot } from "../../../src/conversation/segment/personal-read/personalReadFolderPolicy.ts";
import { ServerEnvironment } from "../../../src/platform/identity/ServerEnvironmentTag.ts";
import {
  AutomationDraftProposalResult,
  AutomationOwnedRulesResult,
  AutomationProposalInput,
} from "@exodus/contracts/automation";
import {
  readObservationRuleInTx,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { listAutomationGrantsInTx } from "../../../src/automation/rule/automationRuleActivation.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import {
  readAutomationDraft,
  decideAutomationDraft,
} from "../../../src/automation/rule/automationDraftProposal.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact at registration.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import { BotHistorySearchResult } from "@exodus/contracts/conversation";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { CommandId, ProjectId, RequestId } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ChatAttachmentId } from "@exodus/contracts/content";
import { rowsToXlsx } from "../../../src/content/conversion/spreadsheet.ts";
import { createAttachmentId } from "../../../src/content/attachment/attachmentStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { readCurrentMainBindingInTx } from "../../../src/conversation/main/mainStore.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import { projectTurnItemForWire } from "../../../src/execution/history/WireProjection.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { makeTurnItemQuery } from "../../../src/execution/threads/ThreadHistory.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  declaredMainTools,
  installedMainPrompt,
  installedMainReplies,
  mainToolReply,
  mainToolResult,
  verifyInstalledMainTools,
} from "../model/installedMainTools.ts";
import { mainToolAdapters, mainToolsPrincipal, startMainTools } from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeAutomationProposal = Schema.decodeUnknownSync(AutomationDraftProposalResult);
const decodeOwnedRules = Schema.decodeUnknownSync(AutomationOwnedRulesResult);
const decodeEditInput = Schema.decodeUnknownSync(AutomationProposalInput, {
  onExcessProperty: "error",
});
const decodeHistory = Schema.decodeEffect(Schema.fromJsonString(BotHistorySearchResult));
const mcp = (name: string) => `mcp__exodus__${name}`;
const done = { chunks: [{ text: "Finished the requested inspection." }] };
const listArguments = { snapshotId: null, progress: null, next: null };

it.live("runs the installed desktop tool sequence in one fresh, projectless Main turn", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const { bot } = yield* (yield* BotService).createBot({
        name: "Maple",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      pi.endpoint.enqueue(...installedMainReplies("Inspection complete."));
      const turn = yield* send("inspect-installed-main", {
        botId: bot.botId,
        text: installedMainPrompt,
      });
      expect(turn.projectId).toBeNull();
      // Installed journeys check their real host. This fixture supplies known inventory.
      verifyInstalledMainTools(pi.endpoint, "linux", "x64");
      // The installers reopen the same thread and expect a single exchange despite tool calls.
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql`
        SELECT role, streaming, json_extract(payload_json, '$.text') AS text
        FROM exodus_messages WHERE thread_id = ${turn.threadId} ORDER BY role
      `;
      expect(rows).toEqual([
        { role: "assistant", streaming: 0, text: "Inspection complete." },
        { role: "user", streaming: 0, text: installedMainPrompt },
      ]);
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("writes and edits strictly within an owned personal Main scratch directory", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const { bot } = yield* (yield* BotService).createBot({
        name: "Maple",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      pi.endpoint.enqueue(
        mainToolReply("create-personal-note", "write", {
          path: "review-note.txt",
          content: "Meet at noon.\n",
        }),
        mainToolReply("edit-personal-note", "edit", {
          path: "review-note.txt",
          edits: [{ oldText: "noon", newText: "dusk" }],
        }),
        mainToolReply("read-personal-note", "read", { path: "review-note.txt" }),
        done,
      );
      const turn = yield* send("update-personal-notes", {
        botId: bot.botId,
        text: "Update our personal note.",
      });
      expect(turn.projectId).toBeNull();
      expect(turn.snapshot.workspaceIdentity.cwdSource).toBe("worktreePath");
      expect(declaredMainTools(turn.requests[0]!.body)).toEqual(
        expect.arrayContaining(["write", "edit"]),
      );
      expect(mainToolResult(turn.requests[1]!.body, "create-personal-note")).toMatch(/wrote/i);
      expect(mainToolResult(turn.requests[2]!.body, "edit-personal-note")).toMatch(
        /replaced|edited/i,
      );
      expect(mainToolResult(turn.requests[3]!.body, "read-personal-note")).toContain(
        "Meet at dusk.",
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(
        yield* fs.readFileString(path.join(turn.snapshot.workspaceIdentity.cwd, "review-note.txt")),
      ).toBe("Meet at dusk.\n");
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("writes and edits in an authorized project without moving projectless Main", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const { bot } = yield* (yield* BotService).createBot({
        name: "Maple",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      const projectId = ProjectId.make("project-notes");
      yield* (yield* ProjectService).create({
        commandId: CommandId.make("create-notes"),
        projectId,
        title: "Notes",
        workspaceRoot: pi.cwd,
      });
      expect(
        (yield* grantProject("grant-notes", {
          botId: bot.botId,
          projectId,
          access: "work",
        })).outcome.kind,
      ).toBe("success");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const note = path.join(yield* fs.realPath(pi.cwd), "资料 夹", "行程.txt");
      pi.endpoint.enqueue(
        mainToolReply("create-note", "write", { path: note, content: "Meet at noon.\n" }),
        mainToolReply("edit-note", "edit", {
          path: note,
          edits: [{ oldText: "noon", newText: "dusk" }],
        }),
        mainToolReply("read-note", "read", { path: note }),
        done,
      );
      const turn = yield* send("update-notes", {
        botId: bot.botId,
        text: "Update the project note",
      });
      expect(turn.projectId).toBeNull();
      expect(declaredMainTools(turn.requests[0]!.body)).toEqual(
        expect.arrayContaining(["write", "edit"]),
      );
      expect(mainToolResult(turn.requests[1]!.body, "create-note")).toMatch(/wrote/i);
      expect(mainToolResult(turn.requests[2]!.body, "edit-note")).toMatch(/replaced|edited/i);
      expect(mainToolResult(turn.requests[3]!.body, "read-note")).toContain("Meet at dusk.");
      expect(yield* fs.readFileString(note)).toBe("Meet at dusk.\n");
      // A projectless Main has no Git checkpoint. The real Pi edit result must
      // still round-trip through its compact timeline item and on-demand receipt.
      const projections = yield* ProjectionStoreV2;
      const projection = yield* projections.getThreadProjection(turn.threadId);
      const getTurnItem = makeTurnItemQuery(projections.getTurnItem);
      const edit = projection.turnItems.find(
        (item) => item.type === "file_change" && item.title === "edit",
      );
      assert.isDefined(edit);
      expect(projectTurnItemForWire(edit)).not.toHaveProperty("diffStr");
      const receipt = yield* getTurnItem({ threadId: turn.threadId, itemId: edit.id });
      expect(receipt.item).toMatchObject({
        type: "file_change",
        status: "completed",
        fileName: note,
        diffStr: expect.stringContaining("-Meet at noon.\n+Meet at dusk.\n"),
      });
      const write = projection.turnItems.find(
        (item) => item.type === "file_change" && item.title === "write",
      );
      assert.isDefined(write);
      expect(
        (yield* getTurnItem({ threadId: turn.threadId, itemId: write.id })).item,
      ).not.toHaveProperty("diffStr");
      expect(yield* readCurrentMainBindingInTx(turn.conversationId)).toMatchObject({
        bindingId: turn.bindingId,
        projectId: null,
      });
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "reads workbook rows through real Pi in projectless Main, read-only grants and turn attachments",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const projectId = ProjectId.make("workbook-read-only");
        yield* (yield* ProjectService).create({
          commandId: CommandId.make("create-workbooks"),
          projectId,
          title: "Reports",
          workspaceRoot: pi.cwd,
        });
        expect(
          (yield* grantProject("grant-read-workbooks", {
            botId: bot.botId,
            projectId,
            access: "read",
          })).outcome.kind,
        ).toBe("success");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        pi.endpoint.enqueue(done);
        const initial = yield* send("open-workbook-chat", { botId: bot.botId, text: "Hello" });
        const binding = yield* readCurrentMainBindingInTx(initial.conversationId);
        assert.isDefined(binding);
        const file = path.join(yield* fs.realPath(pi.cwd), "数据.xlsx");
        const projectBytes = rowsToXlsx([
          ["SKU", "value"],
          ["绿茶", 12],
        ]);
        yield* fs.writeFile(file, projectBytes);
        // Unmanaged sibling is not a cache and must never substitute for original bytes.
        yield* fs.writeFileString(file + ".txt", "wrong cached workbook");
        const note = path.join(binding.cwd, "notes.xlsx");
        yield* fs.writeFile(note, rowsToXlsx([["scratch-only"]]));
        const attached = rowsToXlsx([["receipt-only"], ["verified", 35]]);
        const id = ChatAttachmentId.make(createAttachmentId(initial.threadId, ".xlsx")!);
        yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
        yield* fs.writeFile(path.join(config.attachmentsDir, id + ".xlsx"), attached);
        const page = (key: string, filePath: string, row: number) =>
          mainToolReply(key, "read", { path: filePath, sheet: "Sheet1", offset: row, limit: 1 });
        pi.endpoint.enqueue(
          page("project-book", file, 2),
          page("scratch-book", note, 1),
          page("attached-book", "attachment:" + id, 2),
          done,
        );
        const turn = yield* send("read-workbooks", {
          botId: bot.botId,
          text: "Read these workbooks.",
          attachments: [
            {
              type: "file",
              id,
              name: "本期资料.xlsx",
              mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              sizeBytes: attached.length,
            },
          ],
        });
        expect(turn.projectId).toBeNull();
        expect(mainToolResult(turn.requests[1]!.body, "project-book")).toContain("绿茶");
        expect(mainToolResult(turn.requests[2]!.body, "scratch-book")).toContain("scratch-only");
        expect(mainToolResult(turn.requests[3]!.body, "attached-book")).toContain("verified");
        expect(mainToolResult(turn.requests[3]!.body, "attached-book")).not.toContain(
          "receipt-only",
        );
        expect(Buffer.from(yield* fs.readFile(file))).toEqual(projectBytes);
        expect(yield* fs.readFileString(file + ".txt")).toBe("wrong cached workbook");
        pi.endpoint.enqueue(page("old-attachment", "attachment:" + id, 2), done);
        const next = yield* send("missing-workbook", {
          botId: bot.botId,
          text: "No file attached this time.",
        });
        const refusal = mainToolResult(next.requests[1]!.body, "old-attachment");
        expect(refusal).toMatch(/denied|unavailable/i);
        expect(refusal).not.toContain("verified");
        // Even an explicit attachment cannot silently replace previously receipted bytes.
        yield* fs.writeFile(
          path.join(config.attachmentsDir, id + ".xlsx"),
          rowsToXlsx([["modified-private-value"]]),
        );
        pi.endpoint.enqueue(page("changed-attachment", "attachment:" + id, 1), done);
        const changed = yield* send("changed-workbook", {
          botId: bot.botId,
          text: "Check the same receipt.",
          attachments: [
            {
              type: "file",
              id,
              name: "本期资料.xlsx",
              mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              sizeBytes: attached.length,
            },
          ],
        });
        const mismatch = mainToolResult(changed.requests[1]!.body, "changed-attachment");
        expect(mismatch).toMatch(/denied|unavailable/i);
        expect(mismatch).not.toContain("modified-private-value");
      }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live("lists and reads a Unicode filename in Main scratch without granting a project", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ bundledDefaults: true });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { send } = yield* startMainTools(pi);
      const { bot } = yield* (yield* BotService).createBot({
        name: "Maple",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      pi.endpoint.enqueue(done);
      const initial = yield* send("start-scratch", { botId: bot.botId, text: "Hello" });
      const binding = yield* readCurrentMainBindingInTx(initial.conversationId);
      assert.isDefined(binding);
      expect(binding.projectId).toBeNull();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: binding.cwd,
        prefix: "资料 ",
      });
      const note = "会议 记录.txt";
      yield* fs.writeFileString(
        path.join(directory, note),
        "Maple agreed to bring a blue compass.",
      );
      const folder = path.basename(directory);
      pi.endpoint.enqueue(
        mainToolReply("list-folder", "ls", { path: folder }),
        mainToolReply("read-note", "read", { path: path.join(folder, note) }),
        mainToolReply("read-folder", "read", { path: folder }),
        done,
      );
      const turn = yield* send("inspect-scratch", {
        botId: bot.botId,
        text: "Check my meeting note",
      });
      expect(turn.bindingId).toBe(binding.bindingId);
      expect(turn.projectId).toBeNull();
      expect(declaredMainTools(turn.requests[0]!.body)).toEqual(
        expect.arrayContaining(["read", "ls"]),
      );
      expect(mainToolResult(turn.requests[1]!.body, "list-folder")).toContain(note);
      expect(mainToolResult(turn.requests[2]!.body, "read-note")).toContain("blue compass");
      expect(mainToolResult(turn.requests[3]!.body, "read-folder")).toMatch(
        /directory|regular file|EISDIR/i,
      );
      expect(yield* readCurrentMainBindingInTx(initial.conversationId)).toMatchObject({
        bindingId: binding.bindingId,
        projectId: null,
      });
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);

it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "searches Main scratch with installed tools and keeps reading when a search dependency is absent",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const { bot } = yield* (yield* BotService).createBot({
          name: "River",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        pi.endpoint.enqueue(done);
        const initial = yield* send("prepare-search", { botId: bot.botId, text: "Hello" });
        const binding = yield* readCurrentMainBindingInTx(initial.conversationId);
        assert.isDefined(binding);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ directory: binding.cwd, prefix: "资料 " });
        const folder = path.basename(dir);
        const note = "路线 笔记.txt";
        yield* fs.writeFileString(path.join(dir, note), "Meet by the cedar bridge.");
        pi.endpoint.enqueue(
          mainToolReply("search-text", "grep", { path: folder, pattern: "cedar" }),
          mainToolReply("search-name", "find", { path: folder, pattern: "*.txt" }),
          mainToolReply("read-after-search", "read", { path: path.join(folder, note) }),
          done,
        );
        const turn = yield* send("search-scratch", { botId: bot.botId, text: "Find the route." });
        expect(turn.bindingId).toBe(binding.bindingId);
        expect(turn.projectId).toBeNull();
        expect(declaredMainTools(turn.requests[0]!.body)).toEqual(
          expect.arrayContaining(["grep", "find", "read"]),
        );
        const installed = (...names: string[]) =>
          pi.pathEntries.some((root) =>
            names.some((name) => NodeFS.existsSync(path.join(root, name))),
          );
        const grep = mainToolResult(turn.requests[1]!.body, "search-text");
        if (installed("rg")) {
          expect(grep).toContain(note);
          expect(grep).toContain("cedar bridge");
        } else expect(grep).toContain("ripgrep (rg) is not available");
        const find = mainToolResult(turn.requests[2]!.body, "search-name");
        expect(find).toContain(installed("fd", "fdfind") ? note : "fd is not available");
        expect(mainToolResult(turn.requests[3]!.body, "read-after-search")).toContain(
          "cedar bridge",
        );
        expect(yield* fs.exists(path.join(pi.agentDir, "bin", "fd"))).toBe(false);
        expect(yield* fs.exists(path.join(pi.agentDir, "bin", "rg"))).toBe(false);
      }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
    }).pipe(Effect.provide(piTestServices)),
);

const shared = {
  title: "Shared lake walk",
  goal: "Bring the amber thermos",
  decisions: "",
  progress: "",
  next: "Saturday",
  questions: [],
};

it.live(
  "admits projectless Main tools in production and discovers only the shared matter snapshot",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const privateGoal = "Private cedar cabin destination";
        const unsharedTitle = "Unshared mountain route";
        yield* changeMatter(mainToolsPrincipal, {
          action: "organize",
          requestId: RequestId.make("main-tools-unshared"),
          draft: { text: { ...shared, title: unsharedTitle }, sources: [], documentIds: [] },
        });
        const matter = yield* changeMatter(mainToolsPrincipal, {
          action: "organize",
          requestId: RequestId.make("main-tools-organize"),
          draft: { text: { ...shared, goal: privateGoal }, sources: [], documentIds: [] },
        });
        yield* changeMatter(mainToolsPrincipal, {
          action: "share",
          requestId: RequestId.make("main-tools-share"),
          matterId: matter.matterId,
          expectedVersion: matter.version,
          botId: bot.botId,
          text: shared,
        });
        const opened = yield* queryMatters(mainToolsPrincipal, {
          action: "open",
          matterId: matter.matterId,
        });
        if (opened.kind !== "open" || !opened.shares[0]) throw new Error("Missing shared snapshot");
        const snapshotId = opened.shares[0].snapshotId;
        pi.endpoint.enqueue(
          mainToolReply("find-matters", "tool_search", { query: "exodus_matters" }),
          mainToolReply("list-matters", mcp("exodus_matters"), listArguments),
          mainToolReply("read-matter", mcp("exodus_matters"), { ...listArguments, snapshotId }),
          done,
        );
        const turn = yield* send("inspect-shared-matter", {
          botId: bot.botId,
          text: "Find and read the matter shared with you.",
        });
        expect(turn.projectId).toBeNull();
        expect(turn.requests).toHaveLength(4);
        expect(pi.launches.length).toBeGreaterThan(0);
        const first = declaredMainTools(turn.requests[0]!.body);
        expect(first).toEqual(
          expect.arrayContaining([
            "tool_search",
            mcp("exodus_history_search"),
            mcp("exodus_continue_context"),
            mcp("exodus_hosts_list"),
          ]),
        );
        for (const name of ["exodus_matters", "exodus_environment_read", "exodus_ui"]) {
          expect(turn.snapshot.allowedToolIds).toContain(mcp(name));
          expect(first).not.toContain(mcp(name));
        }
        expect(first).not.toContain(mcp("exodus_thread_read"));
        expect(declaredMainTools(turn.requests[1]!.body)).toContain(mcp("exodus_matters"));
        const listed = mainToolResult(turn.requests[2]!.body, "list-matters");
        expect(JSON.parse(listed)).toEqual([
          { snapshotId, title: shared.title, text: null, pending: false },
        ]);
        expect(mainToolResult(turn.requests[3]!.body, "read-matter")).toContain(shared.goal);
        for (const request of turn.requests) {
          expect(request.rawBody).not.toContain(privateGoal);
          expect(request.rawBody).not.toContain(unsharedTitle);
        }

        const { bot: stranger } = yield* (yield* BotService).createBot({
          name: "Birch",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        pi.endpoint.enqueue(
          mainToolReply("empty-find", "tool_search", { query: "exodus_matters" }),
          mainToolReply("empty-list", mcp("exodus_matters"), listArguments),
          mainToolReply("foreign-read", mcp("exodus_matters"), { ...listArguments, snapshotId }),
          done,
        );
        const empty = yield* send("no-shares", {
          botId: stranger.botId,
          text: "List our shared matters.",
        });
        expect(empty.requests).toHaveLength(4);
        expect(JSON.parse(mainToolResult(empty.requests[2]!.body, "empty-list"))).toEqual([]);
        expect(mainToolResult(empty.requests[3]!.body, "foreign-read")).toContain(
          "Use a current Main share with no conflicting pending suggestion.",
        );
        for (const request of empty.requests) {
          expect(request.rawBody).not.toContain(shared.title);
          expect(request.rawBody).not.toContain(shared.goal);
        }

        yield* changeMatter(mainToolsPrincipal, {
          action: "revoke",
          requestId: RequestId.make("main-tools-revoke"),
          matterId: matter.matterId,
          botId: bot.botId,
          expectedVersion: opened.card.version,
        });
        const withdrawn = yield* queryMatters(mainToolsPrincipal, {
          action: "open",
          matterId: matter.matterId,
        });
        pi.endpoint.enqueue(
          mainToolReply("revoked-find", "tool_search", { query: "exodus_matters" }),
          mainToolReply("revoked-list", mcp("exodus_matters"), listArguments),
          mainToolReply("revoked-read", mcp("exodus_matters"), { ...listArguments, snapshotId }),
          mainToolReply("revoked-propose", mcp("exodus_matters"), {
            snapshotId,
            progress: "This must not be persisted",
            next: null,
          }),
          done,
        );
        const revoked = yield* send("revoked-share", {
          botId: bot.botId,
          text: "Check the previous share again.",
        });
        expect(revoked.requests).toHaveLength(5);
        expect(JSON.parse(mainToolResult(revoked.requests[2]!.body, "revoked-list"))).toEqual([]);
        for (const [index, id] of [
          [3, "revoked-read"],
          [4, "revoked-propose"],
        ] as const) {
          expect(mainToolResult(revoked.requests[index]!.body, id)).toContain(
            "Use a current Main share with no conflicting pending suggestion.",
          );
        }
        expect(
          yield* queryMatters(mainToolsPrincipal, { action: "open", matterId: matter.matterId }),
        ).toEqual(withdrawn);
        // Old authorized results remain in this Bot's history; compare the new results above.
        pi.endpoint.enqueue(done);
        const textOnly = yield* send("draft-without-tools", {
          botId: bot.botId,
          text: "Draft a short plain response.",
          documentDraft: true,
        });
        expect(textOnly.requests).toHaveLength(1);
        expect(textOnly.snapshot.allowedToolIds).toEqual([]);
        expect(declaredMainTools(textOnly.requests[0]!.body)).toEqual([]);
      }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "returns only owned history and available hosts and discovers environment and UI through Main",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const bots = yield* BotService;
        const selection = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;
        const { bot } = yield* bots.createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: selection,
        });
        const { bot: other } = yield* bots.createBot({
          name: "Birch",
          identityColor: "sage",
          defaultModel: selection,
        });
        const query = "cedar-history-marker";
        const visible = `${query}: Bring the amber thermos`;
        const hidden = `${query}: Private cobalt cabin`;
        pi.endpoint.enqueue(done);
        const previous = yield* send("seed-visible-history", { botId: bot.botId, text: visible });
        pi.endpoint.enqueue(done);
        yield* send("seed-hidden-history", { botId: other.botId, text: hidden });
        const nodes = [
          ["text", { id: "inspection", text: "Shared matters and current environment" }],
        ];
        pi.endpoint.enqueue(
          mainToolReply("history", mcp("exodus_history_search"), { query }),
          mainToolReply("hosts", mcp("exodus_hosts_list")),
          mainToolReply("find-environment", "tool_search", { query: "exodus_environment_read" }),
          mainToolReply("environment", mcp("exodus_environment_read")),
          mainToolReply("find-ui", "tool_search", { query: "exodus_ui" }),
          mainToolReply("create-card", mcp("exodus_ui"), { title: "Inspection card", nodes }),
          done,
        );
        const turn = yield* send("inspect-history-hosts-environment", {
          botId: bot.botId,
          text: "Find our earlier discussion, list available devices and show the current environment as a card.",
        });
        expect(turn.projectId).toBeNull();
        expect(turn.requests).toHaveLength(7);
        const first = declaredMainTools(turn.requests[0]!.body);
        expect(first).toEqual(
          expect.arrayContaining([
            mcp("exodus_history_search"),
            mcp("exodus_continue_context"),
            mcp("exodus_hosts_list"),
            "tool_search",
          ]),
        );
        for (const name of ["exodus_environment_read", "exodus_ui"]) {
          expect(first).not.toContain(mcp(name));
          expect(turn.snapshot.allowedToolIds).toContain(mcp(name));
        }
        const history = yield* decodeHistory(mainToolResult(turn.requests[1]!.body, "history"));
        expect(history.totalHits).toBe(1);
        expect(history.hits).toEqual([
          expect.objectContaining({
            conversationId: previous.conversationId,
            messageId: previous.messageId,
            snippet: expect.stringContaining(visible),
          }),
        ]);
        const hosts = JSON.parse(mainToolResult(turn.requests[2]!.body, "hosts"));
        expect(hosts).toEqual({
          hosts: [
            {
              environmentId: "local",
              label: "Isolated local host",
              access: "local",
              presence: "online",
              os: "linux",
              arch: "x64",
              piReadiness: "ready",
              projects: [],
              resources: null,
            },
          ],
          localReadRoots: [],
        });
        expect(declaredMainTools(turn.requests[3]!.body)).toContain(mcp("exodus_environment_read"));
        expect(JSON.parse(mainToolResult(turn.requests[4]!.body, "environment"))).toMatchObject({
          environmentId: "production-runtime-test",
          label: "Isolated environment fixture",
          platform: { os: "linux", arch: "x64" },
        });
        expect(declaredMainTools(turn.requests[5]!.body)).toContain(mcp("exodus_ui"));
        const receipt = JSON.parse(mainToolResult(turn.requests[6]!.body, "create-card"));
        expect(receipt).toMatchObject({ viewId: expect.any(String), summary: "1 component ready" });
        const views = yield* (yield* RichContentService).listConversationViews(
          turn.conversationId,
          undefined,
          { principal: mainToolsPrincipal },
        );
        expect(views).toEqual([
          expect.objectContaining({ viewId: receipt.viewId, title: "Inspection card", nodes }),
        ]);
        for (const request of turn.requests) {
          expect(request.rawBody).not.toContain(hidden);
          expect(request.rawBody).not.toContain(other.botId);
          expect(request.rawBody).not.toContain("ungranted-remote-host");
          expect(request.rawBody).not.toContain("Unshared remote host");
        }
      }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "proposes personal host and schedule observations through real Pi without enabling work or disclosure",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Rowan",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const sql = yield* SqlClient.SqlClient;
        const counts = sql<{
          readonly rules: number;
          readonly subscriptions: number;
          readonly grants: number;
          readonly disclosures: number;
        }>`
          SELECT (SELECT COUNT(*) FROM exodus_observation_rules) AS rules,
            (SELECT COUNT(*) FROM exodus_observation_subscriptions) AS subscriptions,
            (SELECT COUNT(*) FROM exodus_automation_grants) AS grants,
            (SELECT COUNT(*) FROM exodus_source_disclosure_grants) AS disclosures
        `;
        const before = yield* counts;
        const condition = {
          belowBytes: 1_073_741_824,
          belowSeconds: 60,
          recoverBytes: 2_147_483_648,
          recoverSeconds: 30,
        };
        const host = {
          observe: {
            title: "Local memory",
            source: { kind: "host_perception", condition },
          },
        };
        const time = {
          observe: {
            title: "Daily occurrence",
            source: { kind: "schedule", schedule: { type: "interval", everyMs: 3_600_000 } },
          },
        };
        const notices = {
          observe: {
            title: "Host notices",
            source: { kind: "host_perception", condition: "notices" },
          },
        };
        for (const invalid of [
          { ...host, inspectOwned: true },
          { ...time, execution: { kind: "bot_worker", prompt: "Read files" } },
          { observe: { ...host.observe, ownerId: "other" } },
          { observe: { title: "Webhook", source: { kind: "webhook" } } },
          {
            observe: {
              ...host.observe,
              source: {
                kind: "host_perception",
                condition: { ...condition, recoverBytes: condition.belowBytes },
              },
            },
          },
          {
            observe: {
              ...time.observe,
              source: { kind: "schedule", schedule: { type: "interval", everyMs: 59_999 } },
            },
          },
        ]) {
          expect(() => decodeEditInput(invalid)).toThrow();
        }
        pi.endpoint.enqueue(
          mainToolReply("find-observe", "tool_search", { query: "exodus_automation_propose" }),
          mainToolReply("host-watch", mcp("exodus_automation_propose"), host),
          mainToolReply("schedule-watch", mcp("exodus_automation_propose"), time),
          mainToolReply("reject-watch", mcp("exodus_automation_propose"), notices),
          done,
        );
        const turn = yield* send("propose-observations", {
          botId: bot.botId,
          text: "Prepare these personal listeners without running any automatic work.",
        });
        const pendingHost = decodeAutomationProposal(
          JSON.parse(mainToolResult(turn.requests[2]!.body, "host-watch")),
        );
        const pendingSchedule = decodeAutomationProposal(
          JSON.parse(mainToolResult(turn.requests[3]!.body, "schedule-watch")),
        );
        const pendingReject = decodeAutomationProposal(
          JSON.parse(mainToolResult(turn.requests[4]!.body, "reject-watch")),
        );
        expect(yield* counts).toEqual(before);
        const draft = yield* readAutomationDraft(pendingHost.ref, mainToolsPrincipal);
        expect(draft.decision).toBeNull();
        expect(draft.ruleStatus).toBeNull();
        assert("observe" in draft);
        expect(draft.observe).toEqual(host.observe);
        const reader = verifyHumanReadPrincipal({
          sessionId: mainToolsPrincipal.sessionId,
          subject: mainToolsPrincipal.subject,
          scopes: [AuthOrchestrationReadScope],
        });
        assert(reader);
        expect(yield* Effect.isFailure(decideAutomationDraft(pendingHost.ref, reader, true))).toBe(
          true,
        );
        const declined = yield* decideAutomationDraft(pendingReject.ref, mainToolsPrincipal, false);
        expect(declined.status).toBe("rejected");
        expect(yield* decideAutomationDraft(pendingReject.ref, mainToolsPrincipal, false)).toEqual(
          declined,
        );
        expect(
          yield* Effect.isFailure(
            decideAutomationDraft(pendingReject.ref, mainToolsPrincipal, true),
          ),
        ).toBe(true);
        expect(yield* counts).toEqual(before);
        const expectedOwner = {
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
        };
        const savedHost = yield* decideAutomationDraft(pendingHost.ref, mainToolsPrincipal, true);
        assert(savedHost.status === "subscribed");
        expect(yield* readSubscriptionInTx(savedHost.subscriptionId)).toMatchObject({
          ...expectedOwner,
          sourceKind: "builtin.host-perception",
          targetKey: "local-host",
          credentialScopeKey: "host:local",
          filterDigest: "memory:v1:1073741824:60:2147483648:30",
          schedule: null,
          version: savedHost.version,
        });
        const savedSchedule = yield* decideAutomationDraft(
          pendingSchedule.ref,
          mainToolsPrincipal,
          true,
        );
        assert(savedSchedule.status === "subscribed");
        expect(yield* readSubscriptionInTx(savedSchedule.subscriptionId)).toMatchObject({
          ...expectedOwner,
          sourceKind: "builtin.schedule",
          targetKey: time.observe.title,
          schedule: time.observe.source.schedule,
          nextDueAt: expect.any(String),
          version: savedSchedule.version,
        });
        expect(yield* decideAutomationDraft(pendingHost.ref, mainToolsPrincipal, true)).toEqual(
          savedHost,
        );
        expect(yield* decideAutomationDraft(pendingSchedule.ref, mainToolsPrincipal, true)).toEqual(
          savedSchedule,
        );
        expect(
          yield* Effect.isFailure(
            decideAutomationDraft(pendingSchedule.ref, mainToolsPrincipal, false),
          ),
        ).toBe(true);
        expect(yield* counts).toEqual(
          before.map((row) => ({ ...row, subscriptions: Number(row.subscriptions) + 2 })),
        );
        expect(yield* readAutomationDraft(pendingHost.ref, mainToolsPrincipal)).toMatchObject({
          observe: host.observe,
          decision: savedHost,
          ruleStatus: null,
          subscriptionStatus: "active",
        });
        expect(yield* readAutomationDraft(pendingSchedule.ref, mainToolsPrincipal)).toMatchObject({
          observe: time.observe,
          decision: savedSchedule,
          ruleStatus: null,
          subscriptionStatus: "active",
        });
      }).pipe(
        Effect.provide(
          Layer.merge(
            productionPiLayer(pi, { mainTools: mainToolAdapters }),
            Layer.mock(ProviderRegistry)({
              getProviders: pi.instance.snapshot.getSnapshot.pipe(
                Effect.map((provider) => [provider]),
              ),
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "proposes a scheduled automation through real Pi and activates only after human confirmation",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Maple",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const sql = yield* SqlClient.SqlClient;
        const counts = sql<{ readonly rules: number; readonly subscriptions: number }>`
          SELECT (SELECT COUNT(*) FROM exodus_observation_rules) AS rules,
            (SELECT COUNT(*) FROM exodus_observation_subscriptions) AS subscriptions
        `;
        const before = yield* counts;
        pi.endpoint.enqueue(
          mainToolReply("find-automation", "tool_search", { query: "exodus_automation_propose" }),
          mainToolReply("make-automation", mcp("exodus_automation_propose"), {
            title: "Daily planning check",
            trigger: { kind: "schedule", schedule: { type: "interval", everyMs: 3_600_000 } },
            execution: { kind: "bot_worker", prompt: "Report open planning questions." },
            maxRunsPerHour: 2,
          }),
          done,
        );
        const turn = yield* send("propose-automation", {
          botId: bot.botId,
          text: "Prepare a planning check every hour.",
        });
        const proposal = decodeAutomationProposal(
          JSON.parse(mainToolResult(turn.requests[2]!.body, "make-automation")),
        );
        expect(proposal.status).toBe("pending");
        expect(yield* counts).toEqual(before);
        const draft = yield* readAutomationDraft(proposal.ref, mainToolsPrincipal);
        expect(draft.decision).toBeNull();
        expect(draft.botId).toBe(bot.botId);
        const result = yield* decideAutomationDraft(proposal.ref, mainToolsPrincipal, true);
        expect(result.status).toBe("active");
        assert(result.status === "active");
        expect(yield* decideAutomationDraft(proposal.ref, mainToolsPrincipal, true)).toEqual(
          result,
        );
        expect(yield* counts).toEqual(
          before.map((row) => ({
            rules: Number(row.rules) + 1,
            subscriptions: Number(row.subscriptions) + 1,
          })),
        );
        expect((yield* readAutomationDraft(proposal.ref, mainToolsPrincipal)).ruleStatus).toBe(
          "active",
        );
        expect(
          yield* Effect.isFailure(decideAutomationDraft(proposal.ref, mainToolsPrincipal, false)),
        ).toBe(true);
        const [stored] = yield* sql<{ readonly creator: string; readonly ceiling: string }>`
        SELECT rule.creator_kind AS creator, grant_row.ceiling_json AS ceiling
        FROM exodus_observation_rules rule
        JOIN exodus_automation_grants grant_row ON rule.grant_id=grant_row.grant_id
        WHERE rule.rule_id=${result.ruleId}
      `;
        expect(stored?.creator).toBe("bot");
        expect(JSON.parse(stored!.ceiling)).toMatchObject({
          maxRunsPerWindow: 2,
          maxConcurrency: 1,
          allowOfflineCatchup: false,
          sourceSelectors: [
            { subscription: { subscriptionId: result.subscriptionId, ruleId: result.ruleId } },
          ],
          allowedReportConversationIds: [draft.conversationId],
        });
        const initial = yield* readObservationRuleInTx(result.ruleId);
        assert(initial);
        const originalSource = yield* readSubscriptionInTx(result.subscriptionId);
        const originalGrants = yield* listAutomationGrantsInTx(bot.botId, null);
        const pause = yield* Effect.gen(function* () {
          return yield* (yield* AutomationGrants).dispatchCommand({
            command: "automation.setPaused",
            requestId: RequestId.make("pause-for-edit"),
            expectedVersion: initial.version,
            payload: { ruleId: result.ruleId, subscriptionId: result.subscriptionId, paused: true },
          });
        }).pipe(Effect.provide(layerAutomationGrants));
        expect(pause.outcome.kind).toBe("success");
        const beforeEdit = yield* readObservationRuleInTx(result.ruleId);
        assert(beforeEdit);
        expect(beforeEdit.status).toBe("paused");
        const editArgs = (patch: Record<string, unknown>) => ({
          edit: { ruleId: result.ruleId, expectedVersion: beforeEdit.version, patch },
        });
        pi.endpoint.enqueue(
          mainToolReply("find-edits", "tool_search", { query: "exodus_automation_propose" }),
          mainToolReply("inspect-edits", mcp("exodus_automation_propose"), { inspectOwned: true }),
          mainToolReply(
            "reject-edit",
            mcp("exodus_automation_propose"),
            editArgs({ title: "Do not apply" }),
          ),
          mainToolReply(
            "approve-edit",
            mcp("exodus_automation_propose"),
            editArgs({
              title: "Revised planning check",
              prompt: "Report only unresolved planning questions.",
              maxRunsPerHour: 1,
            }),
          ),
          mainToolReply(
            "stale-edit",
            mcp("exodus_automation_propose"),
            editArgs({ title: "Competing change" }),
          ),
          mainToolReply(
            "widen-edit",
            mcp("exodus_automation_propose"),
            editArgs({ maxRunsPerHour: 3 }),
          ),
          done,
        );
        const edits = yield* send("request-rule-edits", {
          botId: bot.botId,
          text: "Inspect and propose edits for review.",
        });
        const out = (index: number, id: string) => mainToolResult(edits.requests[index]!.body, id);
        const owned = decodeOwnedRules(JSON.parse(out(2, "inspect-edits")));
        expect(owned.rules).toEqual([
          {
            ruleId: result.ruleId,
            version: beforeEdit.version,
            title: "Daily planning check",
            prompt: "Report open planning questions.",
            maxRunsPerHour: 2,
            status: "paused",
          },
        ]);
        const rejected = decodeAutomationProposal(JSON.parse(out(3, "reject-edit")));
        const accepted = decodeAutomationProposal(JSON.parse(out(4, "approve-edit")));
        const stale = decodeAutomationProposal(JSON.parse(out(5, "stale-edit")));
        expect(out(6, "widen-edit")).toMatch(/denied|unavailable/i);
        const pending = yield* readAutomationDraft(accepted.ref, mainToolsPrincipal);
        assert("edit" in pending);
        expect(pending.decision).toBeNull();
        expect(pending.edit).toMatchObject({
          ruleId: result.ruleId,
          version: beforeEdit.version,
          grantId: result.grantId,
          before: owned.rules[0] && { title: owned.rules[0].title, maxRunsPerHour: 2 },
          after: {
            title: "Revised planning check",
            prompt: "Report only unresolved planning questions.",
            maxRunsPerHour: 1,
            status: "paused",
          },
        });
        expect(yield* readObservationRuleInTx(result.ruleId)).toEqual(beforeEdit);
        expect((yield* decideAutomationDraft(rejected.ref, mainToolsPrincipal, false)).status).toBe(
          "rejected",
        );
        expect((yield* decideAutomationDraft(rejected.ref, mainToolsPrincipal, false)).status).toBe(
          "rejected",
        );
        expect(
          yield* Effect.isFailure(decideAutomationDraft(rejected.ref, mainToolsPrincipal, true)),
        ).toBe(true);
        expect(yield* readObservationRuleInTx(result.ruleId)).toEqual(beforeEdit);
        const updated = yield* decideAutomationDraft(accepted.ref, mainToolsPrincipal, true);
        assert(updated.status === "active");
        expect(yield* decideAutomationDraft(accepted.ref, mainToolsPrincipal, true)).toEqual(
          updated,
        );
        expect(
          yield* Effect.isFailure(decideAutomationDraft(accepted.ref, mainToolsPrincipal, false)),
        ).toBe(true);
        const afterEdit = yield* readObservationRuleInTx(result.ruleId);
        assert(afterEdit);
        expect(afterEdit).toEqual({
          ...beforeEdit,
          version: updated.version,
          updatedAt: afterEdit.updatedAt,
          maxWakesPerWindow: 1,
          action: {
            ...beforeEdit.action,
            subject: "Revised planning check",
            params: {
              ...beforeEdit.action.params,
              prompt: "Report only unresolved planning questions.",
            },
          },
        });
        expect((yield* readAutomationDraft(accepted.ref, mainToolsPrincipal)).ruleStatus).toBe(
          "paused",
        );
        expect(
          yield* Effect.isFailure(decideAutomationDraft(stale.ref, mainToolsPrincipal, true)),
        ).toBe(true);
        expect(yield* readObservationRuleInTx(result.ruleId)).toEqual(afterEdit);
        expect(yield* listAutomationGrantsInTx(bot.botId, null)).toEqual(originalGrants);
        expect(yield* readSubscriptionInTx(result.subscriptionId)).toEqual(originalSource);
        expect(yield* counts).toEqual(
          before.map((row) => ({
            rules: Number(row.rules) + 1,
            subscriptions: Number(row.subscriptions) + 1,
          })),
        );
        // Proposal exact version may still match; grant rotation independently invalidates approval.
        pi.endpoint.enqueue(
          mainToolReply("find-edit-rotation", "tool_search", {
            query: "exodus_automation_propose",
          }),
          mainToolReply("rotated-edit", mcp("exodus_automation_propose"), {
            edit: {
              ruleId: result.ruleId,
              expectedVersion: afterEdit.version,
              patch: { title: "After grant revision" },
            },
          }),
          done,
        );
        const rotationTurn = yield* send("request-after-edit", {
          botId: bot.botId,
          text: "Propose one more change.",
        });
        const rotated = decodeAutomationProposal(
          JSON.parse(mainToolResult(rotationTurn.requests[2]!.body, "rotated-edit")),
        );
        const grant = originalGrants.find((g) => g.grantId === result.grantId);
        assert(grant);
        const payload = {
          grantId: grant.grantId,
          botId: grant.botId,
          projectId: grant.projectId,
          ceiling: grant.ceiling,
        };
        const rotation = yield* Effect.gen(function* () {
          return yield* (yield* AutomationGrants).dispatchCommand({
            command: "automation.putGrant",
            requestId: RequestId.make("rotate-unchanged-ceiling"),
            expectedVersion: grant.revision,
            payload,
          });
        }).pipe(Effect.provide(layerAutomationGrants));
        expect(rotation.outcome.kind).toBe("success");
        expect(
          yield* Effect.isFailure(decideAutomationDraft(rotated.ref, mainToolsPrincipal, true)),
        ).toBe(true);
        expect(yield* readObservationRuleInTx(result.ruleId)).toEqual(afterEdit);
        expect(yield* readSubscriptionInTx(result.subscriptionId)).toEqual(originalSource);
        // The exact edit decoder must reject additional authority or trigger/plan edits.
        for (const unwanted of [
          { workflowVersion: 2 },
          { workflowPlanDigest: "0".repeat(64) },
          { schedule: { type: "interval", everyMs: 1 } },
          { toolIds: ["bash"] },
          { grantId: result.grantId },
        ]) {
          expect(() => decodeEditInput(editArgs(unwanted))).toThrow();
        }
      }).pipe(
        // The workflow branch of the approval service takes the local provider catalog;
        // this same pinned local fixture supplies it even though this proposal is direct.
        Effect.provide(
          Layer.merge(
            productionPiLayer(pi, { mainTools: mainToolAdapters }),
            Layer.mock(ProviderRegistry)({
              getProviders: pi.instance.snapshot.getSnapshot.pipe(
                Effect.map((provider) => [provider]),
              ),
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "reads only the chosen personal root through real projectless Pi, including filtered listings and XLSX",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      yield* pi.instance.snapshot.refresh;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* Effect.gen(function* () {
        const { send } = yield* startMainTools(pi);
        const { bot } = yield* (yield* BotService).createBot({
          name: "Mira",
          identityColor: "sage",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const sql = yield* SqlClient.SqlClient;
        const root = path.join(home, "ordinary");
        yield* fs.makeDirectory(root);
        const book = path.join(root, "日常数据.xlsx");
        yield* fs.writeFile(book, rowsToXlsx([["amount"], [35]]));
        yield* fs.writeFileString(path.join(root, ".env"), "synthetic-hidden");
        yield* fs.writeFileString(path.join(root, "note.pem"), "synthetic-hidden");
        const sibling = path.join(home, "not-authorized.txt");
        yield* fs.writeFileString(sibling, "outside-fixture");
        const target = yield* verifyPersonalReadRoot(root);
        const envId = yield* (yield* ServerEnvironment).getEnvironmentId;
        // The separate owner/permit integration test exercises real user confirmation.
        // Seed the same durable scope here to exercise the live Pi/Host filesystem boundary.
        const scopeId = "00000000-0000-4000-8000-000000000042";
        yield* sql`INSERT INTO exodus_personal_read_folders(scope_id,environment_id,bot_id,root_path,device,inode,birthtime,status,revision,created_at,updated_at)
      VALUES(${scopeId},${envId},${bot.botId},${target.realPath},${target.device},${target.inode},${target.birthtime},'active',1,'2026','2026')`;
        pi.endpoint.enqueue(
          mainToolReply("personal-list", "ls", { path: root }),
          mainToolReply("personal-book", "read", {
            path: book,
            sheet: "Sheet1",
            offset: 2,
            limit: 1,
          }),
          mainToolReply("personal-outside", "read", { path: sibling }),
          mainToolReply("personal-hidden", "read", { path: path.join(root, ".env") }),
          mainToolReply("personal-discovery", mcp("exodus_hosts_list"), {}),
          done,
        );
        const turn = yield* send("read-personal-root", {
          botId: bot.botId,
          text: "Read the chosen daily folder.",
        });
        expect(turn.projectId).toBeNull();
        const listing = mainToolResult(turn.requests[1]!.body, "personal-list");
        expect(listing).toContain("日常数据.xlsx");
        expect(listing).not.toContain(".env");
        expect(listing).not.toContain("note.pem");
        expect(mainToolResult(turn.requests[2]!.body, "personal-book")).toContain("35");
        expect(mainToolResult(turn.requests[3]!.body, "personal-outside")).not.toContain(
          "outside-fixture",
        );
        expect(mainToolResult(turn.requests[4]!.body, "personal-hidden")).not.toContain(
          "synthetic-hidden",
        );
        expect(mainToolResult(turn.requests[5]!.body, "personal-discovery")).toContain(
          "personalReadRoots",
        );
        expect(
          yield* sql`SELECT scope_revision FROM exodus_binding_personal_read_dependencies WHERE scope_id=${scopeId}`,
        ).toEqual([{ scope_revision: 1 }]);
        expect(yield* sql`SELECT 1 FROM exodus_projects WHERE workspace_root=${root}`).toEqual([]);
      }).pipe(
        Effect.provide(
          productionPiLayer(pi, {
            mainTools: mainToolAdapters,
            desktopOwnerSecret: "synthetic-personal-pi",
          }),
        ),
        Effect.provideService(HostProcess.HomeDirectory, home),
      );
    }).pipe(Effect.provide(piTestServices)),
);
