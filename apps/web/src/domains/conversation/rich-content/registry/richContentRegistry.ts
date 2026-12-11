import type { AutomationReportCardL1 } from "@exodus/contracts/automation";
import type { TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import type {
  RichComponentDegradeReason,
  RichUiPrimitiveKind,
  RichViewActionError,
  RichViewActionReceipt,
} from "@exodus/contracts/content";
import type {
  ForkAnchorL1,
  RestartSummaryConfirmationCardL1,
  TimelineWindowItem,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import type {
  OrchestrationV2RuntimeRequest,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  UserInputAttachments,
} from "@exodus/contracts/execution";
import type {
  BindingId,
  EnvironmentId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { WorkDelegationRowL1 } from "@exodus/contracts/work";
import type { ReactNode } from "react";

import type { ViewManifest } from "~/space/viewRegistry";

import { HtmlRenderFrame, type RichHtmlRenderCardProps } from "../../html-frame/HtmlRenderFrame";

export const L1_RICH_CARD_KINDS = [
  "bot_batch_create_result",
  "restart_summary_confirmation",
  "fork_cut_point",
  "work_delegation",
  "worker_group",
  "approval",
  "approval_request",
  "user_input_request",
  "secret_request",
  "link_request",
  "automation_report",
] as const;

export type KnownL1RichCardKind = (typeof L1_RICH_CARD_KINDS)[number];

export interface ApprovalCardL1 {
  readonly kind: "approval";
  readonly requestId: string;
  readonly scope?: string | undefined;
  readonly title?: string | undefined;
  readonly detail?: string | undefined;
  readonly status?: string | undefined;
}

export interface WorkerGroupCardL1 {
  readonly kind: "worker_group";
  readonly bindingId: BindingId;
  readonly anchors: readonly WorkerDispatchAnchorL1[];
}

export interface TimelineItemCardL1<
  Kind extends "approval_request" | "user_input_request" | "secret_request" | "link_request",
> {
  readonly kind: Kind;
  readonly row: TimelineWindowItem;
}

export interface L1RichCardPayloadMap {
  readonly bot_batch_create_result: TimelineBotBatchResultCard;
  readonly restart_summary_confirmation: RestartSummaryConfirmationCardL1;
  readonly fork_cut_point: ForkAnchorL1;
  readonly work_delegation: WorkDelegationRowL1;
  readonly worker_group: WorkerGroupCardL1;
  readonly approval: ApprovalCardL1;
  readonly approval_request: TimelineItemCardL1<"approval_request">;
  readonly user_input_request: TimelineItemCardL1<"user_input_request">;
  readonly secret_request: TimelineItemCardL1<"secret_request">;
  readonly link_request: TimelineItemCardL1<"link_request">;
  readonly automation_report: AutomationReportCardL1;
}

export interface RichL1CardContext {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly onAction?: ((action: unknown) => void) | undefined;
  readonly runtimeRequestStatus?: OrchestrationV2RuntimeRequest["status"] | undefined;
  readonly onRespondRuntimeRequest?:
    | ((input: {
        readonly item: TimelineWindowItem;
        readonly requestId: RuntimeRequestId;
        readonly payload:
          | { readonly decision: ProviderApprovalDecision; readonly feedback?: string | undefined }
          | {
              readonly answers: ProviderUserInputAnswers;
              readonly attachmentsByQuestionId?: UserInputAttachments | undefined;
            };
      }) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondApproval?:
    | ((input: {
        readonly item: TimelineWindowItem;
        readonly requestId: RuntimeRequestId;
        readonly decision: ProviderApprovalDecision;
      }) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondUserInput?:
    | ((input: {
        readonly item: TimelineWindowItem;
        readonly requestId: RuntimeRequestId;
        readonly answers: ProviderUserInputAnswers;
      }) => Promise<boolean> | boolean | void)
    | undefined;
  readonly renderWorkerDelegationSlot?:
    | ((group: {
        readonly bindingId: BindingId;
        readonly anchors: readonly WorkerDispatchAnchorL1[];
      }) => ReactNode)
    | undefined;
}

export interface RichL1CardRegistration<Payload = unknown> {
  readonly kind: string;
  readonly render: (props: {
    readonly card: Payload;
    readonly context: RichL1CardContext;
  }) => ReactNode;
  readonly validate?: ((card: unknown) => card is Payload) | undefined;
  readonly isEnabled?: (() => boolean) | undefined;
  readonly getFallbackResource?: ((card: Payload) => ResourceRef | null) | undefined;
  readonly manifest?: ViewManifest | undefined;
  readonly onEnable?: (() => void) | undefined;
}

export type RichComponentActionFeedback =
  | { readonly status: "idle" }
  | { readonly status: "submitting"; readonly actionId: string }
  | { readonly status: "committed"; readonly receipt: RichViewActionReceipt }
  | {
      readonly status: "error";
      readonly actionId?: string;
      readonly error: RichViewActionError | { readonly _tag: "unknown_outcome" };
    };

export type RichPrimitiveInteractionChannel = "readonly" | "local" | "server";

export interface RichL2PrimitiveRegistration<
  Kind extends RichUiPrimitiveKind = RichUiPrimitiveKind,
> {
  readonly kind: Kind;
  readonly interactionChannel: RichPrimitiveInteractionChannel;
  readonly isEnabled?: (() => boolean) | undefined;
  readonly manifest?: ViewManifest | undefined;
  readonly onEnable?: (() => void) | undefined;
}

export interface RichL3RendererRegistration {
  readonly kind: "html_render";
  readonly render: (props: RichHtmlRenderCardProps) => ReactNode;
  readonly isEnabled?: (() => boolean) | undefined;
  readonly manifest?: ViewManifest | undefined;
  readonly onEnable?: (() => void) | undefined;
}

export type RichResolutionOutcome<RenderProps> =
  | {
      readonly status: "ready";
      readonly layer: "system" | "exodus_ui" | "html_render";
      readonly kind: string;
      readonly render: (props: RenderProps) => ReactNode;
    }
  | {
      readonly status: "resource_fallback";
      readonly reason: "disabled" | "unimplemented";
      readonly resource: ResourceRef;
      readonly manifest?: ViewManifest | undefined;
      readonly onEnable?: (() => void) | undefined;
    }
  | {
      readonly status: "degraded";
      readonly reason: RichComponentDegradeReason | "unregistered_renderer" | "invalid_l1_payload";
      readonly originalKind: string | null;
    };

export type RichL2ResolutionOutcome =
  | {
      readonly status: "ready";
      readonly layer: "exodus_ui";
      readonly kind: RichUiPrimitiveKind;
    }
  | {
      readonly status: "degraded";
      readonly reason: "unregistered_renderer";
      readonly originalKind: RichUiPrimitiveKind;
    };

export interface RichContentRegistry {
  registerL1Card<Kind extends KnownL1RichCardKind>(
    registration: RichL1CardRegistration<L1RichCardPayloadMap[Kind]> & { readonly kind: Kind },
  ): () => void;
  registerL1Card<Payload = unknown>(registration: RichL1CardRegistration<Payload>): () => void;
  unregisterL1Card(kind: string): void;
  getL1Card(kind: string): RichL1CardRegistration | undefined;
  listL1Kinds(): ReadonlyArray<string>;

  registerL2Component<Kind extends RichUiPrimitiveKind>(
    registration: RichL2PrimitiveRegistration<Kind>,
  ): () => void;
  registerL2Components(registrations: ReadonlyArray<RichL2PrimitiveRegistration>): () => void;
  unregisterL2Component(kind: RichUiPrimitiveKind): void;
  getL2Component<Kind extends RichUiPrimitiveKind>(
    kind: Kind,
  ): RichL2PrimitiveRegistration<Kind> | undefined;
  listL2Kinds(): ReadonlyArray<RichUiPrimitiveKind>;

  registerL3HtmlRender(registration: RichL3RendererRegistration): () => void;
  unregisterL3HtmlRender(): void;
  getL3HtmlRender(): RichL3RendererRegistration | undefined;

  resolveL1Card(
    card: unknown,
    fallbackResource?: ResourceRef,
  ): RichResolutionOutcome<{ readonly card: unknown; readonly context: RichL1CardContext }>;
  resolveL2Component(kind: RichUiPrimitiveKind): RichL2ResolutionOutcome;
  resolveL3HtmlRender(
    fallbackResource?: ResourceRef,
  ): RichResolutionOutcome<RichHtmlRenderCardProps>;

  getVersion(): number;
  subscribe(listener: () => void): () => void;
}

export interface CreateRichContentRegistryOptions {
  readonly l1?: ReadonlyArray<RichL1CardRegistration>;
  readonly l2?: ReadonlyArray<RichL2PrimitiveRegistration>;
  readonly l3?: RichL3RendererRegistration | null;
}

const DEFAULT_L3_REGISTRATION: RichL3RendererRegistration = {
  kind: "html_render",
  render: HtmlRenderFrame,
};

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createRichContentRegistry(
  options: CreateRichContentRegistryOptions = {},
): RichContentRegistry {
  const l1Cards = new Map<string, RichL1CardRegistration>();
  const l2Primitives = new Map<RichUiPrimitiveKind, RichL2PrimitiveRegistration>();
  let l3Renderer: RichL3RendererRegistration | undefined =
    options.l3 === null ? undefined : (options.l3 ?? DEFAULT_L3_REGISTRATION);
  let version = 0;
  const listeners = new Set<() => void>();

  const emitChange = () => {
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  };

  if (options.l1) {
    for (const entry of options.l1) {
      l1Cards.set(entry.kind, entry);
    }
  }
  if (options.l2) {
    for (const entry of options.l2) {
      l2Primitives.set(entry.kind, entry);
    }
  }

  return {
    registerL1Card(registration: RichL1CardRegistration) {
      l1Cards.set(registration.kind, registration);
      emitChange();
      return () => {
        if (l1Cards.get(registration.kind) === registration) {
          l1Cards.delete(registration.kind);
          emitChange();
        }
      };
    },

    unregisterL1Card(kind: string) {
      if (l1Cards.delete(kind)) emitChange();
    },

    getL1Card(kind: string) {
      return l1Cards.get(kind);
    },

    listL1Kinds() {
      return [...l1Cards.keys()];
    },

    registerL2Component<Kind extends RichUiPrimitiveKind>(
      registration: RichL2PrimitiveRegistration<Kind>,
    ) {
      l2Primitives.set(registration.kind, registration);
      emitChange();
      return () => {
        if (l2Primitives.get(registration.kind) === registration) {
          l2Primitives.delete(registration.kind);
          emitChange();
        }
      };
    },

    registerL2Components(registrations: ReadonlyArray<RichL2PrimitiveRegistration>) {
      for (const entry of registrations) {
        l2Primitives.set(entry.kind, entry);
      }
      emitChange();
      return () => {
        let changed = false;
        for (const entry of registrations) {
          if (l2Primitives.get(entry.kind) === entry) {
            l2Primitives.delete(entry.kind);
            changed = true;
          }
        }
        if (changed) emitChange();
      };
    },

    unregisterL2Component(kind: RichUiPrimitiveKind) {
      if (l2Primitives.delete(kind)) emitChange();
    },

    getL2Component<Kind extends RichUiPrimitiveKind>(kind: Kind) {
      return l2Primitives.get(kind) as RichL2PrimitiveRegistration<Kind> | undefined;
    },

    listL2Kinds() {
      return [...l2Primitives.keys()];
    },

    registerL3HtmlRender(registration: RichL3RendererRegistration) {
      l3Renderer = registration;
      emitChange();
      return () => {
        if (l3Renderer === registration) {
          l3Renderer = undefined;
          emitChange();
        }
      };
    },

    unregisterL3HtmlRender() {
      if (l3Renderer !== undefined) {
        l3Renderer = undefined;
        emitChange();
      }
    },

    getL3HtmlRender() {
      return l3Renderer;
    },

    resolveL1Card(card: unknown, fallbackResource?: ResourceRef) {
      const kind = isPlainRecord(card) && typeof card.kind === "string" ? card.kind : null;
      if (!kind) {
        return { status: "degraded", reason: "invalid_l1_payload", originalKind: null };
      }
      const registration = l1Cards.get(kind);
      if (!registration) {
        if (fallbackResource) {
          return {
            status: "resource_fallback",
            reason: "unimplemented",
            resource: fallbackResource,
          };
        }
        return { status: "degraded", reason: "unregistered_renderer", originalKind: kind };
      }
      if (registration.validate && !registration.validate(card)) {
        return { status: "degraded", reason: "invalid_l1_payload", originalKind: kind };
      }
      if (registration.isEnabled && !registration.isEnabled()) {
        const resource = registration.getFallbackResource?.(card) ?? fallbackResource;
        if (resource) {
          return {
            status: "resource_fallback",
            reason: "disabled",
            resource,
            manifest: registration.manifest,
            onEnable: registration.onEnable,
          };
        }
        return { status: "degraded", reason: "unregistered_renderer", originalKind: kind };
      }
      return {
        status: "ready",
        layer: "system",
        kind,
        render: registration.render,
      };
    },

    resolveL2Component(kind: RichUiPrimitiveKind) {
      const registration = l2Primitives.get(kind);
      if (!registration) {
        return { status: "degraded", reason: "unregistered_renderer", originalKind: kind };
      }
      if (registration.isEnabled && !registration.isEnabled()) {
        return { status: "degraded", reason: "unregistered_renderer", originalKind: kind };
      }
      return {
        status: "ready",
        layer: "exodus_ui",
        kind,
      };
    },

    resolveL3HtmlRender(fallbackResource?: ResourceRef) {
      if (!l3Renderer) {
        if (fallbackResource) {
          return {
            status: "resource_fallback",
            reason: "unimplemented",
            resource: fallbackResource,
          };
        }
        return { status: "degraded", reason: "unregistered_renderer", originalKind: "html_render" };
      }
      if (l3Renderer.isEnabled && !l3Renderer.isEnabled()) {
        if (fallbackResource) {
          return {
            status: "resource_fallback",
            reason: "disabled",
            resource: fallbackResource,
            manifest: l3Renderer.manifest,
            onEnable: l3Renderer.onEnable,
          };
        }
        return { status: "degraded", reason: "unregistered_renderer", originalKind: "html_render" };
      }
      return {
        status: "ready",
        layer: "html_render",
        kind: "html_render",
        render: l3Renderer.render,
      };
    },

    getVersion() {
      return version;
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultRichContentRegistry: RichContentRegistry = createRichContentRegistry();
