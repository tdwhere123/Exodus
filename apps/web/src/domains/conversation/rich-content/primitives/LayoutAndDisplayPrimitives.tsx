import type {
  RichBadgeProps,
  RichCardProps,
  RichDividerProps,
  RichGridProps,
  RichMetricProps,
  RichPrimitiveStateValue,
  RichStackProps,
  RichStepsProps,
  RichTabsProps,
  RichTextProps,
} from "@exodus/contracts/content";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { Check, CheckCircle, Copy, Minus, TrendDown, TrendUp, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Tabs, TabsList, TabsPanel, TabsTab } from "~/ui/layout/tabs";

import { formatMetricDisplayValue } from "../display/richDisplayFormat";

function formatBoundState(value: RichPrimitiveStateValue | undefined): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

export function PrimitiveStack({
  component,
  children,
}: {
  readonly component: RichStackProps;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot="rich-stack"
      data-component-id={component.id}
      data-dir={component.dir ?? "v"}
      data-gap={component.gap ?? "sm"}
      data-align={component.align ?? "stretch"}
      data-wrap={component.wrap ? "true" : undefined}
    >
      {children}
    </div>
  );
}

export function PrimitiveGrid({
  component,
  children,
}: {
  readonly component: RichGridProps;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot="rich-grid"
      data-component-id={component.id}
      data-cols={component.cols !== undefined ? String(component.cols) : "auto"}
      data-gap={component.gap ?? "sm"}
    >
      {children}
    </div>
  );
}

export function PrimitiveCard({
  component,
  children,
}: {
  readonly component: RichCardProps;
  readonly children: ReactNode;
}) {
  return (
    <section
      data-slot="rich-card"
      data-component-id={component.id}
      data-tone={component.tone ?? "default"}
      aria-label={component.title ?? undefined}
    >
      {(component.title || component.subtitle) && (
        <header data-slot="rich-card-header">
          {component.title && <h4 data-slot="rich-card-title">{component.title}</h4>}
          {component.subtitle && <p data-slot="rich-card-subtitle">{component.subtitle}</p>}
        </header>
      )}
      <div data-slot="rich-card-body">{children}</div>
    </section>
  );
}

export function PrimitiveTabs({
  component,
  stateValues,
  onSetState,
  panels,
}: {
  readonly component: RichTabsProps;
  readonly stateValues: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly onSetState: (key: string, value: RichPrimitiveStateValue) => void;
  readonly panels: ReadonlyArray<ReactNode>;
}) {
  const key = component.bind ?? `__tabs_${component.id}`;
  const stateTab = typeof stateValues[key] === "string" ? (stateValues[key] as string) : undefined;
  const activeTab =
    stateTab && component.items.some((item) => item.id === stateTab)
      ? stateTab
      : (component.defaultTab ?? component.items[0]?.id ?? "");

  return (
    <div data-slot="rich-tabs" data-component-id={component.id}>
      <Tabs
        value={activeTab}
        onValueChange={(nextValue) => {
          if (typeof nextValue === "string") onSetState(key, nextValue);
        }}
      >
        <TabsList variant="pill">
          {component.items.map((item) => (
            <TabsTab key={item.id} value={item.id}>
              {item.label}
            </TabsTab>
          ))}
        </TabsList>
        {component.items.map((item, idx) => (
          <TabsPanel key={item.id} value={item.id} keepMounted={false}>
            {panels[idx] ?? null}
          </TabsPanel>
        ))}
      </Tabs>
    </div>
  );
}

export function PrimitiveDivider({ component }: { readonly component: RichDividerProps }) {
  return (
    <div data-slot="rich-divider" data-component-id={component.id} role="separator">
      <span data-slot="rich-divider-line" />
      {component.label && <span data-slot="rich-divider-label">{component.label}</span>}
      {component.label && <span data-slot="rich-divider-line" />}
    </div>
  );
}

