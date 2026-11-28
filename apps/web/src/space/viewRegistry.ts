import type {
  ResourceRef,
  ResourceRefKind,
  ResourceRefOf,
} from "@exodus/contracts/protocol/resource-ref";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { msg } from "gt-react";
import type { ComponentType } from "react";

import { m } from "~/i18n/messages";
import {
  Bell,
  ChatCircle,
  Clock,
  Eye,
  File,
  Files,
  GitBranch,
  Globe,
  type Icon,
  Layout,
  ListChecks,
  Robot,
  SlidersHorizontal,
  TerminalWindow,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";

export type CapabilityDomain =
  | "relations"
  | "conversation"
  | "interaction"
  | "work"
  | "files"
  | "editing"
  | "git"
  | "environment"
  | "settings";

export type ContainerKind = "navigation" | "activity" | "resources" | "sheet" | "focus" | "overlay";

export interface ViewProps<K extends ResourceRefKind = ResourceRefKind> {
  readonly resource: ResourceRefOf<K>;
  readonly container: ContainerKind;
  readonly visible: boolean;
}

export interface ViewManifest<K extends ResourceRefKind = ResourceRefKind> {
  readonly kind: K;
  readonly domain: CapabilityDomain;
  readonly title: (ref: ResourceRefOf<K>) => string;
  readonly icon: Icon;
  readonly containers: readonly ContainerKind[];
  readonly identityKey: (ref: ResourceRefOf<K>) => string;
  readonly persistenceKey: (ref: ResourceRefOf<K>) => string;
  readonly singleton?: boolean;
  readonly keepAlive?: boolean;
  readonly load: () => Promise<{ readonly default: ComponentType<ViewProps<K>> }>;
  readonly defaultEnabled: boolean;
  readonly disableable: boolean;
}

export type AnyViewManifest = {
  [K in ResourceRefKind]: ViewManifest<K>;
}[ResourceRefKind];

export function defineViewManifest<K extends ResourceRefKind>(
  manifest: ViewManifest<K>,
): ViewManifest<K> {
  return manifest;
}

export interface ViewLoadRecord<K extends ResourceRefKind = ResourceRefKind> {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly component: ComponentType<ViewProps<K>> | null;
  readonly error: unknown;
}

export interface ViewRegistry {
  register<K extends ResourceRefKind>(manifest: ViewManifest<K>): void;
  registerAll(manifests: readonly AnyViewManifest[]): void;
  unregister(kind: ResourceRefKind): void;
  get<K extends ResourceRefKind>(kind: K): ViewManifest<K> | undefined;
  list(): readonly AnyViewManifest[];
  isEnabled(
    kind: ResourceRefKind,
    overrides?: Readonly<Partial<Record<ResourceRefKind, boolean>>>,
  ): boolean;
  getLoadState<K extends ResourceRefKind>(kind: K): ViewLoadRecord<K>;
  subscribe(listener: () => void): () => void;
  loadView<K extends ResourceRefKind>(
    kind: K,
    enabled: boolean,
  ): Promise<ComponentType<ViewProps<K>> | null>;
}

const DEFAULT_LOAD_RECORD: ViewLoadRecord = {
  status: "idle",
  component: null,
  error: null,
};

export function createViewRegistry(initialManifests?: readonly AnyViewManifest[]): ViewRegistry {
  const manifests = new Map<ResourceRefKind, AnyViewManifest>();
  const records = new Map<ResourceRefKind, ViewLoadRecord>();
  const inFlight = new Map<ResourceRefKind, Promise<ComponentType<ViewProps> | null>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const registerManifest = (manifest: AnyViewManifest) => {
    manifests.set(manifest.kind, manifest);
    records.delete(manifest.kind);
    inFlight.delete(manifest.kind);
    notify();
  };

  const register = <K extends ResourceRefKind>(manifest: ViewManifest<K>) => {
    registerManifest(manifest as unknown as AnyViewManifest);
  };

  if (initialManifests) {
    for (const manifest of initialManifests) {
      registerManifest(manifest);
    }
  }

  return {
    register,
    registerAll: (items) => {
      for (const item of items) {
        registerManifest(item);
      }
    },
    unregister: (kind) => {
      manifests.delete(kind);
      records.delete(kind);
      inFlight.delete(kind);
      notify();
    },
    get: <K extends ResourceRefKind>(kind: K) => manifests.get(kind) as ViewManifest<K> | undefined,
    list: () => [...manifests.values()],
    isEnabled: (kind, overrides) => {
      const manifest = manifests.get(kind);
      if (!manifest) return false;
      if (!manifest.disableable) return manifest.defaultEnabled;
      const override = overrides?.[kind];
      return override === undefined ? manifest.defaultEnabled : override;
    },
    getLoadState: <K extends ResourceRefKind>(kind: K) =>
      (records.get(kind) ?? DEFAULT_LOAD_RECORD) as ViewLoadRecord<K>,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loadView: async <K extends ResourceRefKind>(kind: K, enabled: boolean) => {
      if (!enabled) {
        return null;
      }
      const manifest = manifests.get(kind);
      if (!manifest) {
        return null;
      }
      const existing = records.get(kind);
      if (existing?.status === "ready" && existing.component) {
        return existing.component as unknown as ComponentType<ViewProps<K>>;
      }
      const pending = inFlight.get(kind);
      if (pending) {
        return (await pending) as unknown as ComponentType<ViewProps<K>> | null;
      }
      records.set(kind, { status: "loading", component: null, error: null });
      notify();

      const promise = (
        manifest.load as () => Promise<{ readonly default: ComponentType<ViewProps> }>
      )()
        .then((loaded) => {
          const component = loaded.default;
          records.set(kind, { status: "ready", component, error: null });
          inFlight.delete(kind);
          notify();
          return component;
        })
        .catch((error: unknown) => {
          records.set(kind, { status: "error", component: null, error });
          inFlight.delete(kind);
          notify();
          return null;
        });

      inFlight.set(kind, promise);
      return (await promise) as unknown as ComponentType<ViewProps<K>> | null;
    },
  };
}

export function describeResourceKind(kind: ResourceRefKind): {
  readonly label: string;
  readonly icon: Icon;
} {
  switch (kind) {
    case "conversation":
      return { label: m(msg("Conversation")), icon: ChatCircle };
    case "contacts":
      return { label: m(msg("Contacts")), icon: UsersThree };
    case "bot-profile":
      return { label: m(msg("Bot profile")), icon: Robot };
    case "attention":
      return { label: m(msg("Pending")), icon: WarningCircle };
    case "activity-feed":
      return { label: m(msg("Activity feed")), icon: Bell };
    case "background-work":
      return { label: m(msg("Background work")), icon: Clock };
    case "automation":
      return { label: m(msg("Automation")), icon: SlidersHorizontal };
    case "file":
      return { label: m(msg("File")), icon: File };
    case "diff":
      return { label: m(msg("Diff")), icon: Files };
    case "git":
      return { label: m(msg("Git")), icon: GitBranch };
    case "terminal":
      return { label: m(msg("Terminal")), icon: TerminalWindow };
    case "preview":
      return { label: m(msg("Preview")), icon: Globe };
    case "artifact":
      return { label: m(msg("Artifact")), icon: Layout };
    case "pr":
      return { label: m(msg("Pull request")), icon: GitBranch };
    case "issue":
      return { label: m(msg("Issue")), icon: ListChecks };
    case "workflow":
      return { label: m(msg("Workflow")), icon: Layout };
    case "device":
      return { label: m(msg("Device")), icon: Eye };
    case "observation":
      return { label: m(msg("Observation")), icon: Eye };
  }
}

export function describeResourceTitle(ref: ResourceRef): string {
  switch (ref.kind) {
    case "conversation":
      return m(msg("Conversation {id}", { id: ref.conversationId }));
    case "contacts":
      return m(msg("Contacts"));
    case "bot-profile":
      return m(msg("Bot {id}", { id: ref.botId }));
    case "attention":
      return m(msg("Pending items"));
    case "activity-feed":
      return m(msg("Activity feed"));
    case "background-work":
      return m(msg("Background work"));
    case "automation":
      return ref.ruleId ? m(msg("Automation {id}", { id: ref.ruleId })) : m(msg("Automation"));
    case "file":
      return ref.path.split("/").at(-1) ?? ref.path;
    case "diff":
      return m(msg("Changes ({scope})", { scope: ref.scope.kind }));
    case "git":
      return m(msg("Git workbench"));
    case "terminal":
      return m(msg("Terminal {id}", { id: ref.terminalId }));
    case "preview":
      return m(msg("Browser preview"));
    case "artifact":
      return m(msg("Artifact {id}", { id: ref.artifactId }));
    case "pr":
      return `${ref.repository}#${ref.number}`;
    case "issue":
      return `${ref.scope} ${ref.key}`;
    case "workflow":
      return ref.workflow ?? ref.runId;
    case "device":
      return m(msg("Device {id}", { id: ref.deviceId }));
    case "observation":
      return m(msg("Observation {id}", { id: ref.subscriptionId }));
  }
}

export function describeResourceSummary(ref: ResourceRef): string {
  const identity = resourceRefIdentityKey(ref);
  switch (ref.kind) {
    case "file":
      return `${ref.projectId} / ${ref.path}`;
    case "diff":
    case "git":
      return `${ref.projectId} · ${identity}`;
    case "pr":
    case "issue":
      return `${ref.projectId} · ${identity}`;
    default:
      return identity;
  }
}

export const defaultViewRegistry = createViewRegistry();
