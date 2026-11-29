import { T, useGT } from "gt-react";

import { ArrowSquareOut, CaretRight } from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { InlineButton } from "~/ui/primitives/button";

import type { TimelineHandoff } from "./handoffTypes";
import "./handoff.css";

function handoffLabel(
  handoff: Exclude<TimelineHandoff, { kind: "chapter" }>,
  gt: ReturnType<typeof useGT>,
) {
  switch (handoff.kind) {
    case "model-switch":
      return handoff.handoffItems?.length || handoff.summary
        ? gt("Switched to {model}", { model: handoff.modelLabel })
        : gt("Switched to {model} · Continuing current context", { model: handoff.modelLabel });
    case "segment-switch":
      return handoff.projectName
        ? gt("Switched to project {project}", { project: handoff.projectName })
        : gt("Started a fresh segment");
    case "compaction":
      return gt("Earlier context compacted · Original preserved");
  }
}

export function TimelineHandoffDivider(handoff: TimelineHandoff) {
  const gt = useGT();

  if (handoff.kind === "chapter") {
    return (
      <div data-slot="handoff-line">
        <span data-slot="handoff-caption">
          <span>{handoff.title}</span>
          {handoff.timeLabel && (
            <>
              <span aria-hidden="true">·</span>
              <span>{handoff.timeLabel}</span>
            </>
          )}
        </span>
      </div>
    );
  }

  const coveredRange = handoff.kind === "compaction" ? handoff.coveredRange : undefined;
  const reasonLabel = handoff.kind === "segment-switch" ? handoff.reasonLabel : undefined;
  const items = handoff.handoffItems ?? [];
  const hasDetails = Boolean(handoff.summary || items.length || coveredRange);
  const caption = (
    <>
      <span>{handoffLabel(handoff, gt)}</span>
      {reasonLabel && <span>{reasonLabel}</span>}
    </>
  );

  if (!hasDetails) {
    return (
      <div data-slot="handoff-line">
        <span data-slot="handoff-caption">{caption}</span>
      </div>
    );
  }

  return (
    <Collapsible data-slot="handoff">
      <div data-slot="handoff-line">
        <CollapsibleTrigger data-slot="handoff-caption" data-trigger="">
          {caption}
          {handoff.kind !== "compaction" && (
            <span data-slot="handoff-trigger-detail">
              <T>What carried over</T>
            </span>
          )}
          <CaretRight data-slot="handoff-caret" size={12} aria-hidden="true" />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel animate={false}>
        <div data-slot="handoff-details">
          {coveredRange && (
            <p data-slot="handoff-range">{gt("Covered range: {range}", { range: coveredRange })}</p>
          )}
          {handoff.summary && <p>{handoff.summary}</p>}
          {items.length > 0 && (
            <ul role="list">
              {items.map((item) => (
                <li key={item.id} data-kind={item.kind}>
                  {item.onJumpToSource ? (
                    <InlineButton
                      tone="muted"
                      onClick={item.onJumpToSource}
                      aria-label={gt("Jump to source: {label}", { label: item.label })}
                    >
                      {item.label}
                      <ArrowSquareOut size={12} aria-hidden="true" />
                    </InlineButton>
                  ) : (
                    <span>{item.label}</span>
                  )}
                  {item.preview && <p>{item.preview}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
