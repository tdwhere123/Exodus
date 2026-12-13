import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useRef, useState } from "react";
import { getExodusEnvironmentStreams } from "@exodus/client-runtime/protocol/projection";
import type { AtomCommand, AtomCommandResult } from "@exodus/client-runtime/transport/rpc";

import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { useAtomCommand } from "../../state/use-atom-command";
import { sendMessage, type controlRun, type SendTarget } from "./connectModel";

export const streams = getExodusEnvironmentStreams(connectionAtomRuntime);

interface Draft {
  readonly text: string;
  readonly recipient: BotId | null;
  readonly status: "idle" | "sending" | "unknown" | "rejected" | "controlError";
  readonly retry?: ReturnType<typeof sendMessage>;
}
const emptyDraft: Draft = { text: "", recipient: null, status: "idle" };

type DraftAction = SendTarget | (() => ReturnType<typeof controlRun>);
type DispatchFor<T> =
  T extends AtomCommand<infer W, infer A, infer E>
    ? (value: W) => Promise<AtomCommandResult<A, E>>
    : never;

// An event, not a render operation: own the lock and receipt until this dispatch settles.
async function submitDraft(
  pending: Set<string>,
  key: string,
  environmentId: EnvironmentId,
  draft: Draft,
  action: DraftAction,
  write: (next: Draft) => void,
  dispatch: DispatchFor<typeof streams.dispatchCommand>,
): Promise<void> {
  if (pending.has(key)) return;
  pending.add(key);
  const control = typeof action === "function";
  let send: Draft["retry"];
  const unconfirmed = (): Draft =>
    send
      ? { ...draft, retry: send, status: "unknown" }
      : { ...draft, status: control ? "controlError" : "rejected" };
  try {
    const input = control
      ? action()
      : (send = draft.retry ?? sendMessage(action, draft.text, uuidv4()));
    if (!input) return;
    write({ ...draft, status: "sending" });
    const result = await dispatch({ environmentId, input });
    if (result._tag === "Failure") {
      write(unconfirmed());
    } else if (result.value.outcome.kind !== "success") {
      write(
        control
          ? { ...draft, status: "controlError" }
          : { ...emptyDraft, text: draft.text, recipient: draft.recipient, status: "rejected" },
      );
    } else {
      write(control ? { ...draft, status: draft.retry ? "unknown" : "idle" } : emptyDraft);
    }
  } catch {
    write(unconfirmed());
  } finally {
    pending.delete(key);
  }
}

// UI state only, scoped to the phone screen. Keep drafts through a reconnect or contact switch;
// the durable conversation, active attempt and delivery status always come from the Host.
export function useConnectDrafts() {
  const dispatch = useAtomCommand(streams.dispatchCommand, { reportFailure: false });
  const [entries, setEntries] = useState<ReadonlyMap<string, Draft>>(new Map());
  const inFlight = useRef(new Set<string>());
  return (environmentId: EnvironmentId, contact: string) => {
    const key = JSON.stringify([environmentId, contact]);
    const draft = entries.get(key) ?? emptyDraft;
    const write = (next: Draft) => {
      setEntries((current) => new Map(current).set(key, next));
    };
    const submit = (action: DraftAction) =>
      submitDraft(inFlight.current, key, environmentId, draft, action, write, dispatch);
    return {
      draft,
      submit,
      edit: (text: string, recipient?: BotId | null) => {
        if (draft.retry || inFlight.current.has(key)) return;
        const nextRecipient = recipient === undefined ? draft.recipient : recipient;
        write({ ...emptyDraft, text, recipient: nextRecipient });
      },
    };
  };
}
