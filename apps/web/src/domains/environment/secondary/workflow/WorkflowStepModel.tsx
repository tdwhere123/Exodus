import {
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@exodus/client-runtime/execution";
import { evaluateBotModelReadiness } from "@exodus/shared/exodusModelReadiness";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { WorkflowNode } from "@exodus/contracts/workflow";
import { T, useGT } from "gt-react";
import { useEnvironmentProviders } from "~/environments/environments";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";

type Selection = NonNullable<WorkflowNode["modelSelection"]>;
const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const hasEffort = (id: string): id is (typeof levels)[number] =>
  levels.some((level) => level === id);
const modelKey = (selection: Selection) => JSON.stringify([selection.instanceId, selection.model]);

export function WorkflowStepModel({
  environmentId,
  botId,
  selection,
  onChange,
}: {
  environmentId: EnvironmentId;
  botId: BotId | null;
  selection: WorkflowNode["modelSelection"];
  onChange: (selection: WorkflowNode["modelSelection"]) => void;
}) {
  const gt = useGT();
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const options = providers.flatMap((provider) =>
    provider.driver !== "pi" || botId === null
      ? []
      : provider.models.flatMap((model) => {
          const value: Selection = {
            instanceId: provider.instanceId,
            model: model.slug,
            effort: null,
          };
          if (model.supportsTextGeneration === false || !/^[^/\s]+\/\S+$/.test(model.slug))
            return [];
          const ready = evaluateBotModelReadiness({ botId, defaultModel: value }, providers, {
            defaultEffort: "off",
            cwd: null,
          });
          if (
            ready.status !== "ready" ||
            ready.model?.model !== model.slug ||
            ready.model.instanceId !== value.instanceId
          )
            return [];
          const reasoning = model.capabilities?.optionDescriptors?.find(isReasoningSelect);
          const efforts = reasoning
            ? selectableProviderOptionChoices(reasoning).filter((option) => hasEffort(option.id))
            : [];
          return [
            {
              value,
              label: model.shortName ?? model.name,
              provider: provider.displayName ?? provider.driver,
              efforts,
            },
          ];
        }),
  );
  const selected = selection ? modelKey(selection) : "";
  const active = options.find((option) => modelKey(option.value) === selected);
  return (
    <fieldset className="grid gap-2">
      <legend>
        <T>Worker model</T>
      </legend>
      <label className="flex items-center gap-2">
        {selection && (
          <ProviderMark
            id={resolveProviderMarkId(selection.model, "custom")}
            size={18}
            variant="model"
          />
        )}
        <select
          aria-label={gt("Worker model")}
          className="min-w-0 flex-1"
          value={selected}
          onChange={(event) =>
            onChange(options.find((option) => modelKey(option.value) === event.target.value)?.value)
          }
        >
          <option value="">{gt("Bot default model")}</option>
          {selection && !active && (
            <option value={selected} disabled>
              {selection.model}
            </option>
          )}
          {options.map((option) => (
            <option key={modelKey(option.value)} value={modelKey(option.value)}>
              {option.label} · {option.provider}
            </option>
          ))}
        </select>
      </label>
      {selection && !active && (
        <p role="status">
          <T>This model is not currently available.</T>
        </p>
      )}
      {selection && active && (active.efforts.length > 0 || selection.effort !== null) && (
        <label className="flex items-center justify-between gap-2">
          <T>Effort</T>
          <select
            value={selection.effort ?? ""}
            onChange={(event) =>
              onChange({
                ...selection,
                effort: hasEffort(event.target.value) ? event.target.value : null,
              })
            }
          >
            <option value="">{gt("Default")}</option>
            {selection.effort !== null &&
              !active.efforts.some((option) => option.id === selection.effort) && (
                <option value={selection.effort} disabled>
                  {selection.effort}
                </option>
              )}
            {active.efforts.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </fieldset>
  );
}
