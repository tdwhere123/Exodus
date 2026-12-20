import { ProjectionStoreReadError } from "../../../../src/execution/projection/errors.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import { IssueTrackerKind } from "@exodus/contracts/workspace";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import { ThreadLinkWrites } from "../../../../src/execution/commands/thread/threadLinks.ts";
import { sourceControlThreadPortLayer } from "../../../../src/execution/threads/sourceControlThreadPortLive.ts";
import * as ThreadIssueService from "../../../../src/workspace/source-control/issue/ThreadIssueService.ts";

const THREAD_ID = ThreadId.make("thread-1");

describe("ThreadIssueService", () => {
  it.effect("fails an unlink whose thread cannot be read instead of reporting it unlinked", () =>
    Effect.gen(function* () {
      const service = yield* ThreadIssueService.ThreadIssueService;
      const error = yield* service
        .unlink({
          threadId: THREAD_ID,
          key: {
            tracker: IssueTrackerKind.make("github"),
            host: "github.com",
            scope: "t3tools/t3code",
            key: "7",
          },
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "OrchestratorProjectionError", threadId: THREAD_ID });
    }).pipe(
      Effect.provide(
        ThreadIssueService.layer.pipe(
          Layer.provide(sourceControlThreadPortLayer),
          Layer.provide(
            Layer.mergeAll(
              SqlitePersistence.layerMemory,
              Layer.succeed(ThreadLinkWrites, () => Effect.die(new Error("Unexpected link write"))),
              Layer.mock(ProjectionStoreV2)({
                getThreadShell: (threadId) =>
                  Effect.fail(new ProjectionStoreReadError({ threadId })),
              }),
              Layer.succeed(
                SecureRandom.SecureRandom,
                SecureRandom.make((size) => new Uint8Array(size).fill(7)),
              ),
            ),
          ),
        ),
      ),
    ),
  );
});
