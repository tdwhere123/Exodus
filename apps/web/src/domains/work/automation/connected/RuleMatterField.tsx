import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";
import { useState } from "react";
import { useEnvironmentScope } from "~/environments/access";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { MatterChoices } from "../../matter/MatterChoices";
import { useMatterRead } from "../../matter/matterQueries";

export function useRuleMatter(
  host: EnvironmentId | null,
  enabled: boolean,
  initialId: string | undefined,
) {
  const [id, choose] = useState<string | null>(initialId ?? null);
  const read = useEnvironmentScope(host, AuthOrchestrationReadScope);
  const query = useMatterRead(host, enabled && read ? { action: "list", history: false } : null);
  const choices =
    enabled && read && !query.error && !query.isPending && query.data?.kind === "list"
      ? query.data.items.filter((card) => card.status === "active" || card.status === "ongoing")
      : [];
  const includes = (target: string) => choices.some((card) => card.matterId === target);
  // A subscription receipt can arrive after the selected matter has been paused.
  const canAssign = useStableCallback(includes);
  return {
    id,
    choose,
    choices,
    canAssign,
    unavailable: enabled && id !== null && !includes(id),
    pending: query.isPending,
    failed: !read || !!query.error,
  };
}

export function RuleMatterField({
  matter,
  busy,
}: {
  matter: ReturnType<typeof useRuleMatter>;
  busy: boolean;
}) {
  return (
    <div>
      <MatterChoices
        choices={matter.choices}
        target={matter.id}
        busy={busy}
        onChoose={matter.choose}
        onClear={() => matter.choose(null)}
        placeholder={matter.unavailable ? <bdi>{matter.id}</bdi> : <T>No primary matter</T>}
      />
      {matter.pending ? (
        <p role="status">
          <T>Checking matters…</T>
        </p>
      ) : matter.failed ? (
        <p role="status">
          <T>Matters unavailable. You can still save independent work.</T>
        </p>
      ) : matter.unavailable ? (
        <p role="alert">
          <T>Choose an active matter or clear the selection.</T>
        </p>
      ) : null}
    </div>
  );
}
