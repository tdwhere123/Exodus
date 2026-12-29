import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ApproveProjectGrantRequestCommand } from "@exodus/contracts/access";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { ExodusRuntimeAdapter } from "../../../src/conversation/main/ExodusRuntimeAdapter.ts";
import { requestBotProjectAccess } from "../../../src/conversation/segment/projectAccessRequest.ts";
import * as RuntimeLayer from "../../../src/composition/runtime/runtimeLayer.ts";
import * as ProjectFaviconResolver from "../../../src/workspace/project/store/ProjectFaviconResolver.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import {
  botId,
  insertBot,
  insertConversation,
  layer as authLayer,
  mainCaller,
  operatorPrincipal,
} from "../../access/session/Authorization.testkit.ts";

const makeTestLayer = (baseDir: string, dispatchedMainCommands: Array<unknown>) => {
  const enrichmentLayer = ProjectEnrichmentService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: () => Effect.succeed(null),
        }),
        Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
          invalidate: () => Effect.void,
          resolvePath: () => Effect.succeed(null),
        }),
      ),
    ),
  );
  return Layer.mergeAll(
    RuntimeLayer.layerProjectService,
    RuntimeLayer.layerEventSink,
    ProjectStore.layer,
    Layer.mock(ExodusRuntimeAdapter)({
      dispatchMainCommand: (envelope) => {
        dispatchedMainCommands.push(envelope);
        return Effect.fail({ _tag: "internal_fault" } as const);
      },
    }),
  ).pipe(
    Layer.provideMerge(enrichmentLayer),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer))),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(authLayer),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
};

it.effect(
  "approves project_access without changing segments or synthesizing MainSendCommand or forged messages",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(rootDir, "state");
      const targetDir = path.join(rootDir, "approved-folder");
      yield* fs.makeDirectory(baseDir, { recursive: true });
      yield* fs.makeDirectory(targetDir, { recursive: true });
      const dispatchedMainCommands: Array<unknown> = [];

      yield* Effect.gen(function* () {
        yield* insertBot(botId);
        yield* insertConversation(mainCaller.conversationId, "main", botId, null);
        const sql = yield* SqlClient.SqlClient;
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);

        const requested = yield* requestBotProjectAccess({
          caller: mainCaller,
          path: targetDir,
          access: "read",
          reason: "Review project notes",
        });
        expect(requested.status).toBe("pending_approval");

        const [pendingRow] = yield* sql<{ readonly version: number }>`
          SELECT version FROM exodus_project_grant_requests WHERE request_id = ${requested.requestId}
        `;

        const receipt = yield* dispatch({
          requestId: RequestId.make("approve-project-access-no-fake-msg"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            requestId: requested.requestId!,
            expectedVersion: pendingRow!.version as never,
            access: "work",
          },
        });

        expect(receipt.outcome.kind).toBe("success");
        if (
          receipt.outcome.kind !== "success" ||
          receipt.outcome.value === null ||
          !("grant" in receipt.outcome.value)
        )
          return;
        // The original invocation keeps its binding.
        expect(receipt.outcome.value.resumedSegmentBindingId).toBeNull();
        expect(receipt.outcome.value.request.status).toBe("approved");
        // Must NOT dispatch MainSendCommand or synthesize any user message
        expect(dispatchedMainCommands).toHaveLength(0);
        const [messageCount] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM exodus_messages
        `;
        expect(messageCount?.count ?? 0).toBe(0);
      }).pipe(Effect.provide(makeTestLayer(baseDir, dispatchedMainCommands)));
    }).pipe(Effect.provide(NodeServices.layer)),
);
