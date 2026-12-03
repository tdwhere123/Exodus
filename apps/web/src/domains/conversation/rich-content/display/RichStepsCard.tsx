import type { RichStepItem, RichStepStatus, RichStepsComponent } from "@exodus/contracts/content";
import { T, useGT } from "gt-react";

import { cn } from "~/ui/cn";
import { Check } from "~/ui/icons";

import "./rich-display.css";
import "./rich-structured.css";

export interface RichStepsCardProps {
  readonly component: RichStepsComponent;
  readonly className?: string | undefined;
}

interface KeyedStepEntry {
  readonly step: RichStepItem;
  readonly stepKey: string;
  readonly isLast: boolean;
}

function buildKeyedSteps(steps: ReadonlyArray<RichStepItem>): ReadonlyArray<KeyedStepEntry> {
  const counts = new Map<string, number>();
  return steps.map((step, index) => {
    const base = step.stepId ?? step.title;
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return {
      step,
      stepKey: seen === 1 ? base : `${base}#${seen}`,
      isLast: index === steps.length - 1,
    };
  });
}

function StepStatusSrText({ status }: { readonly status: RichStepStatus }) {
  switch (status) {
    case "done":
      return (
        <span className="sr-only">
          <T>Completed</T>
        </span>
      );
    case "active":
      return (
        <span className="sr-only">
          <T>In progress</T>
        </span>
      );
    case "waiting":
      return (
        <span className="sr-only">
          <T>Waiting</T>
        </span>
      );
    case "failed":
      return null;
  }
}

export function RichStepsCard({ component, className }: RichStepsCardProps) {
  const gt = useGT();
  const headingTitle = component.title ?? gt("Progress");
  const entries = buildKeyedSteps(component.steps);
  const doneCount = component.steps.filter((step) => step.status === "done").length;

  return (
    <section
      aria-label={headingTitle}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="steps"
      data-slot="rich-steps-card"
    >
      <div data-slot="rich-steps-header">
        <div data-slot="rich-steps-heading-stack">
          <h4 data-slot="rich-card-title">{headingTitle}</h4>
          {component.subtitle !== undefined && (
            <p data-slot="rich-steps-subtitle">{component.subtitle}</p>
          )}
        </div>
        <span data-ex-tabular="" data-slot="rich-steps-summary">
          {`${doneCount} / ${component.steps.length}`}
        </span>
      </div>

      <ol data-slot="rich-steps-list">
        {entries.map(({ step, stepKey, isLast }) => (
          <li data-slot="rich-step-item" data-status={step.status} key={stepKey}>
            <div aria-hidden="true" data-slot="rich-step-rail">
              <span data-slot="rich-step-node" data-status={step.status}>
                {step.status === "done" && <Check aria-hidden size={9} weight="bold" />}
              </span>
              {!isLast && (
                <span
                  data-filled={step.status === "done" ? "true" : undefined}
                  data-slot="rich-step-connector"
                />
              )}
            </div>

            <div data-slot="rich-step-body">
              <div data-slot="rich-step-header">
                <div data-slot="rich-step-title-group">
                  <span data-slot="rich-step-title">{step.title}</span>
                  <StepStatusSrText status={step.status} />
                  {step.status === "failed" && (
                    <span data-slot="rich-step-failed-tag">
                      <T>Failed</T>
                    </span>
                  )}
                </div>
                {step.meta !== undefined && (
                  <span data-ex-tabular="" data-slot="rich-step-meta">
                    {step.meta}
                  </span>
                )}
              </div>
              {step.description !== undefined && (
                <p data-slot="rich-step-description">{step.description}</p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