export function PrimitiveText({
  component,
  stateValues,
}: {
  readonly component: RichTextProps;
  readonly stateValues: Readonly<Record<string, RichPrimitiveStateValue>>;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const boundText =
    component.bind !== undefined ? formatBoundState(stateValues[component.bind]) : "";
  const content =
    boundText.length > 0 ? boundText : (component.text ?? (component.bind ? "-" : ""));

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(content).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      });
    }
  };

  return (
    <div
      data-slot="rich-text-block"
      data-component-id={component.id}
      data-variant={component.variant ?? "body"}
      data-mono={component.mono || component.variant === "code" ? "true" : undefined}
    >
      {component.label && <span data-slot="rich-text-label">{component.label}</span>}
      <div data-slot="rich-text-value-row">
        <span data-slot="rich-text-value">{content}</span>
        {component.copyable && content.length > 0 && (
          <button
            type="button"
            data-slot="rich-copy-btn"
            aria-label={copied ? gt("Copied") : gt("Copy value")}
            onClick={handleCopy}
          >
            {copied ? (
              <Check aria-hidden="true" size={12} />
            ) : (
              <Copy aria-hidden="true" size={12} />
            )}
          </button>
        )}
      </div>
    </div>
  );
}

export function PrimitiveBadge({ component }: { readonly component: RichBadgeProps }) {
  return (
    <span
      data-slot="rich-badge"
      data-component-id={component.id}
      data-tone={component.tone ?? "neutral"}
    >
      {component.label}
    </span>
  );
}

export function PrimitiveMetric({ component }: { readonly component: RichMetricProps }) {
  const formatted = formatMetricDisplayValue(component.value);
  const ratioPct =
    component.ratio !== undefined
      ? Math.max(2, Math.min(100, Math.round(component.ratio * 100)))
      : null;

  return (
    <div data-slot="rich-metric-card" data-component-id={component.id}>
      <div data-slot="rich-metric-head">
        <span data-slot="rich-metric-label">{component.label}</span>
        {component.delta !== undefined && (
          <span
            data-slot="rich-metric-delta"
            data-trend={component.trend ?? "neutral"}
            data-ex-tabular=""
          >
            {component.trend === "up" && <TrendUp aria-hidden="true" size={12} />}
            {component.trend === "down" && <TrendDown aria-hidden="true" size={12} />}
            <span>{String(component.delta)}</span>
          </span>
        )}
      </div>
      <div data-slot="rich-metric-value-row">
        <span
          data-slot="rich-metric-value"
          data-ex-tabular=""
          data-unknown={formatted.unknown ? "true" : undefined}
        >
          {formatted.text}
        </span>
        {component.unit && !formatted.unknown && (
          <span data-slot="rich-metric-unit">{component.unit}</span>
        )}
      </div>
      {ratioPct !== null && (
        <div data-slot="rich-metric-track" aria-hidden="true">
          <span data-slot="rich-metric-fill" style={{ inlineSize: `${ratioPct}%` }} />
        </div>
      )}
      {component.baseline !== undefined && (
        <span data-slot="rich-metric-baseline" data-ex-tabular="">
          {String(component.baseline)}
        </span>
      )}
    </div>
  );
}

export function PrimitiveSteps({ component }: { readonly component: RichStepsProps }) {
  return (
    <section
      data-slot="rich-steps-card"
      data-component-id={component.id}
      aria-label={component.title ?? undefined}
    >
      {(component.title || component.subtitle) && (
        <header data-slot="rich-card-header">
          {component.title && <h4 data-slot="rich-card-title">{component.title}</h4>}
          {component.subtitle && <p data-slot="rich-card-subtitle">{component.subtitle}</p>}
        </header>
      )}
      <ol data-slot="rich-steps-list">
        {component.steps.map((step, idx) => {
          const isLast = idx === component.steps.length - 1;
          return (
            <li
              key={step.stepId ?? `${step.title}-${idx}`}
              data-slot="rich-step-item"
              data-status={step.status}
              data-last={isLast ? "true" : undefined}
            >
              <span data-slot="rich-step-rail" aria-hidden="true">
                <span data-slot="rich-step-node" data-status={step.status}>
                  {step.status === "done" ? (
                    <CheckCircle size={15} weight="fill" />
                  ) : step.status === "active" ? (
                    <Spinner size="sm" aria-hidden="true" />
                  ) : step.status === "failed" ? (
                    <WarningCircle size={15} weight="fill" />
                  ) : (
                    <Minus size={12} />
                  )}
                </span>
                {!isLast && <span data-slot="rich-step-connector" data-status={step.status} />}
              </span>
              <div data-slot="rich-step-body">
                <div data-slot="rich-step-head">
                  <span data-slot="rich-step-title">{step.title}</span>
                  {step.meta && (
                    <span data-slot="rich-step-meta" data-ex-tabular="">
                      {step.meta}
                    </span>
                  )}
                </div>
                {step.description && <p data-slot="rich-step-desc">{step.description}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
