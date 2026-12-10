import {
  collectRichUiNodes,
  findRichUiNodeById,
  type RichAnyView,
} from "@exodus/client-runtime/content";
import type {
  RichArtifactPreviewMode,
  RichButtonProps,
  RichComponentDegradeReason,
  RichExcerptProps,
  RichInvalidatedNode,
  RichPrimitiveStateValue,
  RichUiNode,
  RichUiPrimitiveKind,
} from "@exodus/contracts/content";
import type { ReactNode } from "react";

import {
  InvalidatedComponentCard,
  RichComponentBoundary,
  RichComponentFallbackCard,
} from "../registry/RichComponentBoundary";
import type {
  RichComponentActionFeedback,
  RichContentRegistry,
} from "../registry/richContentRegistry";
import { PrimitiveButton, PrimitiveChoice, PrimitiveField } from "./InteractivePrimitives";
import {
  PrimitiveBadge,
  PrimitiveCard,
  PrimitiveDivider,
  PrimitiveGrid,
  PrimitiveMetric,
  PrimitiveStack,
  PrimitiveSteps,
  PrimitiveTabs,
  PrimitiveText,
} from "./LayoutAndDisplayPrimitives";
import { PrimitiveChart } from "./PrimitiveChart";
import { PrimitiveTable } from "./PrimitiveTable";
import {
  PrimitiveArtifact,
  PrimitiveExcerpt,
  RichCitationsGroup,
  type RichCitationsGroupItem,
  type RichExcerptJumpTarget,
} from "./SourcePrimitives";
import { decodeValidatedRichNode } from "./richPrimitiveSafety";

export interface PrimitiveTreeContext {
  readonly view: RichAnyView;
  readonly registry: RichContentRegistry;
  readonly stateValues: Readonly<Record<string, RichPrimitiveStateValue>>;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly activeArtifactPreviewId: string | null;
  readonly serverActionAvailable: boolean;
  readonly actionFeedbackByComponentId:
    | Readonly<Record<string, RichComponentActionFeedback>>
    | undefined;
  readonly onSetState: (key: string, value: RichPrimitiveStateValue) => void;
  readonly onSetStates?:
    | ((updates: ReadonlyArray<readonly [string, RichPrimitiveStateValue]>) => void)
    | undefined;
  readonly onToggleState: (key: string, item?: string) => void;
  readonly onResetState: (key?: string) => void;
  readonly onOpenArtifact: (
    componentId: RichButtonProps["id"],
    mode: RichArtifactPreviewMode,
    sourceRef: Extract<RichUiNode, readonly ["artifact", unknown]>[1]["sourceRef"],
  ) => void;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
  readonly onSubmitAction: (component: RichButtonProps) => void | Promise<void>;
  readonly onComponentError?:
    | ((details: {
        readonly componentId: string;
        readonly kind: string | null;
        readonly error: unknown;
      }) => void)
    | undefined;
}

type SiblingSlot =
  | {
      readonly kind: "node";
      readonly key: string;
      readonly rawNode: unknown;
      readonly fallbackId: string;
      readonly isDuplicate: boolean;
    }
  | {
      readonly kind: "citations_group";
      readonly key: string;
      readonly items: ReadonlyArray<RichCitationsGroupItem>;
    };

function readRawNodeId(rawNode: unknown, index: number): string {
  if (Array.isArray(rawNode) && rawNode[1] && typeof rawNode[1] === "object") {
    const id = (rawNode[1] as { readonly id?: unknown }).id;
    if (typeof id === "string" && id.trim().length > 0) return id.trim();
  }
  return `node-${index}`;
}

function readRawTag(rawNode: unknown): string | null {
  return Array.isArray(rawNode) && typeof rawNode[0] === "string" ? rawNode[0] : null;
}

function partitionSiblingNodes(
  rawNodes: ReadonlyArray<unknown>,
  seenIds: Set<string>,
  depth: number,
  countRef: { count: number },
  registry: RichContentRegistry,
): ReadonlyArray<SiblingSlot> {
  const slots: Array<SiblingSlot> = [];
  let excerptRun: Array<RichCitationsGroupItem> = [];
  const excerptRendererReady = registry.resolveL2Component("excerpt").status === "ready";

  const flushExcerpts = () => {
    if (excerptRun.length === 0) return;
    if (excerptRun.length >= 2) {
      slots.push({
        kind: "citations_group",
        key: `citations:${excerptRun.map((entry) => entry.slotKey).join(",")}`,
        items: excerptRun,
      });
    } else {
      const only = excerptRun[0]!;
      slots.push({
        kind: "node",
        key: only.slotKey,
        rawNode: ["excerpt", only.component],
        fallbackId: only.rawId,
        isDuplicate: false,
      });
    }
    excerptRun = [];
  };

  rawNodes.forEach((rawNode, index) => {
    const rawId = readRawNodeId(rawNode, countRef.count + index);
    const isDuplicate = seenIds.has(rawId);
    if (!isDuplicate) seenIds.add(rawId);
    const key = isDuplicate ? `${rawId}#dup-${index}` : `${rawId}-${depth}-${index}`;

    if (
      !isDuplicate &&
      excerptRendererReady &&
      Array.isArray(rawNode) &&
      rawNode[0] === "excerpt"
    ) {
      const checked = decodeValidatedRichNode(rawNode, depth, { count: countRef.count });
      if (checked.ok && checked.node[0] === "excerpt") {
        countRef.count += 1;
        excerptRun.push({
          slotKey: key,
          rawId,
          component: checked.node[1] as RichExcerptProps,
        });
        return;
      }
    }

    flushExcerpts();
    slots.push({
      kind: "node",
      key,
      rawNode,
      fallbackId: isDuplicate ? `${rawId}#dup-${index}` : rawId,
      isDuplicate,
    });
  });

  flushExcerpts();
  return slots;
}

