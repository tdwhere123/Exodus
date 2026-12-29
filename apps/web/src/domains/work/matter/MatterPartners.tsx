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
import {
  MatterCollaboration,
  type CollaborationAction,
  type CollaborationDraft,
} from "./MatterCollaboration";
import type { OpenMatter } from "./matterQueries";

type PartnerAction =
  | CollaborationAction
  | { action: "share"; botId: BotId; text: MatterText }
  | { action: "revoke"; botId: BotId }
  | Pick<
      Extract<MatterChange, { action: "review" }>,
      "action" | "decision" | "botId" | "snapshotId"
    >;

type ShareDraft = Pick<MatterText, "title" | "goal" | "next"> & {
  version: number;
  shared: boolean;
};

function startDraft(matter: OpenMatter, shared: boolean): ShareDraft {
  const { title, goal, next } = matter.text;
  return { title, goal, next, version: matter.card.version, shared };
}

export interface PartnerSelection {
  collaboration?: CollaborationDraft;
  botId: BotId | null;
  draft: ShareDraft | null;
}

interface Props {
  onCorrect: () => void;
  selection: PartnerSelection | null;
  onSelect: (selection: PartnerSelection | null) => void;
  environmentId: EnvironmentId;
  matter: OpenMatter;
  revokedBotId: BotId | null;
  canEdit: boolean;
  busy: boolean;
  onChange: (action: PartnerAction) => void;
}

