import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  makeOpenArtifactEnvelope,
  makeResetStateEnvelope,
  makeSetStateEnvelope,
  makeToggleStateEnvelope,
  routeRichViewAction,
  selectActiveArtifactPreview,
  selectRichViewStateValues,
  selectVisibleRichNodes,
  upsertRichViewInLocalState,
  type RichAnyView,
  type RichArtifactPreviewSelection,
  type RichContentLocalUiState,
} from "@exodus/client-runtime/content";
import type {
  RichButtonProps,
  RichViewActionEnvelope,
  RichViewId,
  RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { GenericResourceCard } from "~/space/GenericResourceCard";
import { cancelRetainedScrollForTarget } from "~/ui/dom/retainedScrollViewport";

import type { RichHtmlRenderCardProps, RichHtmlRenderView } from "../../html-frame/HtmlRenderFrame";
import {
  buildPrimitiveSubmitSubmission,
  defaultCreateActionIds,
  executeRichServerAction,
  type RichServerActionHandler,
  type RichServerActionOutcome,
} from "../actions/richActionState";
import { PrimitiveTreeRenderer } from "../primitives/PrimitiveTreeRenderer";
import { SavePinViewBar, type SaveRichView } from "../primitives/SavePinViewBar";
import type { RichExcerptJumpTarget } from "../primitives/SourcePrimitives";
import {
  InvalidatedViewBanner,
  RichComponentBoundary,
  RichComponentFallbackCard,
} from "./RichComponentBoundary";
import {
  defaultRichContentRegistry,
  type RichComponentActionFeedback,
  type RichContentRegistry,
  type RichL1CardContext,
  type RichResolutionOutcome,
} from "./richContentRegistry";
import "../rich-content.css";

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
  readonly conversationId?: ConversationId | undefined;
  readonly l1EnvironmentId?: RichL1CardContext["environmentId"];
  readonly registry?: RichContentRegistry | undefined;
  readonly localState?: RichContentLocalUiState | undefined;
  readonly initialLocalState?: RichContentLocalUiState | undefined;
  readonly onLocalStateChange?: ((nextState: RichContentLocalUiState) => void) | undefined;
  readonly onOpenArtifactPreview?: ((selection: RichArtifactPreviewSelection) => void) | undefined;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
  readonly onServerAction?:
    | ((
        envelope: RichViewServerActionEnvelope,
      ) => RichServerActionOutcome | Promise<RichServerActionOutcome>)
    | undefined;
  readonly onSaveView?: SaveRichView | undefined;
  readonly onReuseView?: ((viewId: RichViewId) => void | Promise<unknown>) | undefined;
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

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function isL1CardBlock(block: RichContentBlock): block is RichL1CardBlock {
  return "layer" in block && block.layer === "system";
}

function isHtmlRenderBlock(block: RichContentBlock): block is RichHtmlRenderView {
  return "kind" in block && block.kind === "html_render";
}

function normalizeBlocks(props: RichContentHostProps): ReadonlyArray<RichContentBlock> {
  if (props.blocks && props.blocks.length > 0) return props.blocks;
  if (props.views && props.views.length > 0) return props.views;
  return props.view ? [props.view] : [];
}

function blockBaseKey(block: RichContentBlock, index: number): string {
  if (isL1CardBlock(block)) {
    const rawKind = asRecord(block.card)?.kind;
    return `l1:${block.blockId ?? (typeof rawKind === "string" ? rawKind : index)}`;
  }
  if (isHtmlRenderBlock(block)) return `l3:${block.viewId}`;
  return `l2:${block.viewId}`;
}

function hasLeadingMatchingTitle(
  nodes: ReadonlyArray<unknown>,
  viewTitle: string | null | undefined,
): boolean {
  const target = viewTitle?.trim();
  if (!target || nodes.length === 0) return false;
  let current: unknown = nodes[0];
  for (let depth = 0; depth < 4; depth += 1) {
    if (!Array.isArray(current)) return false;
    if (current[0] === "stack" && current.length > 2) {
      current = current[2];
      continue;
    }
    if (current[0] === "text") {
      const props = asRecord(current[1]);
      return (
        props?.variant === "title" && typeof props.text === "string" && props.text.trim() === target
      );
    }
    return false;
  }
  return false;
}

function buildKeyedHostBlocks(blocks: ReadonlyArray<RichContentBlock>) {
  const counts = new Map<string, number>();
  return blocks.map((block, blockIndex) => {
    const baseKey = blockBaseKey(block, blockIndex);
    const seen = counts.get(baseKey) ?? 0;
    counts.set(baseKey, seen + 1);
    return {
      block,
      blockIndex,
      blockKey: seen === 0 ? baseKey : `${baseKey}#${seen}`,
    };
  });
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
  if (resolution.status !== "ready" || !resolution.render) {
    return renderResolutionFallback(
      blockId,
      resolution as Exclude<RichResolutionOutcome<never>, { readonly status: "ready" }>,
    );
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
  const rawKind = asRecord(block.card)?.kind;
  const kind = typeof rawKind === "string" ? rawKind : null;
  const blockId = block.blockId ?? `l1-${index}`;

  return (
    <RichComponentBoundary
      componentId={blockId}
      kind={kind}
      resetKeys={[blockId, kind, block.card]}
      onError={(error) => onComponentError?.({ componentId: blockId, kind, error })}
    >
      <div
        data-slot="rich-content-item"
        data-component-id={blockId}
        data-card-kind={kind ?? undefined}
        data-rich-layer="system"
      >
        <L1CardContent blockId={blockId} block={block} registry={registry} l1Context={l1Context} />
      </div>
    </RichComponentBoundary>
  );
}

function L3HtmlRenderContent({
  block,
  registry,
  htmlFrameOptions,
}: {
  readonly block: RichHtmlRenderView;
  readonly registry: RichContentRegistry;
  readonly htmlFrameOptions: RichContentHostProps["htmlFrameOptions"];
}) {
  const resolution = registry.resolveL3HtmlRender(block.fallbackResource);
  if (resolution.status !== "ready" || !resolution.render) {
    return renderResolutionFallback(
      block.viewId,
      resolution as Exclude<RichResolutionOutcome<never>, { readonly status: "ready" }>,
    );
  }
  const RenderL3 = resolution.render;
  return <RenderL3 view={block} {...htmlFrameOptions} />;
}

function IsolatedL3HtmlRender({
  block,
  registry,
  htmlFrameOptions,
  onComponentError,
}: {
  readonly block: RichHtmlRenderView;
  readonly registry: RichContentRegistry;
  readonly htmlFrameOptions: RichContentHostProps["htmlFrameOptions"];
  readonly onComponentError: RichContentHostProps["onComponentError"];
}) {
  return (
    <RichComponentBoundary
      componentId={block.viewId}
      kind="html_render"
      resetKeys={[block.viewId, block.src, block.status]}
      onError={(error) =>
        onComponentError?.({ componentId: block.viewId, kind: "html_render", error })
      }
    >
      <div
        data-slot="rich-content-item"
        data-component-id={block.viewId}
        data-rich-layer="html_render"
      >
        <L3HtmlRenderContent
          block={block}
          registry={registry}
          htmlFrameOptions={htmlFrameOptions}
        />
      </div>
    </RichComponentBoundary>
  );
}

function RichContentHostView(props: RichContentHostProps) {
  const registry = props.registry ?? defaultRichContentRegistry;
  useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.getVersion(),
    () => registry.getVersion(),
  );

  const [uncontrolledLocalState, setUncontrolledLocalState] = useState<RichContentLocalUiState>(
    () => props.initialLocalState ?? INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  );
  const [fieldErrorsByView, setFieldErrorsByView] = useState<
    Readonly<Record<string, Readonly<Record<string, string>>>>
  >({});
  const [localFeedbackByView, setLocalFeedbackByView] = useState<
    Readonly<Record<string, Readonly<Record<string, RichComponentActionFeedback>>>>
  >({});
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const retryIdsRef = useRef<
    Map<
      string,
      {
        readonly signature: string;
        readonly actionId: ReturnType<typeof defaultCreateActionIds>["actionId"];
        readonly requestId: ReturnType<typeof defaultCreateActionIds>["requestId"];
      }
    >
  >(new Map());

  const blocks = normalizeBlocks(props);
  if (blocks.length === 0) return null;

  let localState = props.localState ?? uncontrolledLocalState;
  for (const block of blocks) {
    if (
      !isL1CardBlock(block) &&
      !isHtmlRenderBlock(block) &&
      !(block.viewId in localState.viewsById)
    ) {
      localState = upsertRichViewInLocalState(localState, block);
    }
  }

  const dispatchLocalEnvelopes = (
    view: RichAnyView,
    envelopes: ReadonlyArray<RichViewActionEnvelope>,
  ) => {
    let nextState =
      view.viewId in localState.viewsById
        ? localState
        : upsertRichViewInLocalState(localState, view);
    let openedArtifact = false;
    for (const envelope of envelopes) {
      const route = routeRichViewAction(nextState, envelope);
      if (route.channel === "local") {
        nextState = route.nextState;
        if (envelope.actionKind === "@OpenArtifact") openedArtifact = true;
      }
    }
    if (props.localState === undefined) {
      setUncontrolledLocalState((prev) => {
        let nextPrev =
          view.viewId in prev.viewsById ? prev : upsertRichViewInLocalState(prev, view);
        for (const envelope of envelopes) {
          const route = routeRichViewAction(nextPrev, envelope);
          if (route.channel === "local") {
            nextPrev = route.nextState;
          }
        }
        return nextPrev;
      });
    }
    props.onLocalStateChange?.(nextState);
    if (openedArtifact) {
      const preview = selectActiveArtifactPreview(nextState);
      if (preview) props.onOpenArtifactPreview?.(preview);
    }
  };

  const dispatchLocalEnvelope = (view: RichAnyView, envelope: RichViewActionEnvelope) => {
    const seeded =
      view.viewId in localState.viewsById
        ? localState
        : upsertRichViewInLocalState(localState, view);
    const route = routeRichViewAction(seeded, envelope);
    if (route.channel === "local") {
      dispatchLocalEnvelopes(view, [envelope]);
      return;
    }
    return props.onServerAction?.(route.rpcEnvelope);
  };

  const handleSubmitButton = async (view: RichAnyView, button: RichButtonProps) => {
    const currentValues = selectRichViewStateValues(localState, view.viewId);
    const retryKey = `${view.viewId}:${button.id}:${view.sourceVersion}`;
    const signature = JSON.stringify(currentValues);
    const existingIds = retryIdsRef.current.get(retryKey);
    const ids =
      existingIds !== undefined && existingIds.signature === signature
        ? { actionId: existingIds.actionId, requestId: existingIds.requestId }
        : defaultCreateActionIds();

    const built = buildPrimitiveSubmitSubmission({
      actionId: ids.actionId,
      requestId: ids.requestId,
      view,
      button,
      stateValues: currentValues,
      ...(props.conversationId !== undefined ? { conversationId: props.conversationId } : {}),
    });
    if (!built.ok) {
      setFieldErrorsByView((prev) => ({ ...prev, [view.viewId]: built.fieldErrors }));
      if (typeof document !== "undefined" && typeof queueMicrotask === "function") {
        queueMicrotask(() => {
          const section = document.querySelector(
            `[data-slot="rich-content-view"][data-view-id="${CSS.escape(view.viewId)}"]`,
          );
          const invalidEl = section?.querySelector<HTMLElement>(
            '[aria-invalid="true"], [data-invalid="true"] button, [data-invalid="true"] input, [data-invalid="true"] textarea, [data-invalid="true"] select',
          );
          if (invalidEl) {
            cancelRetainedScrollForTarget(invalidEl);
            invalidEl.scrollIntoView({ block: "nearest" });
            invalidEl.focus();
          }
        });
      }
      return;
    }
    setFieldErrorsByView((prev) => {
      if (!(view.viewId in prev)) return prev;
      const next = { ...prev };
      delete next[view.viewId];
      return next;
    });

    if (inFlightKeysRef.current.has(retryKey) || props.onServerAction === undefined) return;
    inFlightKeysRef.current.add(retryKey);
    retryIdsRef.current.set(retryKey, { signature, ...ids });

    setLocalFeedbackByView((prev) => ({
      ...prev,
      [view.viewId]: {
        ...prev[view.viewId],
        [button.id]: { status: "submitting", actionId: ids.actionId },
      },
    }));

    const handler: RichServerActionHandler = async (submission) =>
      props.onServerAction!(submission.envelope);

    const outcome = await executeRichServerAction({
      submission: built.submission,
      isInFlight: false,
      submitAction: handler,
    }).finally(() => {
      inFlightKeysRef.current.delete(retryKey);
    });
    if (outcome.status === "committed") {
      retryIdsRef.current.delete(retryKey);
      setLocalFeedbackByView((prev) => ({
        ...prev,
        [view.viewId]: {
          ...prev[view.viewId],
          [button.id]: { status: "committed", receipt: outcome.receipt },
        },
      }));
    } else if (outcome.status === "error") {
      setLocalFeedbackByView((prev) => ({
        ...prev,
        [view.viewId]: {
          ...prev[view.viewId],
          [button.id]: {
            status: "error",
            actionId: ids.actionId,
            error: outcome.rawError,
          },
        },
      }));
    }
  };

  const keyedBlocks = buildKeyedHostBlocks(blocks);
  const l1Context: RichL1CardContext = {
    environmentId: props.l1EnvironmentId,
    onAction: props.onL1Action,
  };
  const activeArtifact = selectActiveArtifactPreview(localState);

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

        const visibleNodes = selectVisibleRichNodes(block);
        const nodesList: ReadonlyArray<unknown> = Array.isArray(visibleNodes) ? visibleNodes : [];
        const stateValues = selectRichViewStateValues(localState, block.viewId);
        const mergedFeedback: Readonly<Record<string, RichComponentActionFeedback>> = {
          ...localFeedbackByView[block.viewId],
          ...props.actionFeedbackByComponentId,
        };
        const showHeaderTitle = Boolean(
          block.title && !hasLeadingMatchingTitle(nodesList, block.title),
        );
        const showToolbar = Boolean(
          props.onSaveView || props.onReuseView || block.pinned || block.savedName,
        );

        return (
          <section
            key={blockKey}
            data-slot="rich-content-view"
            data-view-id={block.viewId}
            aria-label={block.title ?? undefined}
          >
            {(showHeaderTitle || showToolbar) && (
              <div data-slot="rich-view-header">
                {showHeaderTitle && <h3 data-slot="rich-content-view-title">{block.title}</h3>}
                <SavePinViewBar
                  view={block}
                  onSaveView={props.onSaveView}
                  onReuseView={props.onReuseView}
                />
              </div>
            )}
            <div data-slot="rich-content-view-components">
              <PrimitiveTreeRenderer
                nodes={nodesList}
                ctx={{
                  view: block,
                  registry,
                  stateValues,
                  fieldErrors: fieldErrorsByView[block.viewId] ?? {},
                  activeArtifactPreviewId:
                    activeArtifact?.viewId === block.viewId ? activeArtifact.componentId : null,
                  serverActionAvailable: props.onServerAction !== undefined,
                  actionFeedbackByComponentId: mergedFeedback,
                  onSetState: (key, value) => {
                    setFieldErrorsByView((prev) => {
                      const viewErrs = prev[block.viewId];
                      if (!viewErrs || !(key in viewErrs)) return prev;
                      const nextViewErrs = { ...viewErrs };
                      delete nextViewErrs[key];
                      return { ...prev, [block.viewId]: nextViewErrs };
                    });
                    dispatchLocalEnvelope(
                      block,
                      makeSetStateEnvelope({
                        viewId: block.viewId,
                        componentId:
                          (nodesList[0] && Array.isArray(nodesList[0]) && nodesList[0][1]?.id) ||
                          ("view-state" as RichButtonProps["id"]),
                        key,
                        value,
                      }),
                    );
                  },
                  onSetStates: (entries) => {
                    const componentId =
                      (nodesList[0] && Array.isArray(nodesList[0]) && nodesList[0][1]?.id) ||
                      ("view-state" as RichButtonProps["id"]);
                    setFieldErrorsByView((prev) => {
                      const viewErrs = prev[block.viewId];
                      if (!viewErrs) return prev;
                      let changed = false;
                      const nextViewErrs = { ...viewErrs };
                      for (const [key] of entries) {
                        if (key in nextViewErrs) {
                          delete nextViewErrs[key];
                          changed = true;
                        }
                      }
                      return changed ? { ...prev, [block.viewId]: nextViewErrs } : prev;
                    });
                    dispatchLocalEnvelopes(
                      block,
                      entries.map(([key, value]) =>
                        makeSetStateEnvelope({
                          viewId: block.viewId,
                          componentId,
                          key,
                          value,
                        }),
                      ),
                    );
                  },
                  onToggleState: (key, item) =>
                    dispatchLocalEnvelope(
                      block,
                      makeToggleStateEnvelope({
                        viewId: block.viewId,
                        componentId:
                          (nodesList[0] && Array.isArray(nodesList[0]) && nodesList[0][1]?.id) ||
                          ("view-state" as RichButtonProps["id"]),
                        key,
                        ...(item !== undefined ? { item } : {}),
                      }),
                    ),
                  onResetState: (key) => {
                    setFieldErrorsByView((prev) => {
                      if (!(block.viewId in prev)) return prev;
                      const next = { ...prev };
                      delete next[block.viewId];
                      return next;
                    });
                    dispatchLocalEnvelope(
                      block,
                      makeResetStateEnvelope({
                        viewId: block.viewId,
                        componentId:
                          (nodesList[0] && Array.isArray(nodesList[0]) && nodesList[0][1]?.id) ||
                          ("view-state" as RichButtonProps["id"]),
                        ...(key !== undefined ? { key } : {}),
                      }),
                    );
                  },
                  onOpenArtifact: (componentId, previewMode, sourceRef) =>
                    dispatchLocalEnvelope(
                      block,
                      makeOpenArtifactEnvelope({
                        viewId: block.viewId,
                        componentId,
                        sourceRef,
                        previewMode,
                      }),
                    ),
                  onJumpToSource: props.onJumpToSource,
                  onSubmitAction: (btn) => handleSubmitButton(block, btn),
                  onComponentError: props.onComponentError,
                }}
              />
            </div>
          </section>
        );
      })}
    </div>
  );
}

export { RichContentHostView as RichContentHost };