function resolveButtonTargetArtifact(
  nodes: ReadonlyArray<RichUiNode>,
  button: RichButtonProps,
): Extract<RichUiNode, readonly ["artifact", unknown]>[1] | null {
  if (button.action[0] !== "@OpenArtifact") return null;
  const opts = button.action[1];
  if (opts?.targetId) {
    const found = findRichUiNodeById(nodes, opts.targetId);
    if (found?.[0] === "artifact") return found[1];
  }
  if (opts?.sourceRef) {
    return {
      id: button.id,
      sourceRef: opts.sourceRef,
      previewMode: opts.previewMode ?? "file",
    };
  }
  const first = collectRichUiNodes(nodes).find((n) => n[0] === "artifact");
  return first?.[0] === "artifact" ? first[1] : null;
}

function resolveButtonTargetExcerpt(
  nodes: ReadonlyArray<RichUiNode>,
  button: RichButtonProps,
):
  | RichExcerptProps
  | { readonly id: RichButtonProps["id"]; readonly sourceRef: RichExcerptProps["sourceRef"] }
  | null {
  if (button.action[0] !== "@JumpSource") return null;
  const opts = button.action[1];
  if (opts?.targetId) {
    const found = findRichUiNodeById(nodes, opts.targetId);
    if (found?.[0] === "excerpt") return found[1];
  }
  if (opts?.sourceRef) {
    return { id: button.id, sourceRef: opts.sourceRef };
  }
  const first = collectRichUiNodes(nodes).find((n) => n[0] === "excerpt");
  return first?.[0] === "excerpt" ? first[1] : null;
}

