import type { ResourceRefKind, ResourceRefOf } from "@exodus/contracts/protocol/resource-ref";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { T, useMessages } from "gt-react";

import { Check, SlidersHorizontal, WarningCircle } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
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
  const showSummary = summary.length > 0 && summary !== title;
  const identityKey = resourceRefIdentityKey(resource);
  const canEnable =
    reason === "disabled" && manifest?.disableable !== false && onEnable !== undefined;

  return (
    <section
      data-ex-resource-card=""
      data-ex-resource-kind={resource.kind}
      data-ex-resource-reason={reason}
      data-ex-resource-identity={identityKey}
      aria-label={title}
    >
      <div data-ex-resource-card-header="">
        <span data-ex-resource-kind-badge="">
          <KindIcon size={14} weight="regular" aria-hidden="true" />
          <span>{translate(descriptor.label)}</span>
        </span>
        <span data-ex-resource-status="">
          {reason === "disabled" ? (
            <>
              <SlidersHorizontal size={12} weight="regular" aria-hidden="true" />
              <T>Disabled</T>
            </>
          ) : (
            <>
              <WarningCircle size={12} weight="regular" aria-hidden="true" />
              <T>Unavailable</T>
            </>
          )}
        </span>
      </div>

      <h3 data-ex-resource-card-title="">{title}</h3>
      {showSummary ? <p data-ex-resource-card-summary="">{summary}</p> : null}

      <p data-ex-resource-card-note="">
        {reason === "disabled" ? (
          <T>This view is turned off. Enable it to open it here.</T>
        ) : (
          <T>This item cannot be opened in this view.</T>
        )}
      </p>

      {canEnable ? (
        <div data-ex-resource-card-actions="">
          <Button
            variant="default"
            size="sm"
            data-testid="generic-resource-enable"
            onClick={onEnable}
          >
            <Check size={14} weight="regular" aria-hidden="true" />
            <T>Enable view</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
