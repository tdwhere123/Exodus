import { T } from "gt-react";
import { useContext } from "react";

import { SpaceStoreContext } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { Skeleton } from "~/ui/layout/skeleton";
import { AttentionItemActions, type OpenAttentionSource } from "./AttentionItemActions";
import type { AttentionRow, DispatchAttentionCommand } from "./attentionController";
import { openAttentionSource, openWorkSource } from "./attentionSourceNavigation";
import { useAttentionController } from "./useAttentionController";
import "./attention.css";

export interface AttentionWorkspaceProps {
  readonly pendingNotice?: string | undefined;
  readonly pendingItems: ReadonlyArray<AttentionRow>;
  readonly status?: "loading" | "ready" | "error";
  readonly dispatch: DispatchAttentionCommand;
  readonly onOpenSource?: OpenAttentionSource;
}

export function AttentionWorkspace({
  pendingNotice,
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
      {status === "ready" && pendingNotice && <p role="status">{pendingNotice}</p>}
      {status === "ready" &&
        (pendingItems.length > 0 ? (
          <ul data-slot="attention-items">
            {pendingItems.map((row) => (
              <li key={row.id} data-slot="attention-item" data-kind={row.kind}>
                <h3>{row.summary}</h3>
                <div data-slot="attention-meta">
                  <span>{row.sourceLabel}</span>
                  <time dateTime={row.item.occurredAt || undefined}>{row.timestampLabel}</time>
                </div>
                <AttentionItemActions row={row} dispatch={dispatch} onOpenSource={onOpenSource} />
              </li>
            ))}
          </ul>
        ) : (
          !pendingNotice && (
            <p data-slot="attention-state">
              <T>Nothing waiting for you</T>
            </p>
          )
        ))}
    </section>
  );
}

export default function AttentionResourceView(props: ViewProps<"attention">) {
  const store = useContext(SpaceStoreContext);
  const { projection, status, dispatch, environmentId } = useAttentionController(
    undefined,
    props.visible,
  );
  return (
    <AttentionWorkspace
      pendingNotice={projection.card.pendingNotice}
      status={status}
      pendingItems={projection.card.pendingItems}
      dispatch={dispatch}
      onOpenSource={(row) => {
        openAttentionSource(row, environmentId, (target) => openWorkSource(store, target));
      }}
    />
  );
}
