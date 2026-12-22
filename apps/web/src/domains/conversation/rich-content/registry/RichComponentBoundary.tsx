import type { RichAnyView } from "@exodus/client-runtime/content";
import type {
  RichComponentDegradeReason,
  RichComponentInvalidationReason,
  RichInvalidatedNode,
} from "@exodus/contracts/content";
import { T, useGT, Var } from "gt-react";
import { Component, useId, type ErrorInfo, type ReactNode } from "react";

import { Info, Lock, WarningCircle } from "~/ui/icons";

export type FallbackReason =
  | RichComponentDegradeReason
  | "unregistered_renderer"
  | "invalid_l1_payload"
  | "runtime_error";

export interface RichComponentFallbackCardProps {
  readonly componentId: string;
  readonly originalKind: string | null;
  readonly reason: FallbackReason;
}

function describeFallbackDetail(reason: FallbackReason, gt: ReturnType<typeof useGT>): string {
  switch (reason) {
    case "unsupported_primitive":
    case "unregistered_renderer":
      return gt("This component type is not supported in this workspace.");
    case "unsafe_content":
      return gt("Unsafe markup or expressions were blocked for this component.");
    case "size_limit_exceeded":
      return gt("This component exceeded the inline size limit.");
    case "depth_limit_exceeded":
      return gt("This component exceeded the nesting depth limit.");
    case "duplicate_component_id":
      return gt("Duplicate component identifiers prevented rendering this item.");
    case "invalid_schema":
    case "invalid_l1_payload":
      return gt("The component payload did not match its expected structure.");
    case "runtime_error":
      return gt("This component encountered a display error and was isolated.");
  }
}

export function RichComponentFallbackCard({
  componentId,
  originalKind,
  reason,
}: RichComponentFallbackCardProps) {
  const gt = useGT();
  const detailId = useId();
  const compactTitle =
    reason === "invalid_schema"
      ? originalKind === "table"
        ? gt("Table unavailable")
        : originalKind === "choice"
          ? gt("Comparison unavailable")
          : null
      : null;
  const compact = compactTitle !== null;
  const isSecurity = reason === "unsafe_content";
  const tone = compact
    ? "neutral"
    : reason === "unsupported_primitive" || reason === "unregistered_renderer"
      ? "warning"
      : "error";
  const IconComponent = compact ? Info : isSecurity ? Lock : WarningCircle;
  const title =
    compactTitle ?? (isSecurity ? gt("Blocked component") : gt("Component unavailable"));

  return (
    <div
      data-slot="rich-component-fallback"
      data-component-id={componentId}
      data-original-kind={originalKind ?? undefined}
      data-reason={reason}
      data-tone={tone}
      data-compact={compact ? "" : undefined}
      role="status"
      aria-label={title}
      aria-describedby={detailId}
    >
      <div data-slot="rich-fallback-main">
        <IconComponent
          size={compact ? 13 : 14}
          weight="regular"
          aria-hidden="true"
          data-slot="rich-fallback-icon"
        />
        {compact ? (
          <p data-slot="rich-fallback-detail">
            <strong data-slot="rich-fallback-title">{title}</strong>{" "}
            <span id={detailId}>
              {gt("Some data is missing or invalid. Ask the Bot to show it in plain text.")}
            </span>
          </p>
        ) : (
          <div data-slot="rich-fallback-copy">
            <p data-slot="rich-fallback-title">{title}</p>
            <p id={detailId} data-slot="rich-fallback-detail">
              {describeFallbackDetail(reason, gt)}
            </p>
          </div>
        )}
      </div>
      {!compact && originalKind ? <span data-slot="rich-fallback-meta">{originalKind}</span> : null}
    </div>
  );
}

function describeInvalidationDetail(
  reason: RichComponentInvalidationReason,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "not_found":
      return gt("The referenced source could not be found.");
    case "deleted":
      return gt("The referenced source has been deleted.");
    case "revision_mismatch":
      return gt("The source changed after this excerpt was captured.");
    case "project_grant_revoked":
      return gt("Project access for this source has been revoked.");
    case "unauthorized":
      return gt("You no longer have permission to view this source.");
  }
}

export function InvalidatedComponentCard({
  component,
}: {
  readonly component: RichInvalidatedNode;
}) {
  const gt = useGT();
  const title = gt("Source reference invalidated");
  const props = component[1];

  return (
    <div
      data-slot="rich-component-fallback"
      data-component-id={props.id}
      data-original-kind={props.originalKind}
      data-reason={props.reason}
      data-tone="warning"
      role="status"
      aria-label={title}
    >
      <div data-slot="rich-fallback-main">
        <Info size={15} weight="regular" aria-hidden="true" data-slot="rich-fallback-icon" />
        <div data-slot="rich-fallback-copy">
          <p data-slot="rich-fallback-title">{title}</p>
          <p data-slot="rich-fallback-detail">{describeInvalidationDetail(props.reason, gt)}</p>
        </div>
      </div>
      <span data-slot="rich-fallback-meta">{props.originalKind}</span>
    </div>
  );
}

export function InvalidatedViewBanner({ view }: { readonly view: RichAnyView }) {
  const gt = useGT();
  const label = gt("View unavailable");
  return (
    <div
      data-slot="rich-view-invalidated"
      data-view-id={view.viewId}
      data-tone="warning"
      role="status"
      aria-label={label}
    >
      <div data-slot="rich-fallback-main">
        <Info size={15} weight="regular" aria-hidden="true" data-slot="rich-fallback-icon" />
        <div data-slot="rich-fallback-copy">
          <p data-slot="rich-fallback-title">{label}</p>
          <p data-slot="rich-fallback-detail">
            {view.title ? (
              <T>
                <Var>{view.title}</Var> is no longer active under current permissions.
              </T>
            ) : (
              <T>This rich view is no longer active under current permissions.</T>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}

export interface RichComponentBoundaryProps {
  readonly componentId: string;
  readonly kind: string | null;
  readonly resetKeys?: ReadonlyArray<unknown> | undefined;
  readonly fallback?: ReactNode;
  readonly onError?: ((error: unknown, info: ErrorInfo) => void) | undefined;
  readonly children: ReactNode;
}

interface RichComponentBoundaryState {
  readonly hasError: boolean;
  readonly resetKeys: ReadonlyArray<unknown> | undefined;
}

function boundaryKeysMatch(
  left: ReadonlyArray<unknown> | undefined,
  right: ReadonlyArray<unknown> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((value, index) => Object.is(value, right[index]));
}

export class RichComponentBoundary extends Component<
  RichComponentBoundaryProps,
  RichComponentBoundaryState
> {
  override state: RichComponentBoundaryState = {
    hasError: false,
    resetKeys: this.props.resetKeys,
  };

  static getDerivedStateFromError(): Partial<RichComponentBoundaryState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: RichComponentBoundaryProps,
    state: RichComponentBoundaryState,
  ): Partial<RichComponentBoundaryState> | null {
    if (state.hasError && !boundaryKeysMatch(state.resetKeys, props.resetKeys)) {
      return { hasError: false, resetKeys: props.resetKeys };
    }
    if (props.resetKeys !== state.resetKeys) {
      return { resetKeys: props.resetKeys };
    }
    return null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }

  override render() {
    if (this.state.hasError) {
      return (
        this.props.fallback ?? (
          <RichComponentFallbackCard
            componentId={this.props.componentId}
            originalKind={this.props.kind}
            reason="runtime_error"
          />
        )
      );
    }
    return this.props.children;
  }
}
