import { selectActiveBots } from "@exodus/client-runtime/bot";
import { makeMainSendEnvelope, selectMainSendTarget } from "@exodus/client-runtime/conversation";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useRef } from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";
import type { OpenMatter } from "./matterQueries";

type Envelope = ReturnType<typeof makeMainSendEnvelope>;
export type Delegation =
  | { status: "accepted" }
  | {
      status: "draft" | "rejected" | "conflict";
      pointerVersion: number | null;
      version: number;
      botId: BotId | null;
      text: string;
    }
  | {
      status: "sending" | "unknown";
      version: number;
      botId: BotId;
      text: string;
      envelope: Envelope;
    };

async function dispatchMessage(
  dispatch: ReturnType<typeof useExodusDispatchCommand>,
  environmentId: EnvironmentId,
  envelope: Envelope,
  botId: BotId,
): Promise<"accepted" | "conflict" | "rejected" | "unknown"> {
  try {
    const reply = await dispatch(environmentId, envelope);
    if (
      reply._tag !== "Success" ||
      reply.value.command !== "main.send" ||
      reply.value.requestId !== envelope.requestId
    )
      return "unknown";
    const { outcome } = reply.value;
    if (outcome.kind === "success") return outcome.value.botId === botId ? "accepted" : "unknown";
    if (outcome.error._tag === "internal_fault") return "unknown";
    return outcome.error._tag === "version_conflict" ? "conflict" : "rejected";
  } catch {
    return "unknown";
  }
}

export function MatterDelegation({
  environmentId,
  matter,
  state,
  onChange,
  busy,
  onBusy,
  refresh,
}: {
  environmentId: EnvironmentId;
  matter: OpenMatter;
  state: Delegation | null;
  onChange: (next: Delegation | null) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  refresh: () => void;
}) {
  const gt = useGT();
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const projection = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "currentBindings",
  ]);
  const sending = useRef(false);
  const { version, matterId } = matter.card;
  const eligible = matter.canRequestWork === true;
  if (!state || state.status === "accepted")
    return (
      <>
        {state && (
          <p role="status">
            <T>Main accepted the message. Check the conversation for a reply.</T>
          </p>
        )}
        {eligible && (
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={busy}
            onClick={() =>
              onChange({ status: "draft", version, botId: null, pointerVersion: null, text: "" })
            }
          >
            <T>Ask a Bot in Main</T>
          </Button>
        )}
      </>
    );
  const bots =
    projection.status === "ready"
      ? selectActiveBots(projection.state).filter((bot) => !bot.deletionBarrierAt)
      : [];
  const { botId, text } = state;
  const selected = bots.find((bot) => bot.botId === botId);
  const locked = "envelope" in state;
  const pointerVersion = selected
    ? selectMainSendTarget(projection.state, selected.botId).expectedVersion
    : null;
  const pointerChanged = !locked && state.pointerVersion !== pointerVersion;
  const changed =
    !locked && (state.version !== version || state.status === "conflict" || pointerChanged);
  const canSend = eligible && selected && text.trim() && !changed && !busy;
  const send = async () => {
    if (!canSend || !botId || sending.current || state.status === "sending") return;
    const envelope = locked
      ? state.envelope
      : makeMainSendEnvelope({
          requestId: newExodusRequestId(),
          botId,
          expectedVersion: state.pointerVersion,
          text,
          matterWork: { matterId, expectedVersion: version },
        });
    const request = { envelope, botId, text, version: state.version };
    sending.current = true;
    onBusy(true);
    onChange({ ...request, status: "sending" });
    const status = await dispatchMessage(dispatch, environmentId, envelope, botId);
    sending.current = false;
    onBusy(false);
    if (status === "accepted") onChange({ status });
    else if (status === "unknown") onChange({ ...request, status });
    else {
      onChange({
        botId,
        text,
        pointerVersion: envelope.expectedVersion ?? null,
        version: state.version,
        status,
      });
      refresh();
    }
  };
  return (
    <section data-slot="matter-brief">
      <small>
        <T>
          Only your message goes to Main. Only the first local delegation from this message can be
          linked to this matter. This grants no access, does not change the working location and
          does not guarantee work will start.
        </T>
      </small>
      {matter.card.outputs.length > 0 && (
        <small>
          <T>
            Linked document versions are fixed when you send. Send a new request after edits. The
            Bot does not receive the documents.
          </T>
        </small>
      )}
      <div data-slot="matter-portraits">
        {bots.map((bot) => (
          <button
            key={bot.botId}
            type="button"
            disabled={busy || locked}
            aria-pressed={botId === bot.botId}
            onClick={() => {
              if (locked) return;
              onChange({
                ...state,
                botId: bot.botId,
                pointerVersion: selectMainSendTarget(projection.state, bot.botId).expectedVersion,
              });
            }}
          >
            <NeighborAvatar decorative name={bot.name} avatar={bot.avatar} size={36} />
            <span>{bot.name}</span>
          </button>
        ))}
      </div>
      {!bots.length && <small>{gt("No companions available.")}</small>}
      <label>
        {selected ? gt("Message to {name} in Main", { name: selected.name }) : gt("Main message")}
        <Textarea
          rows={3}
          disabled={busy || locked}
          value={text}
          onChange={(event) => onChange({ ...state, text: event.target.value })}
        />
      </label>
      {state.status === "unknown" && (
        <p role="alert">
          <T>Delivery unknown. Replay the same request to check. Closing cannot undo a send.</T>
        </p>
      )}
      {state.status === "rejected" && (
        <p role="alert">
          <T>Main rejected the message. Check the Bot and the matter before sending again.</T>
        </p>
      )}
      {!eligible ? (
        <p role="status">
          <T>You can no longer request work on this matter.</T>
        </p>
      ) : changed ? (
        <Button
          size="compact"
          disabled={busy || !selected || (state.version === version && !pointerChanged)}
          onClick={() => onChange({ status: "draft", botId, text, version, pointerVersion })}
        >
          {pointerChanged ? (
            <T>Conversation segment changed elsewhere. Refresh and try again.</T>
          ) : (
            <T>Matter changed. Confirm the latest version</T>
          )}
        </Button>
      ) : (
        <Button size="compact" disabled={!canSend} onClick={() => void send()}>
          {state.status === "sending"
            ? gt("Sending…")
            : locked
              ? gt("Replay request")
              : gt("Send to Main")}
        </Button>
      )}
      <Button size="compact" variant="ghost-muted" disabled={busy} onClick={() => onChange(null)}>
        {locked ? gt("Close") : gt("Cancel")}
      </Button>
    </section>
  );
}
