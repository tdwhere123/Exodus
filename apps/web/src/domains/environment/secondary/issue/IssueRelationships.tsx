import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ThreadIssueKey } from "@exodus/contracts/workspace";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import type { SpaceStore } from "~/space/spaceStore";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { issueEnvironment } from "~/environments/workspace/issues";
import { Button } from "~/ui/primitives/button";
import { WorkbenchQueryFeedback } from "../WorkbenchControls";

export function IssueRelationships({
  environmentId,
  reference,
  spaceStore,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: ThreadIssueKey;
  readonly spaceStore: Pick<SpaceStore, "openResourceInTemporaryLayer">;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [open, setOpen] = useState(false);
  const relationships = useEnvironmentQuery(
    open ? issueEnvironment.linkedThreads({ environmentId, input: reference }) : null,
    resolve,
  );
  const projection = useExodusDomainProjection(open ? environmentId : null, [
    "bindings",
    "conversations",
  ]);
  const links = relationships.isSuccess ? (relationships.data?.threads ?? []) : [];

  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer">
        <T>Linked work</T>
      </summary>
      <WorkbenchQueryFeedback query={relationships} />
      {relationships.isSuccess && links.length === 0 && (
        <p>
          <T>No linked work.</T>
        </p>
      )}
      <ul>
        {links.map((link) => {
          const binding = Object.values(projection.state.bindings).find(
            (entry) => entry.threadId === link.id,
          );
          const conversation = binding?.conversationId
            ? projection.state.conversations[binding.conversationId]
            : undefined;
          const label = link.title || gt("Untitled work");
          return (
            <li key={link.id}>
              {conversation ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    spaceStore.openResourceInTemporaryLayer({
                      kind: "conversation",
                      conversationId: conversation.conversationId,
                      presentation: "timeline",
                    })
                  }
                >
                  {label}
                </Button>
              ) : (
                <span>{label}</span>
              )}
              {link.archivedAt && (
                <span>
                  {" "}
                  · <T>Archived</T>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
