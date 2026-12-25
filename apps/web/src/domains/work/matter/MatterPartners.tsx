import { selectAllBots } from "@exodus/client-runtime/bot";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterChange, MatterText } from "@exodus/contracts/work";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { useExodusDomainProjection } from "~/environments/exodus";
import { CaretDown, CaretRight, Check } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import type { OpenMatter } from "./matterQueries";

type PartnerAction =
  | { action: "share"; botId: BotId; text: MatterText }
  | { action: "revoke"; botId: BotId }
  | Pick<
      Extract<MatterChange, { action: "review" }>,
      "action" | "decision" | "botId" | "snapshotId"
    >;

interface Props {
  environmentId: EnvironmentId;
  matter: OpenMatter;
  revokedBotId: BotId | null;
  canEdit: boolean;
  busy: boolean;
  onChange: (action: PartnerAction) => void;
}

export function MatterPartners({
  environmentId,
  matter,
  revokedBotId,
  canEdit,
  busy,
  onChange,
}: Props) {
  const gt = useGT();
  const projection = useExodusDomainProjection(environmentId, ["bots"]);
  const [expanded, setExpanded] = useState(false);
  const [selected, select] = useState<BotId | null>(null);
  const shares = new Map(matter.shares.map((s) => [s.botId, s]));
  const nameOf = (id: BotId) => projection.state.bots[id]?.name ?? id;
  const pending = matter.shares.filter((s) => s.suggestion);
  const active =
    canEdit && projection.status === "ready"
      ? selectAllBots(projection.state)
          .filter((b) => b.lifecycle === "active" && !b.deletionBarrierAt)
          .map((b) => b.botId)
      : [];
  const ids = new Set([...pending.map((s) => s.botId), ...shares.keys(), ...active]);
  const current = selected ?? pending[0]?.botId ?? matter.shares[0]?.botId;
  const bot = current && projection.state.bots[current];
  const shared = current ? shares.get(current) : undefined;
  const suggestion = shared?.suggestion;
  const tooLong =
    !!suggestion?.progress &&
    matter.text.progress.length + (matter.text.progress ? 1 : 0) + suggestion.progress.length >
      8192;
  const ready = projection.status === "ready";
  return (
    <section data-slot="matter-partners">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? <CaretDown size={14} /> : <CaretRight size={14} />}
        {shares.size
          ? gt("Shared with {names}", { names: [...shares.keys()].map(nameOf).join(", ") })
          : gt("Only me")}
        {pending.length ? (
          <strong>{gt("Suggestions · {count}", { count: pending.length })}</strong>
        ) : !shares.size && canEdit ? (
          <span>{gt("Share with a companion")}</span>
        ) : (
          matter.shares
            .slice(0, 4)
            .map(({ botId }) => (
              <NeighborAvatar
                key={botId}
                decorative
                name={projection.state.bots[botId]?.name ?? botId}
                avatar={projection.state.bots[botId]?.avatar ?? null}
                size={24}
              />
            ))
        )}
      </button>
      {revokedBotId && !shares.has(revokedBotId) && (
        <p role="status" className="text-(length:--ex-text-caption) text-(--ex-text-muted)">
          {gt("Sharing stopped for {name}. Text already sent stays in the chat.", {
            name: nameOf(revokedBotId),
          })}
        </p>
      )}
      {expanded && (
        <>
          {ids.size > 0 && (
            <small>
              <T>Companions can suggest changes. You decide which updates to apply to the plan.</T>
            </small>
          )}
          {ids.size === 0 && (
            <small>
              {!canEdit
                ? gt("Only me")
                : ready
                  ? gt("No active companions.")
                  : gt("Companion list unavailable.")}
            </small>
          )}
          <div data-slot="matter-portraits">
            {[...ids].map((id) => {
              const person = projection.state.bots[id];
              const name = person?.name ?? id;
              return (
                <button
                  type="button"
                  key={id}
                  aria-pressed={current === id}
                  disabled={busy}
                  onClick={() => select(id)}
                >
                  <NeighborAvatar
                    decorative
                    name={name}
                    avatar={person?.avatar ?? null}
                    size={36}
                  />
                  <span>{name}</span>
                  {shares.get(id)?.suggestion ? (
                    <i aria-label={gt("Suggestion pending")} />
                  ) : (
                    shares.has(id) && <Check aria-label={gt("Shared")} size={12} />
                  )}
                </button>
              );
            })}
          </div>
          {current && (shared || active.includes(current)) && (
            <div key={current} data-slot="matter-brief">
              <strong>
                {bot?.name ?? current} · {shared ? gt("Current access") : gt("No current access")}
              </strong>
              {suggestion && shared ? (
                <>
                  {suggestion.progress && (
                    <>
                      <small>{gt("Add to progress")}</small>
                      <p>{suggestion.progress}</p>
                    </>
                  )}
                  {suggestion.next && (
                    <>
                      {matter.text.next && (
                        <>
                          <small>{gt("Current next step")}</small>
                          <p>{matter.text.next}</p>
                        </>
                      )}
                      <small>{gt("Suggested next step")}</small>
                      <p>{suggestion.next}</p>
                    </>
                  )}
                  {canEdit && (
                    <>
                      {tooLong && (
                        <p role="alert">
                          <T>Shorten the current progress before accepting.</T>
                        </p>
                      )}
                      <small>
                        <T>Accepting updates your matter only. The shared text stays the same.</T>
                      </small>
                      <footer>
                        <Button
                          size="compact"
                          variant="ghost-muted"
                          disabled={busy}
                          onClick={() =>
                            onChange({
                              action: "review",
                              decision: "dismiss",
                              botId: current,
                              snapshotId: shared.snapshotId,
                            })
                          }
                        >
                          <T>Dismiss</T>
                        </Button>
                        <Button
                          size="compact"
                          disabled={busy || tooLong}
                          onClick={() =>
                            onChange({
                              action: "review",
                              decision: "accept",
                              botId: current,
                              snapshotId: shared.snapshotId,
                            })
                          }
                        >
                          <T>Accept suggestion</T>
                        </Button>
                      </footer>
                    </>
                  )}
                </>
              ) : null}
              {shared && (
                <>
                  <details open={!suggestion}>
                    <summary>{gt("Shared text")}</summary>
                    <p>{brief(shared.text)}</p>
                  </details>
                  {canEdit && (
                    <>
                      <small>
                        <T>Stopping sharing leaves previously sent text in the chat.</T>
                      </small>
                      <Button
                        disabled={busy}
                        size="compact"
                        variant="ghost-muted"
                        onClick={() => onChange({ action: "revoke", botId: current })}
                      >
                        {suggestion
                          ? gt("Stop sharing and discard suggestion")
                          : gt("Stop sharing")}
                      </Button>
                    </>
                  )}
                </>
              )}
              {!suggestion && canEdit && active.includes(current) && (
                <ShareText
                  text={matter.text}
                  shared={!!shared}
                  busy={busy}
                  onShare={(text) => onChange({ action: "share", botId: current, text })}
                />
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function brief(text: MatterText) {
  return [text.title, text.goal, text.decisions, text.progress, text.next, ...text.questions]
    .filter(Boolean)
    .join("\n");
}

function ShareText({
  text,
  shared,
  busy,
  onShare,
}: {
  text: MatterText;
  shared: boolean;
  busy: boolean;
  onShare: (value: MatterText) => void;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(!shared);
  const [title, setTitle] = useState(text.title);
  const [goal, setGoal] = useState(text.goal);
  const [next, setNext] = useState(text.next);
  if (!editing)
    return (
      <Button size="compact" variant="ghost-muted" disabled={busy} onClick={() => setEditing(true)}>
        <T>Update shared text</T>
      </Button>
    );
  return (
    <>
      <small>
        <T>
          Only the text below is shared in your direct chat. Messages, files and future edits stay
          private.
        </T>
      </small>
      <Input
        aria-label={gt("Shared title")}
        value={title}
        maxLength={512}
        disabled={busy}
        onChange={(e) => setTitle(e.target.value)}
      />
      <Textarea
        aria-label={gt("Goal")}
        placeholder={gt("Goal")}
        value={goal}
        rows={2}
        disabled={busy}
        maxLength={8192}
        onChange={(e) => setGoal(e.target.value)}
      />
      <Textarea
        aria-label={gt("Next step")}
        placeholder={gt("Next step")}
        value={next}
        rows={1}
        disabled={busy}
        maxLength={8192}
        onChange={(e) => setNext(e.target.value)}
      />
      <footer>
        {shared && (
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => setEditing(false)}
          >
            <T>Cancel</T>
          </Button>
        )}
        <Button
          size="compact"
          disabled={busy || !title.trim()}
          onClick={() =>
            onShare({ title: title.trim(), goal, next, decisions: "", questions: [], progress: "" })
          }
        >
          {shared ? gt("Replace shared text") : gt("Share text")}
        </Button>
      </footer>
    </>
  );
}
