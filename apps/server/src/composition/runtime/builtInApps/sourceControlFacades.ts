import { SourceControlProviderError } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as SourceControlDrivers from "../../../workspace/source-control/forge/SourceControlDrivers.ts";
import type * as SourceControlProviderRegistry from "../../../workspace/source-control/forge/SourceControlProviderRegistry.ts";
import type * as PullRequestService from "../../../workspace/source-control/pull-request/core/PullRequestService.ts";
import type * as PullRequestReviewGuideService from "../../../workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts";
import type * as IssueService from "../../../workspace/source-control/issue/IssueService.ts";
import type * as IssueTrackerConnections from "../../../workspace/source-control/issue/IssueTrackerConnections.ts";
import type * as GitManagerContract from "../../../workspace/source-control/git/workflows/GitManagerContract.ts";
import type * as GitWorkflowService from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type * as VcsStatusBroadcaster from "../../../workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import type * as SourceControlRepositoryService from "../../../workspace/source-control/forge/SourceControlRepositoryService.ts";
import type * as SourceControlSignIn from "../../../workspace/source-control/forge/SourceControlSignIn.ts";
import type * as ProjectCloneTracker from "../../../workspace/project/clone/ProjectCloneTracker.ts";
import type * as ReviewService from "../../../workspace/source-control/review/ReviewService.ts";
import type * as VcsProvisioningService from "../../../workspace/source-control/git/worktrees/VcsProvisioningService.ts";

import { sourceControlDefinitions } from "../../drivers/sourceControlDefinitions.ts";
import { BuiltInAppRegistry } from "./BuiltInAppRegistry.ts";
import {
  createLazyServiceFacade,
  dormantNoOpEffect,
  lazyContextMethod,
  lazyEffectValue,
  passiveScopedStream,
  serviceTag,
} from "./facadesSupport.ts";

export class OnDemandAutoPullHook extends Context.Reference<(cwd: string) => Effect.Effect<void>>(
  "@exodus/server/composition/runtime/builtInApps/sourceControlFacades/OnDemandAutoPullHook",
  {
    defaultValue: () => () => Effect.void,
  },
) {}

const SourceControlDriversTag = serviceTag<typeof SourceControlDrivers.SourceControlDrivers>(
  "@exodus/server/workspace/source-control/forge/SourceControlDrivers",
);
export const SourceControlProviderRegistryTag = serviceTag<
  typeof SourceControlProviderRegistry.SourceControlProviderRegistry
>("@exodus/server/workspace/source-control/forge/SourceControlProviderRegistry");
export const PullRequestServiceTag = serviceTag<typeof PullRequestService.PullRequestService>(
  "@exodus/server/workspace/source-control/pull-request/core/PullRequestService",
);
const PullRequestReviewGuideServiceTag = serviceTag<
  typeof PullRequestReviewGuideService.PullRequestReviewGuideService
>("@exodus/server/workspace/source-control/pull-request/review/PullRequestReviewGuideService");
const IssueServiceTag = serviceTag<typeof IssueService.IssueService>(
  "@exodus/server/workspace/source-control/issue/IssueService",
);
const IssueTrackerConnectionsTag = serviceTag<
  typeof IssueTrackerConnections.IssueTrackerConnections
>("@exodus/server/workspace/source-control/issue/IssueTrackerConnections");
export const GitManagerTag = serviceTag<typeof GitManagerContract.GitManager>(
  "@exodus/server/workspace/source-control/git/workflows/GitManagerContract/GitManager",
);
const GitWorkflowServiceTag = serviceTag<typeof GitWorkflowService.GitWorkflowService>(
  "@exodus/server/workspace/source-control/git/workflows/GitWorkflowService",
);
export const VcsStatusBroadcasterTag = serviceTag<typeof VcsStatusBroadcaster.VcsStatusBroadcaster>(
  "@exodus/server/workspace/source-control/git/status/VcsStatusBroadcaster",
);
const SourceControlRepositoryServiceTag = serviceTag<
  typeof SourceControlRepositoryService.SourceControlRepositoryService
>("@exodus/server/workspace/source-control/forge/SourceControlRepositoryService");
const SourceControlSignInTag = serviceTag<typeof SourceControlSignIn.SourceControlSignIn>(
  "@exodus/server/workspace/source-control/forge/SourceControlSignIn",
);
const ProjectCloneTrackerTag = serviceTag<typeof ProjectCloneTracker.ProjectCloneTracker>(
  "@exodus/server/workspace/project/clone/ProjectCloneTracker",
);
const ReviewServiceTag = serviceTag<typeof ReviewService.ReviewService>(
  "@exodus/server/workspace/source-control/review/ReviewService",
);
const VcsProvisioningServiceTag = serviceTag<typeof VcsProvisioningService.VcsProvisioningService>(
  "@exodus/server/workspace/source-control/git/worktrees/VcsProvisioningService",
);

