import type { ResourceRefKind, ResourceRefOf } from "@exodus/contracts/protocol/resource-ref";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { T, useMessages } from "gt-react";

import { Check, SlidersHorizontal, WarningCircle } from "~/ui/icons";
import {
  describeResourceKind,
  describeResourceSummary,
  describeResourceTitle,
  type ViewManifest,
} from "./viewRegistry";

export interface GenericResourceCardProps<K extends ResourceRefKind = ResourceRefKind> {
  readonly resource: ResourceRefOf<K>;
  readonly manifest?: ViewManifest<K> | undefined;
  readonly reason: "disabled" | "unimplemented";
  readonly onEnable?: (() => void) | undefined;
}

export function GenericResourceCard<K extends ResourceRefKind = ResourceRefKind>({
  resource,
  manifest,
  reason,
  onEnable,
}: GenericResourceCardProps<K>) {
  const translate = useMessages();
  const descriptor = describeResourceKind(resource.kind);
  const KindIcon = manifest?.icon ?? descriptor.icon;
  const title = manifest
    ? manifest.title(resource, translate)
    : describeResourceTitle(resource, translate);
  const summary = describeResourceSummary(resource);
  const identityKey = resourceRefIdentityKey(resource);
  const canEnable =
    reason === "disabled" && manifest?.disableable !== false && onEnable !== undefined;

  return (
    <section
      data-ex-resource-card=""
      data-ex-resource-kind={resource.kind}
      data-ex-resource-reason={reason}
      aria-label={title}
    >
      <div data-ex-resource-card-header="">
        <span data-ex-resource-kind-badge="">
          <KindIcon size={14} weight="duotone" aria-hidden="true" />
          <span>{translate(descriptor.label)}</span>
        </span>
        <span data-ex-resource-status="">
          {reason === "disabled" ? (
            <>
              <SlidersHorizontal size={12} weight="light" aria-hidden="true" />
              <T>Disabled</T>
            </>
          ) : (
            <>
              <WarningCircle size={12} weight="light" aria-hidden="true" />
              <T>Unavailable</T>
            </>
          )}
        </span>
      </div>

      <h3 data-ex-resource-card-title="">{title}</h3>
      <p data-ex-resource-card-summary="">{summary}</p>
      <code data-ex-resource-card-identity="">{identityKey}</code>

      <p data-ex-resource-card-note="">
        {reason === "disabled" ? (
          <T>
            This component is currently disabled, so its code and subscriptions remain unloaded.
          </T>
        ) : (
          <T>No specialized view is registered for this resource kind in this workspace.</T>
        )}
      </p>

      {canEnable ? (
        <div data-ex-resource-card-actions="">
          <button
            type="button"
            data-ex-button="primary"
            data-testid="generic-resource-enable"
            onClick={onEnable}
          >
            <Check size={14} weight="regular" aria-hidden="true" />
            <T>Enable component</T>
          </button>
        </div>
      ) : null}
    </section>
  );
}
