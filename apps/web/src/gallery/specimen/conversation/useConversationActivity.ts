import { useRef, useState } from "react";
import type { RoomDelivery } from "~/domains/conversation/room/roomTypes";

export interface Turn {
  id: string;
  role: "user" | "assistant";
  text: string;
  parentId: string | null;
  branchId: string;
  citation?: string;
  references?: readonly string[];
  recipients?: readonly string[];
}
type WorkerDecision = "approved" | "denied" | "cancelled" | undefined;

export function useConversationActivity() {
  const sequence = useRef(0);
  const [worker, setWorker] = useState<string | null>(null);
  const [branches, setBranches] = useState<Record<string, string>>({});
  const [turns, setTurns] = useState<Record<string, Turn[]>>({});
  const [references, setReferences] = useState<Record<string, string[]>>({});
  const [overrides, setOverrides] = useState<Record<string, { id: string; answer: string }[]>>({});
  const [approval, setApproval] = useState<Record<string, WorkerDecision>>({});
  const [recipients, setRecipients] = useState<Record<string, string[]>>({});
  const [deliveries, setDeliveries] = useState<Record<string, RoomDelivery["status"]>>({});
  const [forkModel, setForkModel] = useState("openai/gpt-6.2-astra");
  function reference(key: string, label: string) {
    setReferences((prev) => ({ ...prev, [key]: [...new Set([...(prev[key] ?? []), label])] }));
  }
  function append(key: string, turn: Omit<Turn, "id">) {
    const id = String(++sequence.current);
    setTurns((prev) => ({ ...prev, [key]: [...(prev[key] ?? []), { ...turn, id }] }));
    return id;
  }
  return {
    worker,
    setWorker,
    turns,
    append,
    branches,
    setBranch: (id: string, branch: string) => setBranches((prev) => ({ ...prev, [id]: branch })),
    forkModel,
    setForkModel,
    references,
    reference,
    removeReference: (key: string, label: string) =>
      setReferences((prev) => ({
        ...prev,
        [key]: (prev[key] ?? []).filter((ref) => ref !== label),
      })),
    overrides,
    override: (key: string, answer: string) => {
      const id = String(++sequence.current);
      setOverrides((prev) => ({ ...prev, [key]: [...(prev[key] ?? []), { id, answer }] }));
    },
    approval,
    decide: (key: string, decision: WorkerDecision) =>
      setApproval((prev) => ({ ...prev, [key]: decision })),
    recipients,
    toggleRecipient: (key: string, id: string) =>
      setRecipients((prev) => {
        const list = prev[key] ?? [];
        return { ...prev, [key]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] };
      }),
    deliveries,
    setDelivery: (key: string, status: RoomDelivery["status"]) =>
      setDeliveries((prev) => ({ ...prev, [key]: status })),
  };
}