export function MatterPartners({
  selection,
  onCorrect,
  onSelect,
  environmentId,
  matter,
  revokedBotId,
  canEdit,
  busy,
  onChange,
}: Props) {
  const gt = useGT();
  const projection = useExodusDomainProjection(environmentId, ["bots"]);
  const expanded = selection !== null;
  const shares = new Map(matter.shares.map((s) => [s.botId, s]));
  const grants = new Map(matter.collaborations?.map((g) => [g.botId, g]));
  const changes = matter.collaborationChanges;
  const [expandedChange, setExpandedChange] = useState<string | null>(null);
  const nameOf = (id: BotId) => projection.state.bots[id]?.name ?? id;
  const pending = matter.shares.filter((s) => s.suggestion);
  const active =
    canEdit && projection.status === "ready"
      ? selectAllBots(projection.state)
          .filter((b) => b.lifecycle === "active" && !b.deletionBarrierAt)
          .map((b) => b.botId)
      : [];
  const ids = new Set([
    ...pending.map((s) => s.botId),
    ...grants.keys(),
    ...shares.keys(),
    ...active,
  ]);
  const current = selection?.botId ?? pending[0]?.botId ?? matter.shares[0]?.botId;
  const bot = current && projection.state.bots[current];
  const shared = current ? shares.get(current) : undefined;
  const grant = current ? grants.get(current) : undefined;
  const ongoing = matter.card.status === "active" || matter.card.status === "ongoing";
  const suggestion = shared?.suggestion;
  const tooLong =
    !!suggestion?.progress &&
    matter.text.progress.length + (matter.text.progress ? 1 : 0) + suggestion.progress.length >
      8192;
  const ready = projection.status === "ready";
  return (
    <section data-slot="matter-partners">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => onSelect(expanded ? null : { botId: current ?? null, draft: null })}
      >
        {expanded ? <CaretDown size={14} /> : <CaretRight size={14} />}
        {shares.size > 0 && (
          <span>
            {gt("Shared with {names}", { names: [...shares.keys()].map(nameOf).join(", ") })}
          </span>
        )}
        {grants.size > 0 && (
          <span>
            {gt("Collaborating with {names}", {
              names: [...grants.keys()].map(nameOf).join(", "),
            })}
          </span>
        )}
        {!shares.size && !grants.size && gt("Only me")}
        {pending.length ? (
          <strong>{gt("Suggestions · {count}", { count: pending.length })}</strong>
        ) : !shares.size && !grants.size && canEdit ? (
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
      {changes && changes.length > 0 && (
        <details>
          <summary>{gt("Collaboration history")}</summary>
          {changes.map((entry) => (
            <details
              key={entry.changeId}
              open={expandedChange === entry.changeId}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                setExpandedChange((id) =>
                  open ? entry.changeId : id === entry.changeId ? null : id,
                );
              }}
            >
              <summary>
                {gt("{name} · v{base} → v{revision}", {
                  name: nameOf(entry.botId),
                  base: entry.basedOnVersion,
                  revision: entry.version,
                })}
                {" · "}
                {[
                  entry.progress !== null && gt("Progress"),
                  entry.next !== null && gt("Next step"),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </summary>
              {expandedChange === entry.changeId && (
                <>
                  {entry.progress !== null && (
                    <>
                      <small>{gt("Previous progress")}</small>
                      <p>{entry.beforeProgress || "—"}</p>
                      <small>{gt("Added progress")}</small>
                      <p>{entry.progress}</p>
                    </>
                  )}
                  {entry.next !== null && (
                    <>
                      <small>{gt("Previous next step")}</small>
                      <p>{entry.beforeNext || "—"}</p>
                      <small>{gt("New next step")}</small>
                      <p>{entry.next || "—"}</p>
                    </>
                  )}
                  {canEdit && (
                    <Button size="compact" disabled={busy} onClick={onCorrect}>
                      {gt("Correct current matter")}
                    </Button>
                  )}
                </>
              )}
            </details>
          ))}
        </details>
      )}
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
              <T>One-time sharing sends a snapshot. You decide which updates to accept.</T>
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
                  onClick={() => {
                    if (current === id) return;
                    onSelect({
                      botId: id,
                      draft: shares.has(id) ? null : startDraft(matter, false),
                    });
                  }}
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
                    (shares.has(id) || grants.has(id)) && (
                      <Check aria-label={gt("Shared")} size={12} />
                    )
                  )}
                </button>
              );
            })}
          </div>
          {current && (shared || grant || active.includes(current)) && (
            <div key={current} data-slot="matter-brief">
              <strong>
                {bot?.name ?? current} ·{" "}
                {shared || grant ? gt("Current access") : gt("No current access")}
              </strong>
              {canEdit && (grant || (ongoing && active.includes(current))) && (
                <MatterCollaboration
                  key={JSON.stringify([matter.card.version, grant?.collaborationId])}
                  botId={current}
                  grant={grant}
                  version={matter.card.version}
                  draft={selection.collaboration}
                  onDraft={(collaboration) => onSelect({ ...selection, collaboration })}
                  editable={ongoing && active.includes(current)}
                  busy={busy}
                  onChange={onChange}
                />
              )}
              <strong>{gt("One-time sharing")}</strong>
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
                        <T>Accepting updates the matter. The snapshot stays the same.</T>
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
                  matter={matter}
                  draft={selection.draft}
                  onDraft={(draft) => onSelect({ ...selection, botId: current, draft })}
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
  matter,
  draft,
  onDraft,
  shared,
  busy,
  onShare,
}: {
  matter: OpenMatter;
  draft: ShareDraft | null;
  onDraft: (draft: ShareDraft | null) => void;
  shared: boolean;
  busy: boolean;
  onShare: (value: MatterText) => void;
}) {
  const gt = useGT();
  if (!draft)
    return (
      <Button
        size="compact"
        variant="ghost-muted"
        disabled={busy}
        onClick={() => onDraft(startDraft(matter, shared))}
      >
        <T>Update shared text</T>
      </Button>
    );
  const { title, goal, next } = draft;
  const version = matter.card.version;
  const conflict = draft.version !== version;
  return (
    <>
      <small>
        <T>
          Only the text below goes into this snapshot. Future edits require separate collaboration
          access.
        </T>
      </small>
      <Input
        aria-label={gt("Shared title")}
        value={title}
        maxLength={512}
        disabled={busy}
        onChange={(e) => onDraft({ ...draft, title: e.target.value })}
      />
      <Textarea
        aria-label={gt("Goal")}
        placeholder={gt("Goal")}
        value={goal}
        rows={2}
        disabled={busy}
        maxLength={8192}
        onChange={(e) => onDraft({ ...draft, goal: e.target.value })}
      />
      <Textarea
        aria-label={gt("Next step")}
        placeholder={gt("Next step")}
        value={next}
        rows={1}
        disabled={busy}
        maxLength={8192}
        onChange={(e) => onDraft({ ...draft, next: e.target.value })}
      />
      {conflict && (
        <p role="alert">
          <T>This matter changed. Review the shared text before sending.</T>
          <Button size="compact" disabled={busy} onClick={() => onDraft({ ...draft, version })}>
            <T>Use latest version</T>
          </Button>
        </p>
      )}
      <footer>
        {shared && (
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => onDraft(null)}
          >
            <T>Cancel</T>
          </Button>
        )}
        <Button
          size="compact"
          disabled={busy || conflict || !title.trim()}
          onClick={() =>
            onShare({
              title: title.trim(),
              goal,
              next,
              decisions: "",
              questions: [],
              progress: "",
            })
          }
        >
          {shared ? gt("Replace shared text") : gt("Share text")}
        </Button>
      </footer>
    </>
  );
}
