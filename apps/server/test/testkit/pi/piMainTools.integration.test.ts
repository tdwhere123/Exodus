// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact at registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  declaredMainTools,
  mainToolReply,
  mainToolResult,
  mainToolAdapters,
  mainToolsPrincipal,
  startMainTools,
} from "./piMainTools.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const mcp = (name: string) => `mcp__exodus__${name}`;
const done = { chunks: [{ text: "Finished the requested inspection." }] };
const listArguments = { snapshotId: null, progress: null, next: null };
const shared = {
  title: "Shared lake walk",
  goal: "Bring the amber thermos",
  decisions: "",
  progress: "",
  next: "Saturday",
  questions: [],
};

it.live("admits projectless Main tools in production and discovers only the shared matter snapshot", () =>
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
          "tool_search", mcp("exodus_history_search"), mcp("exodus_hosts_list"),
        ]),
      );
      for (const name of ["exodus_matters", "exodus_environment_read", "exodus_ui"]) {
        expect(turn.snapshot.allowedToolIds).toContain(mcp(name));
        expect(first).not.toContain(mcp(name));
      }
      expect(first).not.toContain(mcp("exodus_thread_read"));
      expect(declaredMainTools(turn.requests[1]!.body)).toContain(mcp("exodus_matters"));
      const listed = mainToolResult(turn.requests[2]!.body, "list-matters");
      expect(listed).toContain(snapshotId);
      expect(listed).not.toContain(shared.goal);
      expect(mainToolResult(turn.requests[3]!.body, "read-matter")).toContain(shared.goal);
      for (const request of turn.requests) expect(request.rawBody).not.toContain(privateGoal);
    }).pipe(Effect.provide(productionPiLayer(pi, { mainTools: mainToolAdapters })));
  }).pipe(Effect.provide(piTestServices)),
);
