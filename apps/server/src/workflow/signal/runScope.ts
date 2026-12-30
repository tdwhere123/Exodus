import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import type { OpenedTrigger, ScheduleTrigger, WebhookTrigger } from "../definition/triggers.ts";
import type { WorkflowAgentAssignment } from "../step/WorkflowAgents.ts";
import type { WorkflowWriteScope } from "../observation/WorkflowForge.ts";
import type { RunRow, WorkflowStore } from "../run/WorkflowStore.ts";

export interface TriggerRunScope extends WorkflowWriteScope {
  readonly requiresBot: boolean;
  readonly agent?: WorkflowAgentAssignment | undefined;
}

export const readWorkflowRunScope = Effect.fn("WorkflowTriggers.runScope")(function* (
  runId: string,
  store: WorkflowStore["Service"],
  definitions: ReadonlyMap<
    string,
    {
      readonly triggers: ReadonlyArray<OpenedTrigger | ScheduleTrigger | WebhookTrigger>;
      readonly deduplicateByInput?: boolean;
      readonly agent?: WorkflowAgentAssignment | undefined;
    }
  >,
  projectIdOf: (project: string) => Effect.Effect<ProjectId | undefined>,
): Effect.fn.Return<TriggerRunScope> {
  let current: string | null = runId;
  let requiresBot = false;
  let agent: WorkflowAgentAssignment | undefined;
  let allowedProjects: ReadonlyArray<ProjectId | null> | undefined;
  const seen = new Set<string>();
  const bots = new Set<WorkflowAgentAssignment["botId"]>();
  const restrict = (scope: ReadonlyArray<ProjectId | null>) => {
    allowedProjects =
      allowedProjects === undefined ? scope : allowedProjects.filter((id) => scope.includes(id));
  };
  while (current !== null) {
    if (seen.has(current)) return { allowedProjectIds: [], requiresBot: true };
    seen.add(current);
    const row: RunRow | undefined = yield* store.run(current);
    const definition = row === undefined ? undefined : definitions.get(row.engine_tag);
    if (row === undefined || definition === undefined) {
      return { allowedProjectIds: [], requiresBot: true };
    }
    current = row.parent_run_id;
    const assignment = definition.agent;
    if (assignment !== undefined) {
      agent ??= assignment;
      bots.add(assignment.botId);
      restrict([assignment.projectId]);
    }
    const key = row.idempotency_key;
    const polled = key.startsWith("trigger:");
    // The first receipt must not decide the privileges of an action shared with a webhook.
    const triggered =
      polled ||
      key.startsWith("hook:") ||
      key.startsWith("schedule:") ||
      (definition.deduplicateByInput === true &&
        definition.triggers.some((trigger) => trigger.kind === "webhook"));
    requiresBot ||= triggered;
    if (polled) {
      const trigger = definition.triggers.find(
        (candidate) =>
          candidate.kind !== "webhook" &&
          key.startsWith(`trigger:${row.workflow}/${candidate.id}:`),
      );
      if (trigger !== undefined && "project" in trigger) {
        const projectId = yield* projectIdOf(trigger.project);
        restrict(projectId === undefined ? [] : [projectId]);
      } else if (trigger === undefined || assignment === undefined) {
        restrict([]);
      }
    } else if (triggered && assignment === undefined) {
      restrict([]);
    }
  }
  const [responsibleBotId, ...ancestorBotIds] = bots;
  const allowedProjectIds = allowedProjects?.filter((id) => id !== null);
  return {
    ...(allowedProjectIds === undefined ? {} : { allowedProjectIds }),
    ...(responsibleBotId === undefined ? {} : { responsibleBotId, ancestorBotIds }),
    requiresBot,
    agent: agent !== undefined && allowedProjects?.includes(agent.projectId) ? agent : undefined,
  };
});
