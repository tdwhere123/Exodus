import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { SourcePageCursor } from "@exodus/contracts/source";
import type { MatterCard, MatterQueryResult } from "@exodus/contracts/work";
import { T, useGT } from "gt-react";
import { useLayoutEffect } from "react";
import { LinkedDocument } from "./MatterDocuments";

import { newExodusRequestId, useExodusDomainProjection } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { type MatterChangeFailure, useMatterChange, useMatterRead } from "./matterQueries";

type Pending = Extract<MatterQueryResult, { kind: "workResults" }>["items"][number];
export type ReviewFailure = Pick<Pending, "attemptId" | "result"> & {
  reason: MatterChangeFailure;
};

function matchesReview(item: Pending, failure: ReviewFailure) {
  return (
    item.attemptId === failure.attemptId &&
    item.result?.sourceId === failure.result?.sourceId &&
    item.result?.revision === failure.result?.revision
  );
}

export type ReviewPosition =
  | "closed"
  | null
  | (Pick<Pending, "attemptId" | "result"> & {
      key: string;
      cursor: SourcePageCursor | null;
    });

function resultKey(item: Pending) {
  return JSON.stringify([
    item.attemptId,
    item.result?.sourceId,
    item.result?.revision,
    item.outcome,
    item.unavailable,
  ]);
}

interface Props {
  position: ReviewPosition;
  onPosition: (position: ReviewPosition) => void;
  environmentId: EnvironmentId;
  card: MatterCard;
  canEdit: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  failure: ReviewFailure | null;
  onFailure: (failure: ReviewFailure | null) => void;
}

export function MatterWorkResults(props: Props) {
  const expanded = props.position !== "closed";
  return (
    <section>
      <Button
        size="compact"
        variant="ghost-muted"
        aria-expanded={expanded}
        disabled={props.busy}
        onClick={() => props.onPosition(expanded ? "closed" : null)}
      >
        <T>Review work results</T>
      </Button>
      {expanded && <PendingResults {...props} />}
    </section>
  );
}