function PrimitiveNodeContent({
  rawNode,
  fallbackId,
  isDuplicate,
  depth,
  seenIds,
  countRef,
  ctx,
}: {
  readonly rawNode: unknown;
  readonly fallbackId: string;
  readonly isDuplicate: boolean;
  readonly depth: number;
  readonly seenIds: Set<string>;
  readonly countRef: { count: number };
  readonly ctx: PrimitiveTreeContext;
}): ReactNode {
  if (isDuplicate) {
    return (
      <RichComponentFallbackCard
        componentId={fallbackId}
        originalKind={readRawTag(rawNode)}
        reason="duplicate_component_id"
      />
    );
  }

  const parsed = decodeValidatedRichNode(rawNode, depth, countRef);
  if (!parsed.ok) {
    return (
      <RichComponentFallbackCard
        componentId={parsed.id}
        originalKind={parsed.originalKind}
        reason={parsed.reason}
      />
    );
  }

  const node = parsed.node;
  const tag = node[0];

  if (tag === "degraded") {
    return (
      <RichComponentFallbackCard
        componentId={node[1].id}
        originalKind={node[1].originalKind}
        reason={node[1].reason as RichComponentDegradeReason}
      />
    );
  }
  if (tag === "invalidated") {
    return <InvalidatedComponentCard component={node as RichInvalidatedNode} />;
  }

  const resolution = ctx.registry.resolveL2Component(tag as RichUiPrimitiveKind);
  if (resolution.status !== "ready") {
    return (
      <RichComponentFallbackCard
        componentId={node[1].id}
        originalKind={resolution.originalKind}
        reason={resolution.reason}
      />
    );
  }

  const renderChildList = (children: ReadonlyArray<unknown>) =>
    renderNodeList(children, depth + 1, seenIds, countRef, ctx);

  switch (node[0]) {
    case "stack":
      return <PrimitiveStack component={node[1]}>{renderChildList(node.slice(2))}</PrimitiveStack>;
    case "grid":
      return <PrimitiveGrid component={node[1]}>{renderChildList(node.slice(2))}</PrimitiveGrid>;
    case "card":
      return <PrimitiveCard component={node[1]}>{renderChildList(node.slice(2))}</PrimitiveCard>;
    case "tabs":
      return (
        <PrimitiveTabs
          component={node[1]}
          stateValues={ctx.stateValues}
          onSetState={ctx.onSetState}
          panels={node
            .slice(2)
            .map((panelNode, idx) =>
              renderNodeList(
                [panelNode],
                depth + 1,
                new Set(seenIds),
                { count: countRef.count + idx },
                ctx,
              ),
            )}
        />
      );
    case "divider":
      return <PrimitiveDivider component={node[1]} />;
    case "text":
      return <PrimitiveText component={node[1]} stateValues={ctx.stateValues} />;
    case "badge":
      return <PrimitiveBadge component={node[1]} />;
    case "metric":
      return <PrimitiveMetric component={node[1]} />;
    case "table":
      return (
        <PrimitiveTable
          component={node[1]}
          stateValues={ctx.stateValues}
          onSetState={ctx.onSetState}
          onSetStates={ctx.onSetStates}
        />
      );
    case "chart":
      return <PrimitiveChart component={node[1]} />;
    case "steps":
      return <PrimitiveSteps component={node[1]} />;
    case "excerpt":
      return (
        <PrimitiveExcerpt
          component={node[1]}
          viewId={ctx.view.viewId}
          onJumpToSource={ctx.onJumpToSource}
        />
      );
    case "artifact":
      return (
        <PrimitiveArtifact
          component={node[1]}
          isSelected={ctx.activeArtifactPreviewId === node[1].id}
          onOpenArtifactPreview={(mode) => ctx.onOpenArtifact(node[1].id, mode, node[1].sourceRef)}
        />
      );
    case "field":
      return (
        <PrimitiveField
          component={node[1]}
          stateValues={ctx.stateValues}
          validationError={ctx.fieldErrors[node[1].bind]}
          onSetState={ctx.onSetState}
        />
      );
    case "choice":
      return (
        <PrimitiveChoice
          component={node[1]}
          stateValues={ctx.stateValues}
          validationError={ctx.fieldErrors[node[1].bind]}
          onSetState={ctx.onSetState}
        />
      );
    case "button": {
      const btn = node[1];
      return (
        <PrimitiveButton
          component={btn}
          serverActionAvailable={ctx.serverActionAvailable}
          feedback={ctx.actionFeedbackByComponentId?.[btn.id]}
          onTrigger={async (buttonProps) => {
            const action = buttonProps.action;
            switch (action[0]) {
              case "@Set":
                ctx.onSetState(action[1], action[2]);
                return;
              case "@Toggle":
                ctx.onToggleState(action[1], action[2]);
                return;
              case "@Reset":
                ctx.onResetState(action[1]);
                return;
              case "@OpenArtifact": {
                const target = resolveButtonTargetArtifact(ctx.view.nodes, buttonProps);
                if (target) {
                  ctx.onOpenArtifact(
                    target.id,
                    action[1]?.previewMode ?? target.previewMode ?? "file",
                    target.sourceRef,
                  );
                }
                return;
              }
              case "@JumpSource": {
                const target = resolveButtonTargetExcerpt(ctx.view.nodes, buttonProps);
                if (target && ctx.onJumpToSource) {
                  ctx.onJumpToSource({
                    viewId: ctx.view.viewId,
                    componentId: target.id,
                    sourceRef: target.sourceRef,
                    range: "range" in target ? target.range : undefined,
                  });
                }
                return;
              }
              case "@Submit":
                await ctx.onSubmitAction(buttonProps);
            }
          }}
        />
      );
    }
  }
}

function renderNodeList(
  rawNodes: ReadonlyArray<unknown>,
  depth: number,
  seenIds: Set<string>,
  countRef: { count: number },
  ctx: PrimitiveTreeContext,
): ReadonlyArray<ReactNode> {
  const slots = partitionSiblingNodes(rawNodes, seenIds, depth, countRef, ctx.registry);
  return slots.map((slot) => {
    if (slot.kind === "citations_group") {
      return (
        <RichCitationsGroup
          key={slot.key}
          items={slot.items}
          viewId={ctx.view.viewId}
          onJumpToSource={ctx.onJumpToSource}
        />
      );
    }
    const rawTag = readRawTag(slot.rawNode);
    return (
      <RichComponentBoundary
        key={JSON.stringify([slot.key, ctx.view.sourceVersion])}
        componentId={slot.fallbackId}
        kind={rawTag}
        resetKeys={[ctx.view.viewId, slot.fallbackId, ctx.view.sourceVersion, slot.rawNode]}
        onError={(error) =>
          ctx.onComponentError?.({ componentId: slot.fallbackId, kind: rawTag, error })
        }
      >
        <div data-slot="rich-content-item" data-component-id={slot.fallbackId}>
          <PrimitiveNodeContent
            rawNode={slot.rawNode}
            fallbackId={slot.fallbackId}
            isDuplicate={slot.isDuplicate}
            depth={depth}
            seenIds={seenIds}
            countRef={countRef}
            ctx={ctx}
          />
        </div>
      </RichComponentBoundary>
    );
  });
}

export function PrimitiveTreeRenderer({
  nodes,
  ctx,
}: {
  readonly nodes: ReadonlyArray<unknown>;
  readonly ctx: PrimitiveTreeContext;
}) {
  const seenIds = new Set<string>();
  const countRef = { count: 0 };
  return <>{renderNodeList(nodes, 1, seenIds, countRef, ctx)}</>;
}
