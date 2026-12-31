import type { WorkflowStep } from "@exodus/contracts/workflow";
import { T, useGT } from "gt-react";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

/** Historical execution evidence; never substitute the Bot's current default. */
export type WorkflowModelEvidence = NonNullable<WorkflowStep["modelEvidence"]>;
export type WorkflowModelsByStep = ReadonlyMap<string, WorkflowModelEvidence>;

export function uniqueWorkflowModels(evidence: readonly WorkflowModelEvidence[]) {
  const unique = new Map<string, WorkflowModelEvidence>();
  for (const value of evidence) {
    const model = value.executedModel ?? value.model;
    const prior = unique.get(model);
    if (!prior || (!prior.executedModel && value.executedModel)) unique.set(model, value);
  }
  return [...unique.values()];
}

export function WorkflowModelMarks({
  evidence,
  showNames = false,
}: {
  readonly evidence: readonly WorkflowModelEvidence[];
  readonly showNames?: boolean;
}) {
  const gt = useGT();
  return (
    <span data-slot="workflow-model-marks">
      {uniqueWorkflowModels(evidence).map((value) => {
        const model = value.executedModel ?? value.model;
        const name = model.split("/").at(-1) ?? model;
        const source = value.executedModel
          ? gt("Provider-reported model")
          : gt("Model selected for this run");
        if (!showNames)
          return (
            <span
              key={model}
              data-slot="workflow-model-chip"
              role="img"
              aria-label={model + " · " + source}
            >
              <ProviderMark id={resolveProviderMarkId(model, "custom")} size={16} variant="model" />
            </span>
          );
        return (
          <Tooltip key={model}>
            <TooltipTrigger
              render={<span tabIndex={0} />}
              data-slot="workflow-model-chip"
              aria-label={model + " · " + source}
            >
              <ProviderMark id={resolveProviderMarkId(model, "custom")} size={16} variant="model" />
              <span>{name}</span>
            </TooltipTrigger>
            <TooltipPopup>
              {model}
              <br />
              {source}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </span>
  );
}

export function WorkflowModelSummary({
  models,
  unknown = false,
}: {
  readonly models?: WorkflowModelsByStep | undefined;
  readonly unknown?: boolean;
}) {
  const gt = useGT();
  if (!models?.size && !unknown) return null;
  const evidence = [...(models?.values() ?? [])];
  return (
    <div
      data-slot="workflow-model-summary"
      role="group"
      aria-label={gt("Recorded execution models")}
    >
      <span>
        <T>Models</T>
      </span>
      <WorkflowModelMarks evidence={evidence} showNames />
      {unknown && (
        <span data-slot="workflow-model-unknown">
          <T>Some models are unknown</T>
        </span>
      )}
    </div>
  );
}
