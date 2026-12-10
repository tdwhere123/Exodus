import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  routeRichViewAction,
  selectActiveArtifactPreview,
  selectComponentLocalState,
  selectVisibleRichComponents,
  type RichAnyView,
  type RichArtifactPreviewSelection,
  type RichContentLocalUiState,
} from "@exodus/client-runtime/content";
import {
  RichUiComponent as RichUiComponentSchema,
  RICH_UI_COMPONENT_SPECS,
  RICH_UI_VIEW_LIMITS,
  exceedsRichUiComponentLimit,
  isRichUiComponentKind,
  isSafeRichUiText,
  type RichComponentDegradeReason,
  type RichExcerptComponent,
  type RichUiComponentKind,
  type RichViewActionEnvelope,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useGT } from "gt-react";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { GenericResourceCard } from "~/space/GenericResourceCard";

import {
  RichCitationsGroup,
  type RichCitationsGroupItem,
  type RichExcerptJumpTarget,
} from "../display/RichExcerptCard";
import type { RichHtmlRenderCardProps, RichHtmlRenderView } from "../../html-frame/HtmlRenderFrame";
import {
  InvalidatedComponentCard,
  InvalidatedViewBanner,
  RichComponentBoundary,
  RichComponentFallbackCard,
} from "./RichComponentBoundary";
import {
  defaultRichContentRegistry,
  type RichComponentActionFeedback,
  type RichContentRegistry,
  type RichL1CardContext,
  type RichL2RendererContext,
  type RichResolutionOutcome,
  type RichUiComponentOf,
} from "./richContentRegistry";
import "../rich-content.css";

const decodeRichUiComponentResult = Schema.decodeUnknownResult(RichUiComponentSchema, {
  onExcessProperty: "error",
});

export interface RichL1CardBlock {
  readonly layer: "system";
  readonly blockId?: string | undefined;
  readonly card: { readonly kind: string } & Readonly<Record<string, unknown>>;
  readonly fallbackResource?: ResourceRef | undefined;
}

export type RichContentBlock = RichAnyView | RichHtmlRenderView | RichL1CardBlock;

export interface RichContentHostProps {
  readonly view?: RichAnyView | null | undefined;
  readonly views?: ReadonlyArray<RichAnyView> | undefined;
  readonly blocks?: ReadonlyArray<RichContentBlock> | undefined;
  readonly l1EnvironmentId?: RichL1CardContext["environmentId"];
  readonly registry?: RichContentRegistry | undefined;
  readonly localState?: RichContentLocalUiState | undefined;
  readonly initialLocalState?: RichContentLocalUiState | undefined;
  readonly onLocalStateChange?: ((nextState: RichContentLocalUiState) => void) | undefined;
  readonly onOpenArtifactPreview?: ((selection: RichArtifactPreviewSelection) => void) | undefined;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
  readonly onServerAction?:
    | ((envelope: RichViewServerActionEnvelope) => void | Promise<unknown>)
    | undefined;
  readonly onL1Action?: ((action: unknown) => void) | undefined;
  readonly actionFeedbackByComponentId?:
    | Readonly<Record<string, RichComponentActionFeedback>>
    | undefined;
  readonly htmlFrameOptions?:
    | Omit<RichHtmlRenderCardProps, "view" | "manifest" | "onEnableResource">
    | undefined;
  readonly onComponentError?:
    | ((details: {
        readonly componentId: string;
        readonly kind: string | null;
        readonly error: unknown;
      }) => void)
    | undefined;
  readonly className?: string | undefined;
}

interface SingleViewComponentSlot {
  readonly slotKind: "single";
  readonly key: string;
  readonly rawComponent: unknown;
  readonly index: number;
  readonly rawId: string;
  readonly isDuplicateId: boolean;
}

interface CitationsGroupViewSlot {
  readonly slotKind: "citations_group";
  readonly key: string;
  readonly items: ReadonlyArray<RichCitationsGroupItem>;
}

type ViewComponentSlot = SingleViewComponentSlot | CitationsGroupViewSlot;

interface PendingExcerptCandidate {
  readonly single: SingleViewComponentSlot;
  readonly groupItem: RichCitationsGroupItem;
}

function readRawComponentId(raw: unknown, index: number): string {
  if (typeof raw === "object" && raw !== null && "componentId" in raw) {
    const id = (raw as { readonly componentId?: unknown }).componentId;
    if (typeof id === "string" && id.trim().length > 0) return id.trim();
  }
  return `component-${index}`;
}

