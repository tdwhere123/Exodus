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
  parseRichViewComponents,
  type RichComponentDegradeReason,
  type RichUiComponentKind,
  type RichViewActionEnvelope,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { GenericResourceCard } from "~/space/GenericResourceCard";

import type { RichHtmlRenderCardProps, RichHtmlRenderView } from "../html/RichHtmlRenderCard";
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
import "./rich-content.css";

export { RichComponentBoundary };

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
  readonly registry?: RichContentRegistry | undefined;
  readonly localState?: RichContentLocalUiState | undefined;
  readonly initialLocalState?: RichContentLocalUiState | undefined;
  readonly onLocalStateChange?: ((nextState: RichContentLocalUiState) => void) | undefined;
  readonly onOpenArtifactPreview?: ((selection: RichArtifactPreviewSelection) => void) | undefined;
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

function readRawComponentId(raw: unknown, index: number): string {
  if (typeof raw === "object" && raw !== null && "componentId" in raw) {
    const id = (raw as { readonly componentId?: unknown }).componentId;
    if (typeof id === "string" && id.trim().length > 0) {
      return id.trim();
    }
  }
  return `component-${index}`;
}

function readRawKind(raw: unknown): string | null {
  if (typeof raw === "object" && raw !== null && "kind" in raw) {
    const kind = (raw as { readonly kind?: unknown }).kind;
    if (typeof kind === "string" && kind.trim().length > 0) {
      return kind.trim();
    }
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

function classifyInvalidRawComponent(rawComponent: unknown): RichComponentDegradeReason {
  const parsed = parseRichViewComponents([rawComponent]);
  if (parsed.ok) {
    const first = parsed.components[0];
    if (first?.kind === "degraded") return first.reason;
  }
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
  dispatchAction,
  actionFeedback,
}: {
  readonly rawComponent: unknown;
  readonly index: number;
  readonly isDuplicateId: boolean;
  readonly view: RichAnyView;
  readonly registry: RichContentRegistry;
  readonly localState: RichContentLocalUiState;
  readonly dispatchAction: (envelope: RichViewActionEnvelope) => void;
  readonly actionFeedback: RichComponentActionFeedback | undefined;
}) {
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
  if (component.kind === "invalidated") {
    return <InvalidatedComponentCard component={component} />;
  }

  const resolution = registry.resolveL2Component(component);
  if (resolution.status !== "ready") {
    return renderResolutionFallback(component.componentId, resolution);
  }

  const componentLocalState = selectComponentLocalState(
    localState,
    view.viewId,
    component.componentId,
  );
  const context: RichL2RendererContext = {
    view,
    localState: componentLocalState,
    activeArtifactPreview: selectActiveArtifactPreview(localState),
    dispatchAction,
    actionFeedback,
  };
  const RenderComponent = resolution.render as (props: {
    readonly component: RichUiComponentOf<RichUiComponentKind>;
    readonly context: RichL2RendererContext;
  }) => ReactNode;

  return <RenderComponent component={component} context={context} />;
}

function IsolatedL2Component({
  rawComponent,
  index,
  isDuplicateId,
  view,
  registry,
  localState,
  dispatchAction,
  actionFeedback,
  onComponentError,
}: {
  readonly rawComponent: unknown;
  readonly index: number;
  readonly isDuplicateId: boolean;
  readonly view: RichAnyView;
  readonly registry: RichContentRegistry;
  readonly localState: RichContentLocalUiState;
  readonly dispatchAction: (envelope: RichViewActionEnvelope) => void;
  readonly actionFeedback: RichComponentActionFeedback | undefined;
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
          dispatchAction={dispatchAction}
          actionFeedback={actionFeedback}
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
  if (resolution.status !== "ready") {
    return renderResolutionFallback(blockId, resolution);
  }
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
  if (resolution.status !== "ready") {
    return renderResolutionFallback(viewId, resolution);
  }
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
      if (props.localState === undefined) {
        setInternalLocalState(route.nextState);
      }
      props.onLocalStateChange?.(route.nextState);
      if (
        envelope.actionKind === "open_artifact_preview" &&
        route.nextState.activeArtifactPreview
      ) {
        props.onOpenArtifactPreview?.(route.nextState.activeArtifactPreview);
      }
      return;
    }
    void props.onServerAction?.(route.rpcEnvelope);
  };

  const blocks = normalizeBlocks(props);
  if (blocks.length === 0) return null;

  const l1Context: RichL1CardContext = {
    onAction: props.onL1Action,
  };

  return (
    <div data-slot="rich-content-host" className={props.className}>
      {blocks.map((block, blockIndex) => {
        if (isL1CardBlock(block)) {
          const l1Key = block.blockId ?? `l1-${readRawKind(block.card) ?? "unknown"}-${blockIndex}`;
          return (
            <IsolatedL1Card
              key={l1Key}
              block={block}
              index={blockIndex}
              registry={registry}
              l1Context={l1Context}
              onComponentError={props.onComponentError}
            />
          );
        }

        if (isHtmlRenderBlock(block)) {
          const htmlKey =
            typeof block.viewId === "string" && block.viewId.trim()
              ? `html-${block.viewId}`
              : `html-${blockIndex}`;
          return (
            <IsolatedL3HtmlRender
              key={htmlKey}
              block={block}
              index={blockIndex}
              registry={registry}
              htmlFrameOptions={props.htmlFrameOptions}
              onComponentError={props.onComponentError}
            />
          );
        }

        if (block.status === "deleted") {
          return null;
        }
        if (block.status === "invalidated") {
          return <InvalidatedViewBanner key={block.viewId} view={block} />;
        }

        const components: ReadonlyArray<unknown> = Array.isArray(selectVisibleRichComponents(block))
          ? selectVisibleRichComponents(block)
          : [];
        const seenIds = new Set<string>();

        return (
          <section
            key={block.viewId}
            data-slot="rich-content-view"
            data-view-id={block.viewId}
            aria-label={block.title ?? undefined}
          >
            {block.title ? <h3 data-slot="rich-content-view-title">{block.title}</h3> : null}
            <div data-slot="rich-content-view-components">
              {components.map((rawComponent, componentIndex) => {
                const rawId = readRawComponentId(rawComponent, componentIndex);
                const isDuplicateId = seenIds.has(rawId);
                if (!isDuplicateId) seenIds.add(rawId);
                const key = isDuplicateId ? `${rawId}#dup-${componentIndex}` : rawId;

                return (
                  <IsolatedL2Component
                    key={key}
                    rawComponent={rawComponent}
                    index={componentIndex}
                    isDuplicateId={isDuplicateId}
                    view={block}
                    registry={registry}
                    localState={localState}
                    dispatchAction={dispatchAction}
                    actionFeedback={props.actionFeedbackByComponentId?.[rawId]}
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
