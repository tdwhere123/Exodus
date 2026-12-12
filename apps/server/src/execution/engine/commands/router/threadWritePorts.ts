import {
  ThreadRetentionWrites,
  makeThreadRetentionWrites,
  type ThreadRetentionCommand,
  type ThreadRetentionParticipants,
  type ThreadRetentionWriteDeps,
} from "../thread/retention/ThreadRetention.ts";
import {
  ThreadTitleWrites,
  makeThreadTitleWrites,
  type CompleteThreadTitleCommand,
} from "../title/threadTitle.ts";
import * as Context from "effect/Context";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  ThreadLinkWrites,
  makeThreadLinkWrites,
  type ThreadLinkMutationCommand,
} from "../thread/threadLinks.ts";
import {
  ThreadOrganizationWrites,
  makeThreadOrganizationWrites,
  type ThreadOrganizationWrite,
} from "../thread/threadOrganization.ts";

type ThreadLinkDeps = Parameters<typeof makeThreadLinkWrites>[0];

export const withThreadWrites =
  (
    deps: Omit<ThreadLinkDeps, "commit" | "projectionStore" | "threadDispatch"> & {
      readonly projectionStore: ThreadRetentionWriteDeps["projectionStore"] &
        Pick<ProjectionStoreV2["Service"], "getThreadShell">;
      readonly threadDispatch: ThreadRetentionWriteDeps["threadDispatch"];
      readonly retention: ThreadRetentionParticipants;
      readonly commit: (
        command:
          | ThreadLinkMutationCommand
          | ThreadOrganizationWrite
          | CompleteThreadTitleCommand
          | ThreadRetentionCommand,
        plan: Parameters<ThreadLinkDeps["commit"]>[1],
      ) => ReturnType<ThreadLinkDeps["commit"]>;
    },
  ) =>
  <R>(context: Context.Context<R>) =>
    context.pipe(
      Context.add(ThreadLinkWrites, makeThreadLinkWrites(deps)),
      Context.add(ThreadOrganizationWrites, makeThreadOrganizationWrites(deps)),
      Context.add(ThreadTitleWrites, makeThreadTitleWrites(deps)),
      Context.add(ThreadRetentionWrites, makeThreadRetentionWrites({ ...deps, ...deps.retention })),
    );
