import type { TimelineHandoffDetails } from "@exodus/contracts/conversation";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { ArrowSquareOut } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

type LoadDetails = (signal: AbortSignal) => Promise<TimelineHandoffDetails | undefined>;
type SourceTarget = TimelineHandoffDetails["sources"][number];
type ViewState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "loaded"; readonly data: TimelineHandoffDetails | undefined };

export function ProjectHandoffDetails({
  load,
  onJump,
}: {
  readonly load: LoadDetails;
  readonly onJump: (source: SourceTarget) => void;
}) {
  const gt = useGT();
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<ViewState>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setView({ status: "loaded", data });
      },
      () => {
        if (!controller.signal.aborted) setView({ status: "error" });
      },
    );
    return () => controller.abort();
  }, [load, attempt]);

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
        <InlineButton
          tone="muted"
          onClick={() => {
            setView({ status: "loading" });
            setAttempt((value) => value + 1);
          }}
        >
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
