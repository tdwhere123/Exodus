import type { WorkflowDefinitionProblem } from "@exodus/contracts/workflow";
import { engineTag, type WorkflowDefinition } from "./workflow.ts";

/**
 * What is wrong between files that each loaded, given the runs that have not ended, with the
 * files that could each be the cause.
 */
export const definitionProblems = (
  files: ReadonlyArray<{
    readonly name: string;
    readonly definitions: ReadonlyArray<WorkflowDefinition>;
  }>,
  unfinished: ReadonlyArray<{ readonly workflow: string; readonly version: number }>,
  before: ReadonlyMap<string, ReadonlyArray<WorkflowDefinition>> = new Map(),
): ReadonlyArray<{
  readonly problem: WorkflowDefinitionProblem;
  readonly files: ReadonlyArray<string>;
  readonly clash: boolean;
}> => {
  const owners = new Map<string, { trusted: Set<string>; plans: Set<string> }>();
  const where = new Map<string, Array<string>>();
  for (const file of files) {
    for (const definition of file.definitions) {
      const owner = owners.get(definition.name) ?? {
        trusted: new Set<string>(),
        plans: new Set<string>(),
      };
      (definition.plan ? owner.plans : owner.trusted).add(file.name);
      owners.set(definition.name, owner);
      where.set(engineTag(definition), [...(where.get(engineTag(definition)) ?? []), file.name]);
    }
  }
  const waiting = new Map<string, number>();
  for (const run of unfinished) {
    const tag = engineTag({ name: run.workflow, version: run.version });
    if (!where.has(tag)) waiting.set(tag, (waiting.get(tag) ?? 0) + 1);
  }
  return [
    ...[...owners].flatMap(([name, owner]) =>
      owner.trusted.size && owner.plans.size
        ? [
            {
              problem: {
                message: `Choose a separate name for structured and trusted workflows: ${name}.`,
              },
              files: [...owner.trusted, ...owner.plans],
              clash: true,
            },
          ]
        : [],
    ),
    ...[...where]
      .filter(([, names]) => names.length > 1)
      .map(([tag, names]) => ({
        problem: {
          message: `${tag} is defined twice, in ${[...new Set(names)].join(" and ")}. A workflow's name and version name one body.`,
        },
        files: [...new Set(names)],
        clash: true,
      })),
    ...[...waiting].map(([tag, runs]) => ({
      problem: {
        message: `${tag} is no longer defined, and ${runs} of its runs ${runs === 1 ? "has" : "have"} not ended. Keep that version until they end, or cancel them first.`,
      },
      files: [...before]
        .filter(([, definitions]) =>
          definitions.some((definition) => engineTag(definition) === tag),
        )
        .map(([name]) => name),
      clash: false,
    })),
  ];
};
