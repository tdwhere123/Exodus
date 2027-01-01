import { Check, X } from "@phosphor-icons/react";
import { LayoutGroup, motion } from "motion/react";
import { useId } from "react";
import { useGT } from "gt-react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { INSTANT_TRANSITION, SPRING_SNAP, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { MobileBottomSheetShell } from "../components/MobileMotion";
import type { MobileModelCatalogStatus, MobileModelOption } from "../mobileState";

interface MobileEffortOption {
  readonly id: string | null;
  readonly label: string;
  readonly hint: string;
}

export function useMobileEffortOptions(
  effort: string | null,
  currentModel?: MobileModelOption | null,
) {
  const gt = useGT();
  const effortOptions: readonly MobileEffortOption[] = [
    { id: null, label: gt("Auto"), hint: gt("Use the model’s default effort") },
    ...(currentModel?.effortOptions ?? []).map(({ id, label }) => ({ id, label, hint: label })),
  ];
  const activeEffort = effortOptions.find((option) => option.id === effort) ?? {
    id: effort,
    label: effort ?? gt("Auto"),
    hint: gt("Saved effort unavailable"),
  };
  return { effortOptions, activeEffort };
}

export function MobileModelPickerSheet({
  models,
  catalogStatus,
  defaultModelLabel,
  reasoningEffort,
  targetName,
  disabled,
  effortOptions,
  activeEffort,
  onCloseOverlay,
  onSelectModel,
  onSelectEffort,
}: {
  readonly models: readonly MobileModelOption[];
  readonly catalogStatus?: MobileModelCatalogStatus | undefined;
  readonly defaultModelLabel?: string | undefined;
  readonly reasoningEffort: string | null;
  readonly targetName: string;
  readonly disabled?: boolean | undefined;
  readonly effortOptions: readonly MobileEffortOption[];
  readonly activeEffort: MobileEffortOption;
  readonly onCloseOverlay: () => void;
  readonly onSelectModel: (modelId: string, providerId: string) => void;
  readonly onSelectEffort: (effort: string | null) => void;
}) {
  const gt = useGT();
  const effortGroupId = useId();
  const reduced = useExodusReducedMotion();
  const subtitle = gt(
    "Changes {name}’s defaults for future turns. Running turns keep their model.",
    { name: targetName },
  );
  const status = catalogStatus ?? (models.length ? "ready" : "unavailable");

  return (
    <MobileBottomSheetShell
      label={gt("Choose model and reasoning effort")}
      surfacePart="sheet-pad"
      onClose={onCloseOverlay}
    >
      <div data-mobile-part="sheet-header">
        <div>
          <div data-mobile-part="sheet-title">{gt("Choose model and reasoning effort")}</div>
          <div data-mobile-part="sheet-subtitle">{subtitle}</div>
        </div>
        <button
          type="button"
          aria-label={gt("Close model picker")}
          data-mobile-part="sheet-close-btn"
          onClick={onCloseOverlay}
        >
          <X size={18} />
        </button>
      </div>

      {models.length === 0 ? (
        <p role="status" data-mobile-slot="body">
          {status === "checking"
            ? gt("Checking model availability…")
            : status === "offline"
              ? gt("Host offline. Reconnect before choosing a model.")
              : status === "no_target"
                ? gt("Choose a Bot first.")
                : gt(
                    "No models are available. Configure a provider on desktop or switch to a configured host.",
                  )}
        </p>
      ) : null}
      {models.length > 0 && !models.some((model) => model.isCurrent) && defaultModelLabel ? (
        <p role="status" data-mobile-slot="meta">
          {defaultModelLabel}
        </p>
      ) : null}
      <div data-mobile-part="model-list">
        {models.map((model) => (
          <button
            key={`${model.providerId}:${model.id}`}
            type="button"
            data-mobile-part="model-option"
            data-current={model.isCurrent}
            disabled={disabled}
            onClick={() => onSelectModel(model.id, model.providerId)}
          >
            <div data-mobile-part="row-inline-md">
              <ProviderMark id={model.providerMark} size={20} />
              <div data-mobile-part="min-w-0">
                <div data-mobile-part="model-name">
                  {model.name}{" "}
                  <span data-mobile-part="model-tag" data-current={model.isCurrent}>
                    · {model.isCurrent ? gt("Current") : model.tag}
                  </span>
                </div>
                <div data-mobile-part="model-desc">{model.description}</div>
              </div>
            </div>
            {model.isCurrent ? (
              <Check size={18} weight="bold" data-mobile-part="accent-icon" />
            ) : null}
          </button>
        ))}
      </div>

      {models.some((model) => model.isCurrent) && effortOptions.length > 1 ? (
        <>
          <div data-mobile-part="effort-header">
            <span data-mobile-part="effort-label">{gt("Reasoning effort")}</span>
            <span data-mobile-part="effort-hint">{activeEffort.hint}</span>
          </div>
          <LayoutGroup id={effortGroupId}>
            <div
              role="radiogroup"
              aria-label={gt("Reasoning effort")}
              data-mobile-part="effort-group"
            >
              {effortOptions.map((option) => {
                const selected = option.id === reasoningEffort;
                return (
                  <button
                    key={option.id ?? "auto"}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={disabled || !models.some((model) => model.isCurrent)}
                    data-selected={selected}
                    data-mobile-part="effort-btn"
                    onClick={() => onSelectEffort(option.id)}
                  >
                    {selected ? (
                      <motion.span
                        layoutId="mobile-effort-thumb"
                        data-mobile-part="effort-thumb"
                        transition={reduced ? INSTANT_TRANSITION : SPRING_SNAP}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span data-mobile-part="effort-btn-label">{option.label}</span>
                  </button>
                );
              })}
            </div>
          </LayoutGroup>
        </>
      ) : null}
    </MobileBottomSheetShell>
  );
}