function readRawKind(raw: unknown): string | null {
  if (typeof raw === "object" && raw !== null && "kind" in raw) {
    const kind = (raw as { readonly kind?: unknown }).kind;
    if (typeof kind === "string" && kind.trim().length > 0) return kind.trim();
  }
  return null;
}

function isHtmlRenderBlock(block: RichContentBlock): block is RichHtmlRenderView {
  return "kind" in block && block.kind === "html_render";
}

function isL1CardBlock(block: RichContentBlock): block is RichL1CardBlock {
  return "layer" in block && block.layer === "system";
}

function normalizeBlocks(props: RichContentHostProps): ReadonlyArray<RichContentBlock> {
  const result: Array<RichContentBlock> = [];
  if (props.view) result.push(props.view);
  if (props.views) result.push(...props.views);
  if (props.blocks) result.push(...props.blocks);
  return result;
}

function resolveGroupableExcerpt(
  rawComponent: unknown,
  isDuplicateId: boolean,
  registry: RichContentRegistry,
): RichExcerptComponent | null {
  if (isDuplicateId || readRawKind(rawComponent) !== "excerpt") return null;
  const decoded = decodeRichUiComponentResult(rawComponent);
  if (Result.isFailure(decoded) || decoded.success.kind !== "excerpt") return null;
  if (registry.resolveL2Component(decoded.success).status !== "ready") return null;
  return decoded.success;
}

function partitionViewComponentSlots(
  components: ReadonlyArray<unknown>,
  registry: RichContentRegistry,
): ReadonlyArray<ViewComponentSlot> {
  const seenIds = new Set<string>();
  const slots: Array<ViewComponentSlot> = [];
  let pendingExcerpts: Array<PendingExcerptCandidate> = [];

  const flushExcerpts = () => {
    if (pendingExcerpts.length === 0) return;
    if (pendingExcerpts.length >= 2) {
      slots.push({
        slotKind: "citations_group",
        key: `citations-${pendingExcerpts[0]!.groupItem.boundaryId}`,
        items: pendingExcerpts.map((entry) => entry.groupItem),
      });
    } else {
      slots.push(pendingExcerpts[0]!.single);
    }
    pendingExcerpts = [];
  };

  for (let index = 0; index < components.length; index += 1) {
    const rawComponent = components[index];
    const rawId = readRawComponentId(rawComponent, index);
    const isDuplicateId = seenIds.has(rawId);
    if (!isDuplicateId) seenIds.add(rawId);
    const key = isDuplicateId ? `${rawId}#dup-${index}` : rawId;
    const single: SingleViewComponentSlot = {
      slotKind: "single",
      key,
      rawComponent,
      index,
      rawId,
      isDuplicateId,
    };

    const groupableExcerpt = resolveGroupableExcerpt(rawComponent, isDuplicateId, registry);
    if (groupableExcerpt !== null) {
      pendingExcerpts.push({
        single,
        groupItem: {
          boundaryId: key,
          rawComponentId: rawId,
          component: groupableExcerpt,
        },
      });
    } else {
      flushExcerpts();
      slots.push(single);
    }
  }
  flushExcerpts();
  return slots;
}

const DISALLOWED_SAFETY_KEYS: ReadonlySet<string> = new Set([
  "style",
  "styles",
  "css",
  "cssText",
  "class",
  "className",
  "html",
  "jsx",
  "script",
  "dangerouslySetInnerHTML",
  "expression",
  "eval",
]);

function inspectUnsafePayload(value: unknown, depth = 0): boolean {
  if (depth > RICH_UI_VIEW_LIMITS.maxInspectionDepth) return false;
  if (typeof value === "string") return !isSafeRichUiText(value);
  if (Array.isArray(value)) return value.some((item) => inspectUnsafePayload(item, depth + 1));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).some(
      ([key, entry]) =>
        DISALLOWED_SAFETY_KEYS.has(key) ||
        /^on[A-Z]/.test(key) ||
        inspectUnsafePayload(entry, depth + 1),
    );
  }
  return false;
}

