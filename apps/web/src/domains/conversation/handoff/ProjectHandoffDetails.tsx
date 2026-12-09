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

function HandoffDetailsRequest({
  anchorId,
  load,
  onJump,
  onRetry,
}: HandoffDetailsProps & { readonly onRetry: () => void }) {
  const gt = useGT();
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
      <p role="status">
        <T>Loading carried-over context…</T>
      </p>
    );
  if (view.status === "error")
    return (
      <p role="alert">
        <T>Couldn’t load the carried-over context.</T>{" "}
        <InlineButton tone="muted" onClick={onRetry}>
          <T>Retry</T>
        </InlineButton>
      </p>
    );
  const details = view.data;
  if (details?.status === "pending")
    return (
      <p>
        <T>Context will be checked on the next message.</T>
      </p>
    );
  if (details?.status !== "delivered")
    return (
      <p>
        <T>Carried-over context is unavailable.</T>
      </p>
    );

  return (
    <>
      {details.summary && <p data-slot="handoff-summary">{details.summary}</p>}
      {details.sources.length > 0 && (
        <ul aria-label={gt("Carried-over sources")}>
          {details.sources.map((source, index) => (
            <li
              key={JSON.stringify([source.bindingId, source.turnItemId])}
              data-slot="handoff-item"
            >
              <InlineButton tone="muted" onClick={() => onJump(source)}>
                {source.author === "user"
                  ? gt("View earlier message {number}", { number: index + 1 })
                  : gt("View earlier reply {number}", { number: index + 1 })}
                <ArrowSquareOut size={12} aria-hidden="true" />
              </InlineButton>
            </li>
          ))}
        </ul>
      )}
      {details.hasOmissions && (
        <p>
          <T>Some context was omitted or is no longer available.</T>
        </p>
      )}
      {!details.summary && details.sources.length === 0 && !details.hasOmissions && (
        <p>
          <T>No earlier context was carried over.</T>
        </p>
      )}
    </>
  );
}