function PendingResults({
  environmentId,
  card,
  canEdit,
  busy,
  onBusy,
  failure,
  onFailure,
  position,
  onPosition: setSelected,
}: Props) {
  const gt = useGT();
  const { matterId, version } = card;
  const query = useMatterRead(environmentId, { action: "workResults", matterId });
  const projection = useExodusDomainProjection(environmentId, ["workItems"]);
  const selected = position === "closed" ? null : position;
  const change = useMatterChange(environmentId, (reason) => {
    if (selected) onFailure({ attemptId: selected.attemptId, result: selected.result, reason });
  });
  const acknowledge = async (item: Pending) => {
    if (!canEdit || busy) return;
    const { attemptId, result } = item;
    onBusy(true);
    const reply = await change({
      action: "acknowledgeResult",
      requestId: newExodusRequestId(),
      matterId,
      expectedVersion: version,
      attemptId,
      result,
    });
    setSelected(null);
    if (reply && failure && matchesReview(item, failure)) onFailure(null);
    onBusy(false);
  };
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- discard the Reader cursor only once a settled listing invalidates the selected revision
  useLayoutEffect(() => {
    if (
      selected &&
      !query.isPending &&
      (query.error ||
        (query.data &&
          (query.data.kind !== "workResults" ||
            !query.data.items.some((item) => resultKey(item) === selected.key))))
    )
      setSelected(null);
  }, [selected, query.isPending, query.error, query.data, setSelected]);
  if (query.isPending)
    return (
      <p role="status">
        <T>Loading…</T>
      </p>
    );
  if (query.error || query.data?.kind !== "workResults")
    return (
      <p role="alert">
        <T>Work results unavailable.</T>
        <Button size="compact" variant="ghost-muted" onClick={query.refresh}>
          <T>Refresh</T>
        </Button>
      </p>
    );
  const labels = {
    completed: gt("Completed"),
    failed: gt("Failed"),
    cancelled: gt("Cancelled"),
    interrupted: gt("Interrupted"),
    unknown: gt("Outcome unknown"),
  };
  const pending = failure && query.data.items.find((item) => matchesReview(item, failure));
  return (
    <div className="grid gap-2">
      {failure && (
        <p role="alert">
          {failure.reason === "unknown"
            ? gt("Review outcome unknown.")
            : gt("The review was rejected.")}{" "}
          {!pending && <T>The original result is no longer listed. Review cannot be verified.</T>}
          <Button size="compact" variant="ghost-muted" onClick={() => onFailure(null)}>
            <T>Dismiss</T>
          </Button>
        </p>
      )}
      {query.data.items.length === 0 ? (
        <p>
          <T>No work results pending review.</T>
        </p>
      ) : (
        <small>
          <T>Marking a result reviewed does not adopt it or update progress.</T>
        </small>
      )}
      {query.data.items.map((item) => {
        const key = resultKey(item);
        const current =
          projection.status === "ready"
            ? projection.state.workItems[item.workItemId]?.currentAttemptId
            : null;
        const older = item.archived || (current && current !== item.attemptId);
        const noBody = item.result === null && !item.unavailable;
        const reviewable =
          !item.unavailable &&
          item.outcome !== "unknown" &&
          (!noBody || item.outcome !== "completed");
        return (
          <div key={key} data-slot="matter-brief">
            <strong>
              {gt("Attempt {number} · {outcome}", {
                number: item.ordinal,
                outcome: labels[item.outcome],
              })}
            </strong>
            <small className="wrap-anywhere">
              {gt("Matter version {version} · Work {id}", {
                version: item.matterVersion,
                id: item.workItemId,
              })}
            </small>
            {item.documents?.some((doc) => doc.kind === "unavailable") && (
              <small>{gt("Document unavailable")}</small>
            )}
            {item.documents?.map((doc) =>
              doc.kind === "available" ? (
                <LinkedDocument
                  key={JSON.stringify([doc.documentId, doc.digest])}
                  environmentId={environmentId}
                  doc={doc}
                  digest={doc.digest}
                />
              ) : null,
            )}
            {older && <small>{gt("Earlier attempt")}</small>}
            {item.archived && <small>{gt("Late result · archived")}</small>}
            {item === pending && reviewable && (
              <strong>{gt("Still pending. Check this attempt again.")}</strong>
            )}
            {item.unavailable || (noBody && item.outcome === "completed") ? (
              <small>{gt("Result unavailable")}</small>
            ) : noBody ? (
              <small>{gt("No result text")}</small>
            ) : null}
            {reviewable && (
              <Button
                variant="ghost-muted"
                size="compact"
                disabled={busy}
                aria-expanded={selected?.key === key}
                onClick={() =>
                  setSelected(
                    selected?.key === key
                      ? null
                      : { key, cursor: null, attemptId: item.attemptId, result: item.result },
                  )
                }
              >
                {noBody ? gt("Check outcome") : gt("Read original result")}
              </Button>
            )}
            {reviewable && selected?.key === key && (
              <InspectResult
                environmentId={environmentId}
                matterId={matterId}
                item={item}
                cursor={selected.cursor}
                onPage={(cursor) => setSelected({ ...selected, cursor })}
                busy={busy}
                onReview={canEdit ? () => void acknowledge(item) : null}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function InspectResult({
  environmentId,
  matterId,
  item,
  busy,
  onReview,
  cursor,
  onPage,
}: {
  environmentId: EnvironmentId;
  matterId: string;
  item: Pending;
  cursor: SourcePageCursor | null;
  onPage: (cursor: SourcePageCursor) => void;
  busy: boolean;
  onReview: (() => void) | null;
}) {
  const { attemptId, result } = item;
  const query = useMatterRead(
    environmentId,
    result ? { action: "readWorkResult", matterId, attemptId, result, cursor } : null,
  );
  const page = query.data?.kind === "readWorkResult" ? query.data.page : null;
  if (result && query.isPending)
    return (
      <p role="status">
        <T>Loading…</T>
      </p>
    );
  if (
    result &&
    (query.error ||
      page?.kind !== "page" ||
      page.source.sourceId !== result.sourceId ||
      page.source.revision !== result.revision)
  )
    return (
      <p role="alert">
        <T>Original result unavailable. Its revision or your access may have changed.</T>
      </p>
    );
  const next = page?.kind === "page" ? page.nextCursor : null;
  return (
    <>
      {page?.kind === "page" && <p className="wrap-anywhere">{page.text}</p>}
      {next ? (
        <Button size="compact" disabled={busy} onClick={() => onPage(next)}>
          <T>Next page of result</T>
        </Button>
      ) : onReview ? (
        <Button size="compact" disabled={busy} onClick={onReview}>
          <T>Mark this attempt reviewed</T>
        </Button>
      ) : null}
    </>
  );
}
