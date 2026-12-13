import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useRef, useState } from "react";
import { getExodusEnvironmentStreams } from "@exodus/client-runtime/protocol/projection";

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
    const submit = async (action: SendTarget | (() => ReturnType<typeof controlRun>)) => {
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      const control = typeof action === "function";
      let send: Draft["retry"];
      try {
        const input = control
          ? action()
          : (send = draft.retry ?? sendMessage(action, draft.text, uuidv4()));
        if (!input) return;
        write({ ...draft, status: "sending" });
        const result = await dispatch({ environmentId, input });
        if (result._tag === "Failure") {
          write(
            send
              ? { ...draft, retry: send, status: "unknown" }
              : { ...draft, status: "controlError" },
          );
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
        write(
          send
            ? { ...draft, retry: send, status: "unknown" }
            : { ...draft, status: control ? "controlError" : "rejected" },
        );
      } finally {
        inFlight.current.delete(key);
      }
    };
    return {
      draft,
      submit,
      edit: (text: string, recipient = draft.recipient) => {
        if (!draft.retry && !inFlight.current.has(key)) write({ ...emptyDraft, text, recipient });
      },
    };
  };
}
