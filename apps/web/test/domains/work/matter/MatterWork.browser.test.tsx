import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { BotId, EntityVersion, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { MatterDelegation, type Delegation } from "~/domains/work/matter/MatterDelegation";
import type { OpenMatter } from "~/domains/work/matter/matterQueries";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import { render } from "../../../render";

vi.mock(import("~/environments/exodus"), { spy: true });

const environmentId = EnvironmentId.make("local");
const botId = BotId.make("mira");
const matterId = "private";
const matter: OpenMatter = {
  kind: "open",
  canRequestWork: true,
  card: {
    matterId,
    title: "Private title",
    version: 3,
    status: "active",
    updatedAt: "2026-12-16",
    questions: [],
    outputs: [],
  },
  text: {
    title: "Private title",
    goal: "Private goal",
    decisions: "",
    progress: "",
    next: "",
    questions: [],
  },
  sources: [],
  evidence: [],
  discussions: [],
  shares: [],
};

function setup() {
  vi.mocked(useExodusDomainProjection).mockReturnValue({
    status: "ready",
    error: null,
    state: {
      ...emptyDomainProjectionState,
      bots: {
        [botId]: {
          botId,
          name: "Mira",
          avatar: null,
          identityColor: "default",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: false,
          version: EntityVersion.make(1),
          createdAt: "2026-12-16",
          updatedAt: "2026-12-16",
        },
      },
    },
  });
  const dispatch = vi.fn();
  vi.mocked(useExodusDispatchCommand).mockReturnValue(dispatch);
  return dispatch;
}

function Compose({ current = matter }: { current?: OpenMatter }) {
  const [state, setState] = useState<Delegation | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MatterDelegation
        environmentId={environmentId}
        matter={current}
        state={state}
        onChange={setState}
        busy={busy}
        onBusy={setBusy}
        refresh={vi.fn()}
      />
    </GTProvider>
  );
}

it("sends only handwritten text to the selected Bot and replays the identical unknown request", async () => {
  const dispatch = setup().mockRejectedValue(new Error("lost receipt"));
  await using screen = await render(<Compose />, { router: false });
  await screen.getByRole("button", { name: "Ask a Bot in Main" }).click();
  const message = screen.getByRole("textbox");
  await expect.element(message).toHaveValue("");
  await message.fill("Check the measurements");
  await expect.element(screen.getByRole("button", { name: "Send to Main" })).toBeDisabled();
  await screen.getByRole("button", { name: "Mira" }).click();
  await screen.getByRole("button", { name: "Send to Main" }).click();
  await expect.element(message).toBeDisabled();
  expect(dispatch.mock.calls[0]?.[0]).toBe(environmentId);
  const envelope = dispatch.mock.calls[0]?.[1];
  expect(envelope.command).toBe("main.send");
  expect(envelope.payload).toEqual({
    botId,
    text: "Check the measurements",
    matterWork: { matterId, expectedVersion: 3 },
  });
  await screen.getByRole("button", { name: "Replay request" }).click();
  expect(dispatch.mock.calls[1]?.[1]).toBe(envelope);
});

it("requires confirmation after conflict and lets the owner discard the retained draft", async () => {
  const dispatch = setup().mockImplementation(async (_, envelope) => ({
    _tag: "Success",
    value: {
      command: "main.send",
      requestId: envelope.requestId,
      outcome: { kind: "error", error: { _tag: "version_conflict" } },
    },
  }));
  await using screen = await render(<Compose current={{ ...matter, canRequestWork: false }} />, {
    router: false,
  });
  expect(screen.container.textContent).toBe("");
  await screen.rerender(<Compose />);
  await screen.getByRole("button", { name: "Ask a Bot in Main" }).click();
  await screen.getByRole("button", { name: "Mira" }).click();
  await screen.getByRole("textbox").fill("Check the measurements");
  await screen.getByRole("button", { name: "Send to Main" }).click();
  const confirm = screen.getByRole("button", { name: /Confirm the latest version/ });
  await expect.element(confirm).toBeDisabled();
  await screen.rerender(<Compose current={{ ...matter, card: { ...matter.card, version: 4 } }} />);
  await expect.element(screen.getByRole("textbox")).toHaveValue("Check the measurements");
  await confirm.click();
  await expect.element(screen.getByRole("button", { name: "Send to Main" })).toBeEnabled();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(dispatch).toHaveBeenCalledTimes(1);
});