function classifyInvalidRawComponent(rawComponent: unknown): RichComponentDegradeReason {
  if (
    typeof rawComponent !== "object" ||
    rawComponent === null ||
    Array.isArray(rawComponent) ||
    !isRichUiComponentKind((rawComponent as { readonly kind?: unknown }).kind)
  ) {
    return "unsupported_kind";
  }
  if (inspectUnsafePayload(rawComponent)) return "unsafe_content";
  if (exceedsRichUiComponentLimit(rawComponent)) return "size_limit_exceeded";
  return "invalid_schema";
}

function renderResolutionFallback(
  componentId: string,
  resolution: Exclude<RichResolutionOutcome<never>, { readonly status: "ready" }>,
): ReactNode {
  if (resolution.status === "resource_fallback") {
    return (
      <GenericResourceCard
        resource={resolution.resource}
        manifest={resolution.manifest}
        reason={resolution.reason}
        onEnable={resolution.onEnable}
      />
    );
  }
  return (
    <RichComponentFallbackCard
      componentId={componentId}
      originalKind={resolution.originalKind}
      reason={resolution.reason}
    />
  );
}

function L2ComponentContent({
  rawComponent,
  index,
  isDuplicateId,
  view,
  registry,
  localState,
  serverActionAvailable,
  dispatchAction,
  actionFeedback,
  onJumpToSource,
}: {
  readonly rawComponent: unknown;
  readonly index: number;
  readonly isDuplicateId: boolean;
  readonly view: RichAnyView;
  readonly registry: RichContentRegistry;
  readonly localState: RichContentLocalUiState;
  readonly serverActionAvailable: boolean;
  readonly dispatchAction: (envelope: RichViewActionEnvelope) => void;
  readonly actionFeedback: RichComponentActionFeedback | undefined;
  readonly onJumpToSource: RichContentHostProps["onJumpToSource"];
}) {
  const gt = useGT();
  const rawComponentId = readRawComponentId(rawComponent, index);
  const rawKind = readRawKind(rawComponent);
  if (isDuplicateId) {
    return (
      <RichComponentFallbackCard
        componentId={rawComponentId}
        originalKind={rawKind}
        reason="duplicate_component_id"
      />
    );
  }

  const decoded = decodeRichUiComponentResult(rawComponent);
  if (Result.isFailure(decoded)) {
    return (
      <RichComponentFallbackCard
        componentId={rawComponentId}
        originalKind={rawKind}
        reason={classifyInvalidRawComponent(rawComponent)}
      />
    );
  }

  const component = decoded.success;
  if (component.kind === "degraded") {
    return (
      <RichComponentFallbackCard
        componentId={component.componentId}
        originalKind={component.originalKind}
        reason={component.reason}
      />
    );
  }
  if (component.kind === "invalidated") return <InvalidatedComponentCard component={component} />;

  const resolution = registry.resolveL2Component(component);
  if (resolution.status !== "ready") {
    return renderResolutionFallback(component.componentId, resolution);
  }

  const context: RichL2RendererContext = {
    view,
    localState: selectComponentLocalState(localState, view.viewId, component.componentId),
    activeArtifactPreview: selectActiveArtifactPreview(localState),
    serverActionAvailable,
    dispatchAction,
    actionFeedback,
    onJumpToSource,
  };
  const RenderComponent = resolution.render as (props: {
    readonly component: RichUiComponentOf<RichUiComponentKind>;
    readonly context: RichL2RendererContext;
  }) => ReactNode;

  return (
    <>
      <RenderComponent component={component} context={context} />
      {!serverActionAvailable &&
        RICH_UI_COMPONENT_SPECS[component.kind].interactionChannel === "server" &&
        actionFeedback?.status !== "committed" && (
          <p role="status" data-slot="rich-action-unavailable">
            {gt("Connect to submit this card.")}
          </p>
        )}
    </>
  );
}