export const layerLazySourceControl = Layer.effectContext(
  Effect.gen(function* () {
    const registry = yield* BuiltInAppRegistry;
    const onDemandAutoPull = yield* OnDemandAutoPullHook;

    const drivers = createLazyServiceFacade(registry, "source-control", SourceControlDriversTag, {
      peek: (kind) =>
        Option.match(registry.peekSync("source-control", SourceControlDriversTag), {
          onNone: () => undefined,
          onSome: (svc) => svc.peek(kind),
        }),
      loadAll: lazyEffectValue(
        registry,
        "source-control",
        SourceControlDriversTag,
        (svc) => svc.loadAll,
      ),
    });

    const providerRegistry = createLazyServiceFacade(
      registry,
      "source-control",
      SourceControlProviderRegistryTag,
      {
        discover: lazyEffectValue(
          registry,
          "source-control",
          SourceControlProviderRegistryTag,
          (svc) => svc.discover,
        ),
        resolveLink: (input) => {
          if (input.url.protocol !== "https:" || input.url.username || input.url.password) {
            return undefined;
          }
          const recognized = sourceControlDefinitions.recognizeRemote(input.url.href);
          if (recognized === null || recognized === undefined) return undefined;
          return registry.withService("source-control", SourceControlProviderRegistryTag, (svc) => {
            const resolved = svc.resolveLink(input);
            return resolved === undefined
              ? Effect.fail(
                  new SourceControlProviderError({
                    provider: recognized.kind,
                    operation: "resolveLink",
                    cwd: input.cwd,
                    detail: `No ${recognized.kind} source control provider is registered.`,
                  }),
                )
              : resolved;
          });
        },
      },
    );

    const pullRequests = createLazyServiceFacade(
      registry,
      "source-control",
      PullRequestServiceTag,
      {
        withRoutingCredential: Effect.fn("PullRequestService.withRoutingCredential")(function* <
          A,
          E,
          R,
        >(
          input: Parameters<
            PullRequestService.PullRequestService["Service"]["withRoutingCredential"]
          >[0],
          operation: Effect.Effect<A, E, R>,
        ) {
          const ctx = yield* Effect.context<R>();
          return yield* registry.withService("source-control", PullRequestServiceTag, (svc) =>
            svc.withRoutingCredential(input, operation.pipe(Effect.provide(ctx))),
          );
        }),
        withSharedProjectReads: Effect.fn("PullRequestService.withSharedProjectReads")(function* <
          A,
          E,
          R,
        >(effect: Effect.Effect<A, E, R>) {
          const ctx = yield* Effect.context<R>();
          return yield* registry.withService("source-control", PullRequestServiceTag, (svc) =>
            svc.withSharedProjectReads(effect.pipe(Effect.provide(ctx))),
          );
        }),
        subscribeMerges: passiveScopedStream(
          registry,
          "source-control",
          PullRequestServiceTag,
          (svc) => svc.subscribeMerges,
        ),
        subscribeStateChanges: passiveScopedStream(
          registry,
          "source-control",
          PullRequestServiceTag,
          (svc) => svc.subscribeStateChanges,
        ),
        subscribeRefreshes: registry.passiveStream(
          "source-control",
          PullRequestServiceTag,
          (svc) => svc.subscribeRefreshes,
        ),
        subscribeLinkedThreadRefreshes: registry.passiveStream(
          "source-control",
          PullRequestServiceTag,
          (svc) => svc.subscribeLinkedThreadRefreshes,
        ),
        notifyLinkedThreadsChanged: dormantNoOpEffect(
          registry,
          "source-control",
          PullRequestServiceTag,
          () => Effect.void,
          (svc) => svc.notifyLinkedThreadsChanged,
        ),
        changes: (input) =>
          registry.streamService("source-control", PullRequestServiceTag, (svc) =>
            svc.changes(input),
          ),
      },
    );

    const issues = createLazyServiceFacade(registry, "source-control", IssueServiceTag, {});
    const issueConnections = createLazyServiceFacade(
      registry,
      "source-control",
      IssueTrackerConnectionsTag,
      {
        list: lazyEffectValue(
          registry,
          "source-control",
          IssueTrackerConnectionsTag,
          (svc) => svc.list,
        ),
      },
    );

    const gitManager = createLazyServiceFacade(registry, "source-control", GitManagerTag, {
      subscribePullRequestStateChanges: passiveScopedStream(
        registry,
        "source-control",
        GitManagerTag,
        (svc) => svc.subscribePullRequestStateChanges,
      ),
      invalidateLocalStatus: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitManagerTag,
          () => Effect.void,
          (svc) => svc.invalidateLocalStatus(cwd),
        ),
      invalidateRemoteStatus: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitManagerTag,
          () => Effect.void,
          (svc) => svc.invalidateRemoteStatus(cwd),
        ),
      invalidateStatus: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitManagerTag,
          () => Effect.void,
          (svc) => svc.invalidateStatus(cwd),
        ),
      invalidateLocalStatusReads: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitManagerTag,
          () => Effect.void,
          (svc) => svc.invalidateLocalStatusReads(cwd),
        ),
      invalidateRemoteStatusReads: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitManagerTag,
          () => Effect.void,
          (svc) => svc.invalidateRemoteStatusReads(cwd),
        ),
      invalidateStatusReads: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitManagerTag,
          () => Effect.void,
          (svc) => svc.invalidateStatusReads(cwd),
        ),
    });

    const gitWorkflow = createLazyServiceFacade(registry, "source-control", GitWorkflowServiceTag, {
      discardFiles: lazyContextMethod(
        registry,
        "source-control",
        GitWorkflowServiceTag,
        (svc) => svc.discardFiles,
      ),
      cherryPick: lazyContextMethod(
        registry,
        "source-control",
        GitWorkflowServiceTag,
        (svc) => svc.cherryPick,
      ),
      mergeBranch: lazyContextMethod(
        registry,
        "source-control",
        GitWorkflowServiceTag,
        (svc) => svc.mergeBranch,
      ),
      invalidateLocalStatus: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitWorkflowServiceTag,
          () => Effect.void,
          (svc) => svc.invalidateLocalStatus(cwd),
        ),
      invalidateRemoteStatus: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitWorkflowServiceTag,
          () => Effect.void,
          (svc) => svc.invalidateRemoteStatus(cwd),
        ),
      invalidateLocalStatusReads: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitWorkflowServiceTag,
          () => Effect.void,
          (svc) => svc.invalidateLocalStatusReads(cwd),
        ),
      invalidateRemoteStatusReads: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitWorkflowServiceTag,
          () => Effect.void,
          (svc) => svc.invalidateRemoteStatusReads(cwd),
        ),
      invalidateStatus: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitWorkflowServiceTag,
          () => Effect.void,
          (svc) => svc.invalidateStatus(cwd),
        ),
      invalidateStatusReads: (cwd) =>
        dormantNoOpEffect(
          registry,
          "source-control",
          GitWorkflowServiceTag,
          () => Effect.void,
          (svc) => svc.invalidateStatusReads(cwd),
        ),
    });

    const vcsBroadcaster = createLazyServiceFacade(
      registry,
      "source-control",
      VcsStatusBroadcasterTag,
      {
        streamBranchStatus: (input) =>
          registry.streamService("source-control", VcsStatusBroadcasterTag, (svc) =>
            svc.streamBranchStatus(input),
          ),
        streamBranchChanges: registry.passiveStream(
          "source-control",
          VcsStatusBroadcasterTag,
          (svc) => svc.streamBranchChanges,
        ),
        streamStatus: (input) =>
          Stream.unwrap(
            Effect.forkDetach(onDemandAutoPull(input.cwd)).pipe(
              Effect.as(
                registry.streamService("source-control", VcsStatusBroadcasterTag, (svc) =>
                  svc.streamStatus(input),
                ),
              ),
            ),
          ),
        getStatus: (input) =>
          Effect.forkDetach(onDemandAutoPull(input.cwd)).pipe(
            Effect.andThen(
              registry.withService("source-control", VcsStatusBroadcasterTag, (svc) =>
                svc.getStatus(input),
              ),
            ),
          ),
        refreshStatus: (cwd, options) =>
          Effect.forkDetach(onDemandAutoPull(cwd)).pipe(
            Effect.andThen(
              registry.withService("source-control", VcsStatusBroadcasterTag, (svc) =>
                svc.refreshStatus(cwd, options),
              ),
            ),
          ),
      },
    );

    const repositories = createLazyServiceFacade(
      registry,
      "source-control",
      SourceControlRepositoryServiceTag,
      {},
    );
    const signIn = createLazyServiceFacade(registry, "source-control", SourceControlSignInTag, {});
    const cloneTracker = createLazyServiceFacade(
      registry,
      "source-control",
      ProjectCloneTrackerTag,
      {
        stream: registry.streamService(
          "source-control",
          ProjectCloneTrackerTag,
          (svc) => svc.stream,
        ),
      },
    );
    const review = createLazyServiceFacade(registry, "source-control", ReviewServiceTag, {});
    const provisioning = createLazyServiceFacade(
      registry,
      "source-control",
      VcsProvisioningServiceTag,
      {},
    );
    const reviewGuides = createLazyServiceFacade(
      registry,
      "source-control",
      PullRequestReviewGuideServiceTag,
      {},
    );

    return Context.empty().pipe(
      Context.add(SourceControlDriversTag, drivers),
      Context.add(SourceControlProviderRegistryTag, providerRegistry),
      Context.add(PullRequestServiceTag, pullRequests),
      Context.add(IssueServiceTag, issues),
      Context.add(IssueTrackerConnectionsTag, issueConnections),
      Context.add(GitManagerTag, gitManager),
      Context.add(GitWorkflowServiceTag, gitWorkflow),
      Context.add(VcsStatusBroadcasterTag, vcsBroadcaster),
      Context.add(SourceControlRepositoryServiceTag, repositories),
      Context.add(SourceControlSignInTag, signIn),
      Context.add(ProjectCloneTrackerTag, cloneTracker),
      Context.add(ReviewServiceTag, review),
      Context.add(VcsProvisioningServiceTag, provisioning),
      Context.add(PullRequestReviewGuideServiceTag, reviewGuides),
    );
  }),
);
