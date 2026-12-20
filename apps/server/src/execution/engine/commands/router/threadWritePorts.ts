import type { ThreadWriteOwner, WriteFor } from "../../../kernel/writeAuthority.ts";
import {
  ThreadRetentionWrites,
  makeThreadRetentionWrites,
  type ThreadRetentionParticipants,
  type ThreadRetentionWriteDeps,
} from "../thread/retention/ThreadRetention.ts";
import { ThreadTitleWrites, makeThreadTitleWrites } from "../title/threadTitle.ts";
import * as Context from "effect/Context";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { ThreadLinkWrites, makeThreadLinkWrites } from "../thread/threadLinks.ts";
import {
  ThreadOrganizationWrites,
  makeThreadOrganizationWrites,
} from "../thread/threadOrganization.ts";

type ThreadLinkDeps = Parameters<typeof makeThreadLinkWrites>[0];
export interface ThreadWritePlan {
  readonly owner: ThreadWriteOwner;
  readonly plan: Parameters<ThreadLinkDeps["commit"]>[1];
}

export const withThreadWrites =
  (
    deps: Omit<ThreadLinkDeps, "commit" | "projectionStore" | "threadDispatch"> & {
      readonly projectionStore: ThreadRetentionWriteDeps["projectionStore"] &
        Pick<ProjectionStoreV2["Service"], "getThreadShell">;
      readonly threadDispatch: ThreadRetentionWriteDeps["threadDispatch"];
      readonly retention: ThreadRetentionParticipants;
      readonly commit: (
        command: WriteFor<ThreadWriteOwner>,
        source: ThreadWritePlan,
      ) => ReturnType<ThreadLinkDeps["commit"]>;
    },
  ) =>
  <R>(context: Context.Context<R>) =>
    context.pipe(
      Context.add(
        ThreadLinkWrites,
        makeThreadLinkWrites({
          ...deps,
          commit: (command, plan) => deps.commit(command, { owner: "links", plan }),
        }),
      ),
      Context.add(
        ThreadOrganizationWrites,
        makeThreadOrganizationWrites({
          ...deps,
          commit: (command, plan) => deps.commit(command, { owner: "organization", plan }),
        }),
      ),
      Context.add(
        ThreadTitleWrites,
        makeThreadTitleWrites({
          ...deps,
          commit: (command, plan) => deps.commit(command, { owner: "title", plan }),
        }),
      ),
      Context.add(
        ThreadRetentionWrites,
        makeThreadRetentionWrites({
          ...deps,
          ...deps.retention,
          commit: (command, plan) => deps.commit(command, { owner: "retention", plan }),
        }),
      ),
    );
