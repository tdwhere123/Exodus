/**
 * Mock adapter returning fixtures. No Runtime HTTP.
 * Snapshot + incremental sync projection is the ONLY server-data cache approach (§18.8).
 */
import {
  FIXTURE_SNAPSHOT,
  type MockMessage,
  type ServerSnapshot,
} from "../fixtures/snapshot";

let revision = FIXTURE_SNAPSHOT.revision;
let snapshot: ServerSnapshot = structuredClone(FIXTURE_SNAPSHOT);

/** Pending local sends (optimistic OK). Never optimistic approve/success. */
const pendingSends = new Map<string, MockMessage>();

export async function fetchSnapshot(): Promise<ServerSnapshot> {
  await delay(40);
  return {
    ...structuredClone(snapshot),
    revision,
  };
}

export async function fetchMessages(roomId: string): Promise<MockMessage[]> {
  await delay(30);
  const base = snapshot.messages.filter((m) => m.roomId === roomId);
  const pending = [...pendingSends.values()].filter((m) => m.roomId === roomId);
  return [...base, ...pending];
}

/**
 * Optimistic pending send only — UI may show “发送中”.
 * Does NOT mark approvals or work-items as succeeded.
 */
export async function enqueuePendingSend(
  roomId: string,
  body: string,
): Promise<{ clientId: string }> {
  const clientId = `pending-${Date.now()}`;
  pendingSends.set(clientId, {
    id: clientId,
    roomId,
    author: "user:local",
    body,
    status: "pending-send（乐观·假）",
  });
  await delay(20);
  return { clientId };
}

/** Simulated incremental patch application (projection). */
export async function applyIncrementalDemo(
  patch: Partial<Pick<ServerSnapshot, "presence">>,
): Promise<ServerSnapshot> {
  await delay(20);
  revision = `fixture-rev-${Date.now()}`;
  snapshot = {
    ...snapshot,
    ...patch,
    revision,
  };
  return fetchSnapshot();
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
