import { expect, it } from "@effect/vitest";
import {
  BindingId,
  ProviderInstanceId,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { Toolkit } from "effect/ai";
import { MatterToolName } from "../../../src/access/tool-policy/toolCatalog.ts";
import * as ThreadManagement from "../../../src/execution/threads/ThreadManagementService.ts";
import * as McpToolAccess from "../../../src/transport/mcp/access/McpToolAccess.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import {
  MatterTool,
  matterHandlers,
} from "../../../src/transport/mcp/toolkits/communication/context/sharedMatters.ts";
import { changeMatter, manageOwnMatter } from "../../../src/work/matter/matters.ts";
import {
  botId,
  otherBotId,
  grantProject,
  insertBinding,
  mainCaller,
  operatorPrincipal,
  revokeProject,
  seedMainBot,
  seedOtherBot,
  projectA,
} from "../../access/session/Authorization.testkit.ts";
import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { layer as authorizationLayer } from "../persona/personaRuntime.testkit.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "./executionHttpTestkit.ts";

const toolkit = Toolkit.make(MatterTool);
const runId = RunId.make("old-matter-run");
const instanceId = ProviderInstanceId.make("local-pi");
const now = "2026-12-31T00:00:00.000Z";
const text = {
  title: "Garden work",
  goal: "Plan the garden",
  decisions: "",
  progress: "",
  next: "",
  questions: [],
};

it.live(
  "lets a still-authorized old Run maintain only its pinned own matter without reclaiming focus",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* grantProject("grant-old-matter", { projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const makeOwn = (id: string, owner: typeof botId) =>
        manageOwnMatter(
          owner,
          RequestId.make(id),
          { action: "create", text },
          Effect.succeed(true),
        );
      const [pinned] = yield* makeOwn("own-pinned", botId);
      const [unrelated] = yield* makeOwn("own-unrelated", botId);
      const [foreign] = yield* makeOwn("foreign", otherBotId);
      yield* sql`UPDATE exodus_execution_bindings SET matter_id=${pinned!.matterId} WHERE binding_id=${mainCaller.bindingId}`;
      const next = {
        ...mainCaller,
        bindingId: BindingId.make("current-daily"),
        threadId: ThreadId.make("current-daily-thread"),
        generation: 2,
        projectId: null,
      };
      yield* insertBinding(next);
      yield* sql`INSERT INTO exodus_current_bindings(binding_id,conversation_id,bot_id,binding_kind,version,updated_at) VALUES(${mainCaller.bindingId},${mainCaller.conversationId},${botId},'bot_main',1,${now})`;
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        allowedToolIds: [MatterToolName],
        caller: mainCaller,
      });
      const http = yield* makeExecutionHttp(
        McpHttpServer.toolkitRegistration(
          toolkit,
          McpToolAccess.toLayer(toolkit, matterHandlers),
        ).pipe(
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.succeed({
                  ...liveThreadShell(id, { activeRunId: runId }),
                  providerInstanceId: instanceId,
                  projectId: projectA,
                }),
            }),
          ),
        ),
      );
      const { config } = yield* http.issue(runId, instanceId, mainCaller);
      const session = yield* initializeMcp(config);
      const invoke = (id: string, own: object) =>
        mcpRequest(
          config,
          "tools/call",
          { name: MatterToolName, arguments: { own } },
          session,
          undefined,
          id,
        ).pipe(
          Effect.flatMap((response) =>
            Effect.promise(() => response.text()).pipe(
              Effect.map((body) => ({ status: response.status, body })),
            ),
          ),
        );
      const row = (matterId: string) =>
        Effect.map(
          sql<{
            version: number;
            status: string;
            progress: string;
          }>`SELECT version,status,json_extract(draft_json,'$.text.progress') AS progress FROM exodus_matters WHERE matter_id=${matterId}`,
          (rows) => rows[0],
        );
      // Persist the state a legal segment switch leaves behind. The old run remains live.
      yield* sql`UPDATE exodus_current_bindings SET binding_id=${next.bindingId},version=2 WHERE conversation_id=${mainCaller.conversationId}`;
      const good = {
        action: "update",
        matterId: pinned!.matterId,
        expectedVersion: 1,
        appendProgress: "Watered",
      };
      const allowed = yield* invoke("old-pinned-update", good);
      expect(allowed.status).toBe(200);
      expect(allowed.body).toContain(pinned!.matterId);
      expect(yield* row(pinned!.matterId)).toMatchObject({ version: 2, progress: "Watered" });
      const replay = yield* invoke("old-pinned-update", good);
      expect(replay.status).toBe(200);
      expect(JSON.parse(replay.body).result).toEqual(JSON.parse(allowed.body).result);
      expect(
        (yield* invoke("old-pinned-update", { ...good, appendProgress: "Different" })).body,
      ).toContain("Matter changed");
      expect(yield* row(pinned!.matterId)).toMatchObject({ version: 2, progress: "Watered" });
      expect((yield* invoke("old-stale", good)).body).toContain("Matter changed");
      for (const item of [unrelated!, foreign!]) {
        expect(
          (yield* invoke("denied-" + item.matterId, {
            action: "update",
            matterId: item.matterId,
            expectedVersion: 1,
            appendProgress: "Wrong",
          })).body,
        ).toContain("capability_denied");
        expect(yield* row(item.matterId)).toMatchObject({ version: 1, progress: "" });
      }
      expect((yield* invoke("old-create", { action: "create", text })).body).toContain(
        "capability_denied",
      );
      expect(
        (yield* invoke("old-focus", {
          action: "focusNext",
          matterId: pinned!.matterId,
          expectedVersion: 2,
        })).body,
      ).toContain("capability_denied");
      const pointer =
        yield* sql`SELECT binding_id AS bindingId,version,next_matter_focus_json AS pending FROM exodus_current_bindings WHERE conversation_id=${mainCaller.conversationId}`;
      expect(pointer[0]).toMatchObject({ bindingId: next.bindingId, version: 2, pending: null });
      const [run] = yield* sql`SELECT status FROM exodus_runs WHERE run_id=${runId}`;
      expect(run).toMatchObject({ status: "running" });
      const ongoing = yield* invoke("old-pinned-status", {
        action: "setStatus",
        matterId: pinned!.matterId,
        expectedVersion: 2,
        status: "ongoing",
      });
      expect(ongoing.status).toBe(200);
      expect(yield* row(pinned!.matterId)).toMatchObject({
        version: 3,
        status: "ongoing",
        progress: "Watered",
      });
      const paused = yield* changeMatter(operatorPrincipal, {
        action: "status",
        requestId: RequestId.make("human-pause-pinned"),
        matterId: pinned!.matterId,
        expectedVersion: 3,
        status: "paused",
      });
      expect(
        (yield* invoke("paused-update", { ...good, expectedVersion: paused.version })).body,
      ).toContain("paused");
      expect(yield* row(pinned!.matterId)).toMatchObject({
        version: paused.version,
        status: "paused",
        progress: "Watered",
      });
      expect(
        (yield* invoke("paused-status", {
          action: "setStatus",
          matterId: pinned!.matterId,
          expectedVersion: paused.version,
          status: "ongoing",
        })).body,
      ).toContain("paused");
      yield* revokeProject("revoke-old-matter", { projectId: projectA });
      expect((yield* invoke("after-revoke-replay", good)).status).toBe(403);
      expect((yield* invoke("old-pinned-update", good)).status).toBe(403);
      expect(yield* row(pinned!.matterId)).toMatchObject({
        version: paused.version,
        status: "paused",
        progress: "Watered",
      });
    }).pipe(Effect.provide(authorizationLayer)),
);