function IsolatedL2Component({
  rawComponent,
  index,
  isDuplicateId,
  view,
  registry,
  localState,
  serverActionAvailable,
  dispatchAction,
  actionFeedback,
  onJumpToSource,
  onComponentError,
}: {
  readonly rawComponent: unknown;
  readonly index: number;
  readonly isDuplicateId: boolean;
  readonly view: RichAnyView;
  readonly registry: RichContentRegistry;
  readonly localState: RichContentLocalUiState;
  readonly serverActionAvailable: boolean;
  readonly dispatchAction: (envelope: RichViewActionEnvelope) => void;
  readonly actionFeedback: RichComponentActionFeedback | undefined;
  readonly onJumpToSource: RichContentHostProps["onJumpToSource"];
  readonly onComponentError: RichContentHostProps["onComponentError"];
}) {
  const rawComponentId = readRawComponentId(rawComponent, index);
  const rawKind = readRawKind(rawComponent);
  const boundaryId = isDuplicateId ? `${rawComponentId}#dup-${index}` : rawComponentId;

  return (
    <RichComponentBoundary
      componentId={boundaryId}
      kind={rawKind}
      resetKeys={[view.viewId, boundaryId, view.sourceVersion, rawComponent]}
      onError={(error) => onComponentError?.({ componentId: rawComponentId, kind: rawKind, error })}
    >
      <div data-slot="rich-content-item" data-component-id={boundaryId}>
        <L2ComponentContent
          rawComponent={rawComponent}
          index={index}
          isDuplicateId={isDuplicateId}
          view={view}
          registry={registry}
          localState={localState}
          serverActionAvailable={serverActionAvailable}
          dispatchAction={dispatchAction}
          actionFeedback={actionFeedback}
          onJumpToSource={onJumpToSource}
        />
      </div>
    </RichComponentBoundary>
  );
}

function L1CardContent({
  blockId,
  block,
  registry,
  l1Context,
}: {
  readonly blockId: string;
  readonly block: RichL1CardBlock;
  readonly registry: RichContentRegistry;
  readonly l1Context: RichL1CardContext;
}) {
  const resolution = registry.resolveL1Card(block.card, block.fallbackResource);
  if (resolution.status !== "ready") return renderResolutionFallback(blockId, resolution);
  const RenderL1 = resolution.render;
  return <RenderL1 card={block.card} context={l1Context} />;
}

function IsolatedL1Card({
  block,
  index,
  registry,
  l1Context,
  onComponentError,
}: {
  readonly block: RichL1CardBlock;
  readonly index: number;
  readonly registry: RichContentRegistry;
  readonly l1Context: RichL1CardContext;
  readonly onComponentError: RichContentHostProps["onComponentError"];
}) {
  const cardKind = readRawKind(block.card);
  const blockId = block.blockId ?? `l1-${cardKind ?? "unknown"}-${index}`;

  return (
    <RichComponentBoundary
      componentId={blockId}
      kind={cardKind}
      resetKeys={[blockId, block.card]}
      onError={(error) => onComponentError?.({ componentId: blockId, kind: cardKind, error })}
    >
      <div data-slot="rich-content-item" data-layer="system" data-card-kind={cardKind ?? undefined}>
        <L1CardContent blockId={blockId} block={block} registry={registry} l1Context={l1Context} />
      </div>
    </RichComponentBoundary>
  );
}

function L3HtmlRenderContent({
  viewId,
  block,
  registry,
  htmlFrameOptions,
}: {
  readonly viewId: string;
  readonly block: RichHtmlRenderView;
  readonly registry: RichContentRegistry;
  readonly htmlFrameOptions: RichContentHostProps["htmlFrameOptions"];
}) {
  const resolution = registry.resolveL3HtmlRender(block.fallbackResource);
  if (resolution.status !== "ready") return renderResolutionFallback(viewId, resolution);
  const RenderL3 = resolution.render;
  return <RenderL3 {...htmlFrameOptions} view={block} />;
}

function IsolatedL3HtmlRender({
  block,
  index,
  registry,
  htmlFrameOptions,
  onComponentError,
}: {
  readonly block: RichHtmlRenderView;
  readonly index: number;
  readonly registry: RichContentRegistry;
  readonly htmlFrameOptions: RichContentHostProps["htmlFrameOptions"];
  readonly onComponentError: RichContentHostProps["onComponentError"];
}) {
  const viewId =
    typeof block.viewId === "string" && block.viewId.trim() ? block.viewId : `html-${index}`;

  return (
    <RichComponentBoundary
      componentId={viewId}
      kind="html_render"
      resetKeys={[viewId, block.replayKey, block.src, block.status]}
      onError={(error) => onComponentError?.({ componentId: viewId, kind: "html_render", error })}
    >
      <div data-slot="rich-content-item" data-layer="html_render" data-view-id={viewId}>
        <L3HtmlRenderContent
          viewId={viewId}
          block={block}
          registry={registry}
          htmlFrameOptions={htmlFrameOptions}
        />
      </div>
    </RichComponentBoundary>
  );
}

