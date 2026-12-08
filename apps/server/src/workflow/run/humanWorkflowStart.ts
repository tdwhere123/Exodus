import type { AuthEnvironmentScope } from "@exodus/contracts/access";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { WorkflowRequestError, type WorkflowStartInput } from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  isVerifiedHumanOperatePrincipal,
  verifyHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import type { WorkflowDefinition } from "../definition/workflow.ts";
import { checkWorkflowBot } from "../step/WorkflowAgents.ts";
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
  if (human === undefined) return;
  if (!isVerifiedHumanOperatePrincipal(human.principal)) {
    return yield* new Workflows.WorkflowInputError({
      problem: "Only a verified human can start a workflow from the host.",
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
      }),
      Effect.mapError((error) => new WorkflowRequestError({ message: error.message })),
    );
  return { runId: started.runId };
});
