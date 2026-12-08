import { T } from "gt-react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { Skeleton } from "~/ui/layout/skeleton";
import { AttentionItemActions, type OpenAttentionSource } from "./AttentionItemActions";
import type { AttentionRow, DispatchAttentionCommand } from "./attentionController";
import { openAttentionSource } from "./attentionSourceNavigation";
import { useAttentionController } from "./useAttentionController";
import "./attention.css";

export interface AttentionWorkspaceProps {
  readonly pendingItems: ReadonlyArray<AttentionRow>;
  readonly status?: "loading" | "ready" | "error";
  readonly dispatch: DispatchAttentionCommand;
  readonly onOpenSource?: OpenAttentionSource;
}

export function AttentionWorkspace({
  pendingItems,
  status = "ready",
  dispatch,
  onOpenSource,
}: AttentionWorkspaceProps) {
  return (
    <section data-slot="attention-workspace" aria-busy={status === "loading"}>
      <h2>
        <T>Attention</T>
      </h2>
      {status === "loading" && (
        <div data-slot="attention-state" role="status">
          <T>Loading attention…</T>
          <Skeleton className="h-12 w-full" />
        </div>
      )}
      {status === "error" && (
        <p data-slot="attention-state" role="alert">
          <T>Unable to load attention.</T>
        </p>
      )}
      {status === "ready" &&
        (pendingItems.length > 0 ? (
          <ul data-slot="attention-items">
            {pendingItems.map((row) => (
              <li key={row.id} data-slot="attention-item" data-kind={row.kind}>
                <h3>{row.summary}</h3>
                <div data-slot="attention-meta">
                  <span>{row.sourceLabel}</span>
                  <time dateTime={row.item.occurredAt}>{row.timestampLabel}</time>
                </div>
                <AttentionItemActions row={row} dispatch={dispatch} onOpenSource={onOpenSource} />
              </li>
            ))}
          </ul>
        ) : (
          <p data-slot="attention-state">
            <T>Nothing waiting for you</T>
          </p>
        ))}
    </section>
  );
}

export default function AttentionResourceView(props: ViewProps<"attention">) {
  const { projection, status, dispatch, environmentId } = useAttentionController(
    undefined,
    props.visible,
  );
  return (
    <AttentionWorkspace
      status={status}
      pendingItems={projection.card.pendingItems}
      dispatch={dispatch}
      onOpenSource={(row) => {
        openAttentionSource(row, environmentId, (resource) => {
          if (resource.kind !== "conversation") {
            return defaultSpaceStore.openResourceInTemporaryLayer(resource);
          }
          defaultInteractionTargetStore.setExplicitTarget(
            { conversationId: resource.conversationId },
            "user-select",
          );
          return defaultSpaceStore.openResourceInTemporaryLayer(resource, {
            container: "activity",
          });
        });
      }}
    />
  );
}
