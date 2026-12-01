import { BotId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { WorkflowAgentAssignment } from "../step/WorkflowAgents.ts";

/** A project named by its folder instead of its id. */
export const isProjectPath = (project: string) => project.startsWith("/");

/** The duration `input` is, or an error that names `what` and shows one that reads. */
export const durationOf = (what: string, input: Duration.Input): Duration.Duration =>
  Option.getOrThrowWith(
    Duration.fromInput(input),
    () =>
      new Error(
        `${what} cannot read ${JSON.stringify(input)} as a duration. Write one such as "5 minutes".`,
      ),
  );

/**
 * Refuses an option the call does not take. A workflow file is not type-checked, so a misspelt or
 * renamed option would otherwise be dropped without a word.
 */
export const checkOptions = (
  what: string,
  options: object | undefined,
  allowed: ReadonlyArray<string>,
) => {
  if (options === undefined || options === null) return;
  const unknown = Object.keys(options).filter((key) => !allowed.includes(key));
  if (unknown.length === 0) return;
  const listed = (keys: ReadonlyArray<string>) => keys.map((key) => `\`${key}\``).join(", ");
  throw new Error(`${what} does not take ${listed(unknown)}. It takes ${listed(allowed)}.`);
};

/** What an authored `workflow(..., { agent })` may write: plain ids, not branded constructors. */
export type AgentAssignment = {
  readonly botId: string;
  readonly projectId: string | null;
  readonly target:
    | { readonly kind: "main"; readonly threadId: string }
    | { readonly kind: "worker"; readonly environment?: string };
};

const botId = Schema.decodeUnknownSync(BotId);
const projectId = Schema.decodeUnknownSync(ProjectId);
const threadId = Schema.decodeUnknownSync(ThreadId);

/** Brands and checks ids when a definitions file is loaded. */
export const assignedAgent = (
  assignment: AgentAssignment | undefined,
): WorkflowAgentAssignment | undefined => {
  if (assignment === undefined) return undefined;
  return {
    botId: botId(assignment.botId),
    projectId: assignment.projectId === null ? null : projectId(assignment.projectId),
    target:
      assignment.target.kind === "main"
        ? { kind: "main", threadId: threadId(assignment.target.threadId) }
        : assignment.target,
  };
};
