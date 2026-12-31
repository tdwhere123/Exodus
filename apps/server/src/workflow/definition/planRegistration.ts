import {
  WorkflowPlan,
  type WorkflowDefinitionChangeResult,
  type WorkflowDefinitionFiles,
  type WorkflowDefinitionFile,
  type WorkflowPlanConfirmationResult,
  type WorkflowPlanProposalBase,
} from "@exodus/contracts/workflow";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

export const planFilename = (plan: Pick<WorkflowPlan, "name" | "version">) =>
  `${plan.name}.${plan.version}.flow.json`;
const decodePlan = Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowPlan), {
  onExcessProperty: "error",
});
const encodePlan = Schema.encodeEffect(Schema.fromJsonString(WorkflowPlan, { space: 2 }));
const readPlan = (file: WorkflowDefinitionFile) => {
  const plan = Option.getOrUndefined(decodePlan(file.source));
  return plan && planFilename(plan) === file.name ? plan : undefined;
};
const registered = (file: WorkflowDefinitionFile, plan: WorkflowPlan) =>
  file.problems.length === 0 && file.workflows.includes(`${plan.name}@${plan.version}`);

export function isRegisteredWorkflowPlan(
  files: WorkflowDefinitionFiles,
  plan: WorkflowPlan,
  digest: string,
): boolean {
  const file = files.files.find((file) => file.name === planFilename(plan));
  const saved = file && readPlan(file);
  return !!(file && saved && canonicalJsonDigest(saved) === digest && registered(file, saved));
}

export function workflowPlanBase(
  files: WorkflowDefinitionFiles,
  name: string,
): { readonly base: WorkflowPlanProposalBase } | { readonly problem: string } {
  if (files.single || files.problem !== null)
    return { problem: "This workflow registry cannot accept a new structured version." };
  let base: WorkflowPlanProposalBase = null;
  for (const file of files.files) {
    const sameName = file.workflows.some((tag) => tag.startsWith(name + "@"));
    if (!file.name.startsWith(name + ".") || !file.name.endsWith(".flow.json")) {
      if (sameName) return { problem: "Choose a name separate from trusted workflow code." };
      continue;
    }
    const plan = readPlan(file);
    if (!plan || plan.name !== name || !registered(file, plan))
      return { problem: "The existing workflow version could not be verified." };
    if (base === null || plan.version > base.version)
      base = { version: plan.version, digest: canonicalJsonDigest(plan) };
  }
  return { base };
}

/** Called under the existing workflow definition lock. A duplicate approved
 * file with identical bytes/semantics can recover after a lost save response,
 * but never overwrites a version or silently rebases an old proposal. */
export const registerApprovedWorkflowPlan = Effect.fn("WorkflowDefinitions.registerPlan")(
  function* (
    deps: {
      readonly read: Effect.Effect<WorkflowDefinitionFiles>;
      readonly save: (
        name: string,
        source: string,
      ) => Effect.Effect<WorkflowDefinitionChangeResult>;
      readonly reload: () => Effect.Effect<boolean>;
    },
    plan: WorkflowPlan,
    base: WorkflowPlanProposalBase,
  ): Effect.fn.Return<WorkflowPlanConfirmationResult> {
    const planDigest = canonicalJsonDigest(plan);
    const identity = { workflow: plan.name, version: plan.version, planDigest };
    const reject = (message: string): WorkflowPlanConfirmationResult => ({
      ...identity,
      registered: false,
      changed: false,
      problems: [{ message }],
    });
    const name = planFilename(plan);
    const find = (files: WorkflowDefinitionFiles) => files.files.find((file) => file.name === name);
    const files = yield* deps.read;
    const existing = find(files);
    if (existing) {
      const saved = readPlan(existing);
      if (!saved || canonicalJsonDigest(saved) !== planDigest)
        return reject("This workflow version already contains different content.");
      if (!registered(existing, saved)) {
        if (!(yield* deps.reload())) return reject("The saved version is not registered.");
      }
      const verified = find(yield* deps.read);
      const actual = verified && readPlan(verified);
      if (
        !verified ||
        !actual ||
        canonicalJsonDigest(actual) !== planDigest ||
        !registered(verified, actual)
      )
        return reject("The saved version is not registered.");
      return { ...identity, registered: true, changed: false, problems: [] };
    }
    const current = workflowPlanBase(files, plan.name);
    if ("problem" in current) return reject(current.problem);
    if (
      canonicalJsonDigest(current.base) !== canonicalJsonDigest(base) ||
      plan.version !== (base?.version ?? 0) + 1
    )
      return reject(
        "The workflow changed since this proposal was prepared. Review a fresh version.",
      );
    const source = yield* encodePlan(plan).pipe(Effect.option);
    if (Option.isNone(source)) return reject("The workflow plan could not be encoded.");
    const written = yield* deps.save(name, source.value);
    if (!written.changed || written.problems.length)
      return { ...identity, registered: false, ...written };
    const saved = find(yield* deps.read);
    const actual = saved && readPlan(saved);
    return saved &&
      actual &&
      canonicalJsonDigest(actual) === planDigest &&
      registered(saved, actual)
      ? { ...identity, registered: true, ...written }
      : {
          ...identity,
          registered: false,
          changed: true,
          problems: [{ message: "The written version is not registered." }],
        };
  },
);
