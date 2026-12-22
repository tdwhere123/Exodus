import type { TimelineHandoffDetails } from "@exodus/contracts/conversation";
import type { AnchorId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { ArrowSquareOut } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

type LoadDetails = (
  anchorId: AnchorId,
  signal: AbortSignal,
) => Promise<TimelineHandoffDetails | undefined>;
type SourceTarget = TimelineHandoffDetails["sources"][number];
type ViewState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "loaded"; readonly data: TimelineHandoffDetails | undefined };

interface HandoffDetailsProps {
  readonly anchorId: AnchorId;
  readonly load: LoadDetails;
  readonly onJump: (source: SourceTarget) => void;
}

export function ProjectHandoffDetails(props: HandoffDetailsProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <HandoffDetailsRequest
      key={attempt}
      {...props}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}

function HandoffSourceList({
  sources,
  onJump,
}: {
  readonly sources: TimelineHandoffDetails["sources"];
  readonly onJump: (source: SourceTarget) => void;
}) {
  const gt = useGT();
  return (
    <div data-slot="handoff-sources">
      <p data-slot="handoff-sources-heading">
        {sources.length === 1
          ? gt("1 earlier message carried over")
          : gt("{count} earlier messages carried over", { count: sources.length })}
      </p>
      <ul data-slot="handoff-source-list" aria-label={gt("Carried-over sources")}>
        {sources.map((source, index) => {
          const previewText = source.preview?.trim();
          const fallbackLabel =
            source.author === "user"
              ? gt("Earlier message {number}", { number: index + 1 })
              : gt("Earlier reply {number}", { number: index + 1 });
          const displayText = previewText || fallbackLabel;
          const roleLabel = source.author === "user" ? gt("You") : gt("Assistant");
          return (
            <li
              key={JSON.stringify([source.bindingId, source.turnItemId])}
              data-slot="handoff-source"
              data-author={source.author}
            >
              <button
                type="button"
                data-slot="handoff-source-jump"
                onClick={() => onJump(source)}
                aria-label={gt("Jump to source: {label}", { label: displayText })}
              >
                <span data-slot="handoff-source-role">{roleLabel}</span>
                <span
                  data-slot="handoff-source-preview"
                  data-fallback={previewText ? undefined : "true"}
                >
                  {displayText}
                </span>
                <span data-slot="handoff-source-icon" aria-hidden="true">
                  <ArrowSquareOut size={13} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function HandoffDetailsRequest({
  anchorId,
  load,
  onJump,
  onRetry,
}: HandoffDetailsProps & { readonly onRetry: () => void }) {
  const [view, setView] = useState<ViewState>({ status: "loading" });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel the existing Host request when the details close or this attempt is replaced.
  useEffect(() => {
    const controller = new AbortController();
    void load(anchorId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setView({ status: "loaded", data });
      },
      () => {
        if (!controller.signal.aborted) setView({ status: "error" });
      },
    );
    return () => controller.abort();
  }, [anchorId, load]);

  if (view.status === "loading")
    return (
      <p data-slot="handoff-note" role="status">
        <T>Loading carried-over context…</T>
      </p>
    );
  if (view.status === "error")
    return (
      <p data-slot="handoff-note" role="alert">
        <T>Couldn’t load the carried-over context.</T>{" "}
        <InlineButton tone="muted" onClick={onRetry}>
          <T>Retry</T>
        </InlineButton>
      </p>
    );
  const details = view.data;
  if (details?.status === "pending")
    return (
      <p data-slot="handoff-note">
        <T>Context will be checked on the next message.</T>
      </p>
    );
  if (details?.status !== "delivered")
    return (
      <p data-slot="handoff-note">
        <T>Carried-over context is unavailable.</T>
      </p>
    );

  return (
    <>
      {details.summary && <p data-slot="handoff-summary">{details.summary}</p>}
      {details.sources.length > 0 && (
        <HandoffSourceList sources={details.sources} onJump={onJump} />
      )}
      {details.hasOmissions && (
        <p data-slot="handoff-note">
          <T>Some context was omitted or is no longer available.</T>
        </p>
      )}
      {!details.summary && details.sources.length === 0 && !details.hasOmissions && (
        <p data-slot="handoff-note">
          <T>No earlier context was carried over.</T>
        </p>
      )}
    </>
  );
}
