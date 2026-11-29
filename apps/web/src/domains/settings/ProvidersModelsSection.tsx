import { T, useGT, Var } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise, CheckCircle, MinusCircle, WarningCircle, XCircle } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import {
  formatCountValue,
  type ModelsSettingsData,
  type ProviderConnectionStatus,
  type ReasoningEffortLevel,
  type RuntimeHealthStatus,
} from "./settingsTypes";
import "./settings.css";

export interface ProvidersModelsSectionProps {
  readonly models: ModelsSettingsData;
  readonly onRefreshRuntime?: () => void;
  readonly onConfigureProvider?: ((providerId: string) => void) | undefined;
  readonly onChangeDefaultModel?: ((modelId: string) => void) | undefined;
  readonly onChangeReasoningEffort?: (effort: ReasoningEffortLevel) => void;
}

function renderRuntimeStatus(status: RuntimeHealthStatus) {
  switch (status) {
    case "healthy":
      return (
        <span data-slot="settings-status-indicator" data-tone="healthy">
          <CheckCircle size={14} weight="regular" aria-hidden="true" />
          <T>Healthy</T>
        </span>
      );
    case "degraded":
      return (
        <span data-slot="settings-status-indicator" data-tone="warning">
          <WarningCircle size={14} weight="regular" aria-hidden="true" />
          <T>Degraded</T>
        </span>
      );
    case "offline":
      return (
        <span data-slot="settings-status-indicator" data-tone="error">
          <XCircle size={14} weight="regular" aria-hidden="true" />
          <T>Offline</T>
        </span>
      );
  }
}

function renderProviderStatus(status: ProviderConnectionStatus) {
  switch (status) {
    case "connected":
      return (
        <span data-slot="settings-status-indicator" data-tone="healthy">
          <CheckCircle size={14} weight="regular" aria-hidden="true" />
          <T>Connected</T>
        </span>
      );
    case "needs_auth":
      return (
        <span data-slot="settings-status-indicator" data-tone="warning">
          <WarningCircle size={14} weight="regular" aria-hidden="true" />
          <T>Needs sign-in</T>
        </span>
      );
    case "error":
      return (
        <span data-slot="settings-status-indicator" data-tone="error">
          <XCircle size={14} weight="regular" aria-hidden="true" />
          <T>Error</T>
        </span>
      );
    case "disconnected":
      return (
        <span data-slot="settings-status-indicator" data-tone="muted">
          <MinusCircle size={14} weight="regular" aria-hidden="true" />
          <T>Not connected</T>
        </span>
      );
  }
}

function ProviderRow({
  provider,
  onConfigureProvider,
}: { provider: ModelsSettingsData["providers"][number] } & Pick<
  ProvidersModelsSectionProps,
  "onConfigureProvider"
>) {
  const gt = useGT();
  const descriptionParts: Array<string> = [];
  if (provider.modelCount !== null) {
    descriptionParts.push(gt("{count} models", { count: formatCountValue(provider.modelCount) }));
  }
  if (provider.accountLabel) {
    descriptionParts.push(provider.accountLabel);
  }
  const isDisconnected = provider.status === "disconnected" || provider.status === "needs_auth";

  return (
    <FormRow
      label={provider.name}
      description={descriptionParts.length > 0 ? descriptionParts.join(" · ") : undefined}
      control={
        <>
          {renderProviderStatus(provider.status)}
          {onConfigureProvider ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => onConfigureProvider(provider.id)}
            >
              {isDisconnected ? <T>Connect</T> : <T>Configure</T>}
            </Button>
          ) : null}
        </>
      }
    />
  );
}

function DefaultModel({
  models,
  onChangeDefaultModel,
}: Pick<ProvidersModelsSectionProps, "models" | "onChangeDefaultModel">) {
  const gt = useGT();
  const selectedModel = models.availableModels.find((model) => model.id === models.defaultModelId);
  return models.availableModels.length > 0 ? (
    <Select
      value={models.defaultModelId}
      disabled={!onChangeDefaultModel}
      onValueChange={(value) => {
        if (typeof value === "string") onChangeDefaultModel?.(value);
      }}
    >
      <SelectTrigger size="sm" data-slot="settings-select-trigger" aria-label={gt("Default model")}>
        <SelectValue>{selectedModel ? selectedModel.label : <T>Select model</T>}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {models.availableModels.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            <T>
              <Var>{option.label}</Var> (<Var>{option.providerName}</Var>)
            </T>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  ) : (
    <span data-slot="settings-mono-value">
      <T>Unavailable</T>
    </span>
  );
}

function ModelDefaults({
  models,
  onChangeReasoningEffort,
  onChangeDefaultModel,
}: ProvidersModelsSectionProps) {
  const gt = useGT();
  /* oxlint-disable exodus/no-untranslated-copy -- reasoning effort labels remain canonical English */
  const effortItems: ReadonlyArray<SegmentedControlItem<ReasoningEffortLevel>> = [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra High" },
  ];
  /* oxlint-enable exodus/no-untranslated-copy */

  return (
    <FormSection title={<T>Defaults</T>}>
      <InsetGroup>
        <FormRow
          label={<T>Default model</T>}
          description={<T>Used for new conversations when a bot has no override.</T>}
          control={<DefaultModel models={models} onChangeDefaultModel={onChangeDefaultModel} />}
        />
        <FormRow
          label={<T>Reasoning effort</T>}
          description={<T>Default thinking depth for models that support it.</T>}
          control={
            onChangeReasoningEffort ? (
              <SegmentedControl
                ariaLabel={gt("Reasoning effort")}
                items={effortItems}
                value={models.reasoningEffort}
                onValueChange={onChangeReasoningEffort}
              />
            ) : (
              effortItems.find((item) => item.id === models.reasoningEffort)?.label
            )
          }
        />
      </InsetGroup>
    </FormSection>
  );
}

export function ProvidersModelsSection(props: ProvidersModelsSectionProps) {
  const { models, onRefreshRuntime, onConfigureProvider } = props;
  return (
    <>
      <FormSection
        title={<T>Pi runtime</T>}
        action={
          onRefreshRuntime ? (
            <Button size="xs" variant="ghost-muted" onClick={onRefreshRuntime}>
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Recheck</T>
            </Button>
          ) : undefined
        }
      >
        <InsetGroup>
          <FormRow
            label={<T>Pi agent runtime</T>}
            description={models.runtime.detail}
            control={
              <>
                {renderRuntimeStatus(models.runtime.status)}
                <span data-slot="settings-mono-value">{models.runtime.version}</span>
              </>
            }
          />
        </InsetGroup>
      </FormSection>

      <FormSection title={<T>Model providers</T>}>
        <InsetGroup>
          {models.providers.length === 0 ? (
            <FormRow
              label={<T>No model providers configured</T>}
              description={<T>Connect a provider through Pi to select models.</T>}
            />
          ) : (
            models.providers.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                onConfigureProvider={onConfigureProvider}
              />
            ))
          )}
        </InsetGroup>
      </FormSection>
      <ModelDefaults {...props} />
    </>
  );
}
