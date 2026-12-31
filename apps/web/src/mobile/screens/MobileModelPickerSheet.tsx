import { Check, X } from "@phosphor-icons/react";
import { LayoutGroup, motion } from "motion/react";
import { useId } from "react";
import { useGT, useLocale } from "gt-react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { INSTANT_TRANSITION, SPRING_SNAP, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { MobileBottomSheetShell } from "../components/MobileMotion";
import type { MobileModelOption } from "../mobileState";

interface MobileEffortOption {
  readonly id: string | null;
  readonly label: string;
  readonly hint: string;
}

export function useMobileEffortOptions(effort: string | null) {
  const gt = useGT();
  const effortOptions: readonly MobileEffortOption[] = [
    { id: null, label: gt("自动"), hint: gt("使用模型默认强度") },
    { id: "off", label: gt("关闭"), hint: gt("关闭 · 最快响应") },
    { id: "low", label: gt("低"), hint: gt("低 · 轻量推理") },
    { id: "medium", label: gt("中"), hint: gt("中 · 平衡质量与耗时") },
    { id: "high", label: gt("高"), hint: gt("高 · 深度推理") },
  ];
  const activeEffort = effortOptions.find((option) => option.id === effort) ?? {
    id: effort,
    label: effort ?? gt("自动"),
    hint: effort ?? gt("自动"),
  };

  return { effortOptions, activeEffort };
}

export function MobileModelPickerSheet({
  models,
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
  const subtitle = useLocale().startsWith("en")
    ? gt("Changes {name}’s defaults for future turns. Running turns keep their model.", {
        name: targetName,
      })
    : gt("修改 {name} 的默认模型和强度，后续轮次生效。进行中的回复保持原配置。", {
        name: targetName,
      });

  return (
    <MobileBottomSheetShell
      label={gt("选择模型与推理强度")}
      surfacePart="sheet-pad"
      onClose={onCloseOverlay}
    >
      <div data-mobile-part="sheet-header">
        <div>
          <div data-mobile-part="sheet-title">{gt("选择模型与推理强度")}</div>
          <div data-mobile-part="sheet-subtitle">{subtitle}</div>
        </div>
        <button
          type="button"
          aria-label={gt("关闭模型选择")}
          data-mobile-part="sheet-close-btn"
          onClick={onCloseOverlay}
        >
          <X size={18} />
        </button>
      </div>

      {models.length === 0 ? (
        <p role="status" data-mobile-slot="body">
          {gt(
            "No models are available. Connect to a host and configure a provider on desktop, or switch hosts in Devices & connection.",
          )}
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
                    · {model.isCurrent ? gt("当前") : model.tag}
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

      {models.length > 0 ? (
        <>
          <div data-mobile-part="effort-header">
            <span data-mobile-part="effort-label">{gt("推理强度")}</span>
            <span data-mobile-part="effort-hint">{activeEffort.hint}</span>
          </div>
          <LayoutGroup id={effortGroupId}>
            <div role="radiogroup" aria-label={gt("推理强度")} data-mobile-part="effort-group">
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