it.live("pages open own matters first, filters titles and refuses a foreign cursor", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    const sql = yield* SqlClient.SqlClient;
    const draft = JSON.stringify({ text, sources: [], documentIds: [] });
    yield* sql`INSERT INTO exodus_matters(matter_id,version,status,draft_json,updated_at,manager_bot_id)
      VALUES ('open-old',1,'ongoing',${draft},'2026-01-01T00:00:00.000Z',${botId}),
        ('foreign',1,'ongoing',${draft},'2026-12-31T00:00:00.000Z',${otherBotId})`;
    for (let i = 0; i < 105; i++) {
      const id = "closed-" + String(i).padStart(3, "0");
      yield* sql`INSERT INTO exodus_matters(matter_id,version,status,draft_json,updated_at,manager_bot_id)
        VALUES (${id},1,'completed',${draft},'2026-12-31T00:00:00.000Z',${botId})`;
    }
    const list = (afterMatterId?: string) =>
      manageOwnMatter(
        botId,
        RequestId.make("own-list"),
        {
          action: "list",
          ...(afterMatterId === undefined ? {} : { afterMatterId }),
        },
        Effect.succeed(true),
      );
    const first = yield* list();
    expect(first).toHaveLength(100);
    expect(first[0]?.matterId).toBe("open-old");
    const tail = yield* list(first.at(-1)?.matterId);
    expect(tail).toHaveLength(6);
    expect(new Set([...first, ...tail].map((matter) => matter.matterId)).size).toBe(106);
    expect(
      (yield* manageOwnMatter(
        botId,
        RequestId.make("own-filter"),
        {
          action: "list",
          status: "ongoing",
          title: "Garden",
        },
        Effect.succeed(true),
      )).map((matter) => matter.matterId),
    ).toEqual(["open-old"]);
    expect(yield* Effect.flip(list("foreign"))).toMatchObject({ _tag: "permission_denied" });
  }).pipe(Effect.provide(authorizationLayer)),
);
