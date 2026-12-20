import { ThreadHistoryController } from "@exodus/client-runtime/execution";
import { EnvironmentId, ThreadId, WorkItemId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";

import { useWorkerThreadDetail } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";
import { render } from "../../../../render";
import { makeWorkerAttempt, makeWorkerBaseDomainState, makeWorkerItem } from "./workerTestFixtures";

const thread = vi.hoisted(() => vi.fn());
vi.mock("~/environments/threads", async (original) => ({
  ...(await original<typeof import("~/environments/threads")>()),
  useEnvironmentThread: thread,
}));
vi.mock("~/connection/runtime", async () => {
  const { suspend } = await import("effect/Layer");
  const { Atom } = await import("effect/reactivity");
  return { connectionAtomRuntime: Atom.runtime(suspend(historyLayer)) };
});

const environmentId = EnvironmentId.make("controller");
const workItemId = WorkItemId.make("trace");
const attempt = makeWorkerAttempt(workItemId);
const threadId = attempt.childThreadId;
const loadEarlier = vi.fn<ThreadHistoryController.ThreadHistoryHandler["loadEarlier"]>(() =>
  Effect.succeed({ _tag: "loaded" } as const),
);

function historyLayer() {
  return ThreadHistoryController.layer.pipe(
    Layer.tap((context) =>
      Context.get(context, ThreadHistoryController.ThreadHistoryController).register(
        environmentId,
        threadId,
        {
          loadEarlier,
          reconcilePendingWork: () => Effect.void,
        },
      ),
    ),
  );
}

function Detail({ selected = true, remote = false }) {
  const child = useWorkerThreadDetail(
    environmentId,
    {
      ...makeWorkerBaseDomainState(),
      workItems: { [workItemId]: makeWorkerItem({ workItemId }) },
      workAttempts: {
        [attempt.attemptId]: remote
          ? {
              ...attempt,
              targetEnvironmentId: EnvironmentId.make("peer:lab"),
              remoteWorkspacePath: "/remote",
            }
          : attempt,
      },
    },
    selected ? workItemId : null,
  );
  return <output>{child?.detail.turnItems.map((item) => item.id).join(",")}</output>;
}

function snapshot(cursor: string | null, id = threadId, status = "live") {
  const anchor = {
    id: "first",
    ordinal: 1,
    ...(cursor ? { deferredWork: { cursor, itemCount: 151, lastOrdinal: 151 } } : {}),
  };
  thread.mockReturnValue({
    status,
    data: Option.some({
      thread: { id, modelSelection: { model: "test" } },
      runs: [],
      messages: [],
      runtimeRequests: [],
      turnItems: [
        anchor,
        { id: "last", ordinal: 152 },
        ...(cursor ? [] : [{ id: "middle", ordinal: 2 }]),
      ],
      visibleTurnItems: [
        { visibility: "inherited", sourceThreadId: "parent", sourceItemId: "other", item: anchor },
        { visibility: "local", sourceThreadId: id, sourceItemId: "first", item: anchor },
      ],
    }),
  });
}

it("restores only local live detail anchors once across page updates and preserves ordinal order", async () => {
  snapshot("cursor", ThreadId.make("stale"));
  await using screen = await render(<Detail />, { router: false });
  snapshot("cursor");
  await screen.rerender(<Detail remote />);
  await screen.rerender(<Detail selected={false} />);
  snapshot("cursor", threadId, "synchronizing");
  await screen.rerender(<Detail />);
  expect(loadEarlier).not.toHaveBeenCalled();

  snapshot("cursor");
  await screen.rerender(<Detail />);
  await vi.waitFor(() => expect(loadEarlier).toHaveBeenCalledWith(undefined, "first"));
  snapshot("next");
  await screen.rerender(<Detail />);
  snapshot(null);
  await screen.rerender(<Detail />);
  expect(screen.container.textContent).toBe("first,middle,last");
  expect(loadEarlier).toHaveBeenCalledTimes(1);
});
