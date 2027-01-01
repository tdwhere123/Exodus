import type { AuthEnvironmentScope } from "@exodus/contracts/access";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  WorkflowRequestError,
  type WorkflowStartInput,
  type WorkflowRemoteReadApproval,
} from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  isVerifiedHumanOperatePrincipal,
  verifyHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import type { WorkflowDefinition } from "../definition/workflow.ts";
import { checkWorkflowBot } from "../step/WorkflowAgents.ts";
import {
  freezeReviewedRemoteScopeInTx,
  type ReviewedRemoteScope,
} from "../../work/remote/reviewedRemoteScope.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import * as Workflows from "./Workflows.ts";

/**
 * Present only on a host `workflows.start`. CLI and automation leave it unset, so their starts
 * keep the definition's own assignment.
 */
export class HumanWorkflowStart extends Context.Reference<
  | {
      readonly principal: VerifiedHumanPrincipal;
      readonly responsibleBotId: BotId | null;
      readonly projectId: ProjectId | null;
      readonly version?: number | undefined;
      readonly remoteReadApproval?: WorkflowRemoteReadApproval | undefined;
    }
  | undefined
>("@exodus/server/workflow/run/humanWorkflowStart/HumanWorkflowStart", {
  defaultValue: () => undefined,
}) {}

export const authorizeHumanWorkflowStart = Effect.fn("Workflows.authorizeHumanStart")(function* (
  sql: SqlClient.SqlClient,
  definition: WorkflowDefinition,
): Effect.fn.Return<void, Workflows.WorkflowInputError> {
  const human = yield* HumanWorkflowStart;
  const target = definition.plan?.remoteReadTarget;
  if (human === undefined) {
    if (target !== undefined)
      return yield* new Workflows.WorkflowInputError({
        problem: "A remote read workflow requires exact human review before starting.",
      });
    return;
  }
  if (!isVerifiedHumanOperatePrincipal(human.principal)) {
    return yield* new Workflows.WorkflowInputError({
      problem: "Only a verified human can start a workflow from the host.",
    });
  }
  const approval = human.remoteReadApproval;
  if (
    (target === undefined && approval !== undefined) ||
    (target !== undefined &&
      (approval === undefined ||
        human.version !== definition.version ||
        approval.planDigest !== canonicalJsonDigest(definition.plan) ||
        canonicalJsonDigest(approval.target) !== canonicalJsonDigest(target)))
  ) {
    return yield* new Workflows.WorkflowInputError({
      problem: "The reviewed remote target or workflow version has changed.",
    });
  }
  const agent = definition.agent;
  if (agent === undefined) {
    if (human.responsibleBotId !== null || human.projectId !== null) {
      return yield* new Workflows.WorkflowInputError({
        problem: "This workflow has no responsible Bot or project.",
      });
    }
    return;
  }
  if (agent.target.kind !== "worker") {
    return yield* new Workflows.WorkflowInputError({
      problem: "A host start cannot wake Main. Select an authorized Worker target.",
    });
  }
  if (human.responsibleBotId !== agent.botId || human.projectId !== agent.projectId) {
    return yield* new Workflows.WorkflowInputError({
      problem: "The responsible Bot or project does not match this workflow.",
    });
  }
  yield* checkWorkflowBot(sql, agent.botId, agent.projectId).pipe(
    Effect.mapError((error) => new Workflows.WorkflowInputError({ problem: error.message })),
  );
});

// Called in the start admission transaction; preflight alone cannot pin a grant.
export const reviewedHumanRemoteScopeInTx = Effect.fn("Workflows.reviewedHumanRemoteScope")(
  function* (
    sql: SqlClient.SqlClient,
    definition: WorkflowDefinition,
  ): Effect.fn.Return<ReviewedRemoteScope | undefined, Workflows.WorkflowInputError> {
    yield* authorizeHumanWorkflowStart(sql, definition);
    if (definition.plan?.remoteReadTarget === undefined) return undefined;
    const human = yield* HumanWorkflowStart;
    if (!human?.remoteReadApproval || !definition.agent) {
      return yield* new Workflows.WorkflowInputError({
        problem: "The exact remote read scope has not been reviewed.",
      });
    }
    const scope = yield* freezeReviewedRemoteScopeInTx(
      definition.agent.botId,
      human.remoteReadApproval,
      human.principal.sessionId,
    ).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.mapError(
        () =>
          new Workflows.WorkflowInputError({ problem: "The remote read scope is unavailable." }),
      ),
    );
    if (!scope)
      return yield* new Workflows.WorkflowInputError({
        problem: "The paired Host and exact project grant must be active before starting.",
      });
    return scope;
  },
);

export const startHumanWorkflow = Effect.fn("Workflows.startFromHost")(function* (
  workflows: Workflows.Workflows["Service"],
  session: {
    readonly sessionId: string;
    readonly subject: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  },
  input: WorkflowStartInput,
) {
  const principal = verifyHumanOperatePrincipal(session);
  if (principal === undefined) {
    return yield* new WorkflowRequestError({
      message: "Only a verified human can start a workflow.",
    });
  }
  const started = yield* workflows
    .start(input.workflow, input.input ?? {}, {
      idempotencyKey: input.idempotencyKey,
      ...(input.version === undefined ? {} : { version: input.version }),
    })
    .pipe(
      Effect.provideService(HumanWorkflowStart, {
        principal,
        responsibleBotId: input.responsibleBotId,
        projectId: input.projectId,
        version: input.version,
        remoteReadApproval: input.remoteReadApproval,
      }),
      Effect.mapError((error) => new WorkflowRequestError({ message: error.message })),
    );
  return { runId: started.runId };
});
