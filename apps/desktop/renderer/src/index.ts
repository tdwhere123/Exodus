import { ErrorCode, type ActorRef } from "@exodus/contracts";

/** Renderer shell: contracts only; no Node/Pi APIs. */
const actor: ActorRef = { kind: "user", id: "local" };

const root = document.getElementById("root");
if (root) {
  root.textContent = `Exodus desktop shell (${actor.kind}) · ${ErrorCode.VALIDATION}`;
}
