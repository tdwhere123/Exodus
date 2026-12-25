import { Check, X } from "@phosphor-icons/react";
import { LayoutGroup, motion } from "motion/react";
import { useId } from "react";
import { useGT } from "gt-react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { INSTANT_TRANSITION, SPRING_SNAP, useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { MobileBottomSheetShell } from "../components/MobileMotion";
import type { MobileModelOption } from "../mobileState";

export interface MobileEffortOption {
  readonly id: "off" | "low" | "medium" | "high";
  readonly label: string;
  readonly hint: string;
}

export function MobileModelPickerSheet({
  models,
  reasoningEffort,
  targetName,
  projectName,
  scope = "chat",
  effortOptions,
  activeEffort,
  onCloseOverlay,
  onSelectModel,
  onSelectEffort,
}: {
  readonly models: readonly MobileModelOption[];
  readonly reasoningEffort: "off" | "low" | "medium" | "high";
  readonly targetName: string;
  readonly projectName: string | null;
  readonly scope?: "chat" | "bot-default" | undefined;
  readonly effortOptions: readonly MobileEffortOption[];
  readonly activeEffort: MobileEffortOption;
  readonly onCloseOverlay: () => void;
  readonly onSelectModel: (modelId: string, providerId: string) => void;
  readonly onSelectEffort: (effort: "off" | "low" | "medium" | "high") => void;
}) {
  const gt = useGT();
  const effortGroupId = useId();
  const reduced = useExodusReducedMotion();
  const subtitle =
    scope === "bot-default"
      ? gt("修改 {botName} 的默认模型与推理强度", { botName: targetName })
      : projectName
        ? gt("仅作用于当前会话 {botName}（{project}），不修改默认模型", {
            botName: targetName,
            project: projectName,
          })
        : gt("仅作用于当前会话 {botName}，不修改默认模型", { botName: targetName });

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

      <div data-mobile-part="model-list">
        {models.map((model) => (
          <button
            key={`${model.providerId}:${model.id}`}
            type="button"
            data-mobile-part="model-option"
            data-current={model.isCurrent}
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
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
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
    </MobileBottomSheetShell>
  );
}
