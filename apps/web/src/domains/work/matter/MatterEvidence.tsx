import { useAtomValue } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useContext, useState } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useInboxSourceOpen } from "~/domains/work/inbox/sources/inboxSourceOpen";
import { SpaceStoreContext } from "~/space/spaceStore";
import { Button } from "~/ui/primitives/button";
import type { OpenMatter } from "./matterQueries";

type Evidence = OpenMatter["evidence"][number];

export function MatterEvidence({
  environmentId,
  evidence,
  canUnlink,
  busy,
  onUnlink,
}: {
  environmentId: EnvironmentId;
  evidence: OpenMatter["evidence"];
  canUnlink: boolean;
  busy: boolean;
  onUnlink: (item: Evidence) => void;
}) {
  const gt = useGT();
  const store = useContext(SpaceStoreContext);
  const generation = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const { openSource, invalidate } = useInboxSourceOpen(environmentId, generation);
  const [failed, setFailed] = useState(false);

  async function open(item: Extract<Evidence, { eventId: unknown }>) {
    if (!store.registry.isEnabled("observation")) {
      setFailed(true);
      return;
    }
    setFailed(false);
    const result = await openSource(
      {
        kind: "observation",
        subscriptionId: item.subscriptionId,
        eventId: item.eventId,
        sourceId: item.source.sourceId,
        sourceRevision: item.source.revision,
      },
      item.source,
      (resource) => store.registry.isEnabled("observation") && store.addViewToResources(resource),
    );
    if (result === false) setFailed(true);
  }

  return (
    <section>
      <h2>
        <T>Related activity</T>
      </h2>
      {evidence.map((item, index) => (
        <div
          key={JSON.stringify(item)}
          className="flex flex-wrap items-center justify-between gap-1 text-(--ex-text-muted) tabular-nums"
        >
          {"source" in item ? (
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void open(item)}
            >
              {gt("Original event {number}", { number: index + 1 })}
            </Button>
          ) : (
            <span>
              <T>Source unavailable</T>
            </span>
          )}
          {canUnlink && (
            <Button
              size="compact"
              variant="ghost-muted"
              aria-label={
                "source" in item
                  ? gt("Unlink event {number}", { number: index + 1 })
                  : gt("Unlink source {number}", { number: index + 1 })
              }
              disabled={busy}
              onClick={() => {
                invalidate();
                setFailed(false);
                onUnlink(item);
              }}
            >
              <T>Unlink</T>
            </Button>
          )}
        </div>
      ))}
      {failed && (
        <p role="alert">
          <T>Could not verify this event. Try again or refresh the matter.</T>
        </p>
      )}
    </section>
  );
}