interface KeyedHostBlockEntry {
  readonly block: RichContentBlock;
  readonly blockIndex: number;
  readonly blockKey: string;
}

function buildKeyedHostBlocks(
  blocks: ReadonlyArray<RichContentBlock>,
): ReadonlyArray<KeyedHostBlockEntry> {
  const counts = new Map<string, number>();
  return blocks.map((block, blockIndex) => {
    const base = isL1CardBlock(block)
      ? (block.blockId ?? `l1-${readRawKind(block.card) ?? "unknown"}`)
      : isHtmlRenderBlock(block)
        ? `html-${block.viewId.trim() || "view"}`
        : block.viewId;
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return {
      block,
      blockIndex,
      blockKey: seen === 1 ? base : `${base}#${seen}`,
    };
  });
}

export function RichContentHost(props: RichContentHostProps) {
  const registry = props.registry ?? defaultRichContentRegistry;
  useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);

  const [internalLocalState, setInternalLocalState] = useState<RichContentLocalUiState>(
    () => props.initialLocalState ?? INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  );
  const localState = props.localState ?? internalLocalState;

  const dispatchAction = (envelope: RichViewActionEnvelope) => {
    const route = routeRichViewAction(localState, envelope);
    if (route.channel === "local") {
      if (props.localState === undefined) setInternalLocalState(route.nextState);
      props.onLocalStateChange?.(route.nextState);
      if (
        envelope.actionKind === "open_artifact_preview" &&
        route.nextState.activeArtifactPreview
      ) {
        props.onOpenArtifactPreview?.(route.nextState.activeArtifactPreview);
      }
      return;
    }
    return props.onServerAction?.(route.rpcEnvelope);
  };

  const blocks = normalizeBlocks(props);
  if (blocks.length === 0) return null;

  const keyedBlocks = buildKeyedHostBlocks(blocks);
  const l1Context: RichL1CardContext = {
    environmentId: props.l1EnvironmentId,
    onAction: props.onL1Action,
  };

  return (
    <div data-slot="rich-content-host" className={props.className}>
      {keyedBlocks.map(({ block, blockIndex, blockKey }) => {
        if (isL1CardBlock(block)) {
          return (
            <IsolatedL1Card
              key={blockKey}
              block={block}
              index={blockIndex}
              registry={registry}
              l1Context={l1Context}
              onComponentError={props.onComponentError}
            />
          );
        }

        if (isHtmlRenderBlock(block)) {
          return (
            <IsolatedL3HtmlRender
              key={blockKey}
              block={block}
              index={blockIndex}
              registry={registry}
              htmlFrameOptions={props.htmlFrameOptions}
              onComponentError={props.onComponentError}
            />
          );
        }

        if (block.status === "deleted") return null;
        if (block.status === "invalidated") {
          return <InvalidatedViewBanner key={blockKey} view={block} />;
        }

        const visibleComponents = selectVisibleRichComponents(block);
        const components: ReadonlyArray<unknown> = Array.isArray(visibleComponents)
          ? visibleComponents
          : [];
        const slots = partitionViewComponentSlots(components, registry);

        return (
          <section
            key={blockKey}
            data-slot="rich-content-view"
            data-view-id={block.viewId}
            aria-label={block.title ?? undefined}
          >
            {block.title ? <h3 data-slot="rich-content-view-title">{block.title}</h3> : null}
            <div data-slot="rich-content-view-components">
              {slots.map((slot) => {
                if (slot.slotKind === "citations_group") {
                  return (
                    <RichCitationsGroup
                      key={slot.key}
                      items={slot.items}
                      onComponentError={props.onComponentError}
                      onJumpToSource={props.onJumpToSource}
                      sourceVersion={Number(block.sourceVersion)}
                      viewId={block.viewId}
                    />
                  );
                }

                return (
                  <IsolatedL2Component
                    key={JSON.stringify([slot.key, block.sourceVersion])}
                    rawComponent={slot.rawComponent}
                    index={slot.index}
                    isDuplicateId={slot.isDuplicateId}
                    view={block}
                    registry={registry}
                    localState={localState}
                    serverActionAvailable={props.onServerAction !== undefined}
                    dispatchAction={dispatchAction}
                    actionFeedback={props.actionFeedbackByComponentId?.[slot.rawId]}
                    onJumpToSource={props.onJumpToSource}
                    onComponentError={props.onComponentError}
                  />
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
