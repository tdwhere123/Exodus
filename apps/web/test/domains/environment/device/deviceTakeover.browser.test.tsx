import { DeviceHostId, DeviceId } from "@exodus/contracts/workspace";
import { GTProvider } from "gt-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../render";
import {
  deviceControlOffers,
  deviceControlPhase,
  type DeviceControlPhaseInput,
} from "~/domains/environment/device/deviceTakeover";
import { AiOperationTakeoverBar } from "~/domains/files/writer-status/FileWriterBanner";

const deviceId = DeviceId.make("device-1");
const hostId = DeviceHostId.make("host-1");
const selfId = "session-self";
const otherId = "session-other";

function TakeoverScreen({
  input,
  onRetry,
  onCancel,
}: {
  readonly input: DeviceControlPhaseInput;
  readonly onRetry: () => void;
  readonly onCancel: () => void;
}) {
  const phase = deviceControlPhase(input);
  const offers = deviceControlOffers(phase, input.requestPending);
  if (phase === "unknown") return null;
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <AiOperationTakeoverBar
        surface="device"
        phase={phase}
        {...(offers.take ? { onTake: onRetry } : {})}
        {...(offers.release ? { onRelease: onCancel } : {})}
        {...(offers.retryCleanup ? { onRetryCleanup: onRetry } : {})}
        {...(offers.cancelHandoff ? { onCancelHandoff: onCancel } : {})}
      />
    </GTProvider>
  );
}

function screenFor(
  input: DeviceControlPhaseInput,
  onRetry: () => void,
  onCancel: () => void,
): ReactNode {
  return <TakeoverScreen input={input} onRetry={onRetry} onCancel={onCancel} />;
}

it("keeps retry and cancel after the first launcher close leaves this user seated", async () => {
  const onRetry = vi.fn();
  const onCancel = vi.fn();
  const seated = {
    deviceId,
    hostId,
    controllerId: selfId,
    epoch: 1,
    handoff: "pending" as const,
  };
  const base = { snapshotKnown: true, selfSessionId: selfId };
  await using screen = await render(
    screenFor({ ...base, entry: null, requestPending: true }, onRetry, onCancel),
    { router: false },
  );

  await expect
    .element(screen.getByText("Waiting to confirm who can operate this device"))
    .toBeVisible();
  expect(screen.container.querySelector("button")).toBeNull();

  await screen.rerender(
    screenFor({ ...base, entry: seated, requestPending: false }, onRetry, onCancel),
  );
  const retry = screen.getByRole("button", { name: "Try closing the previous session again" });
  const cancel = screen.getByRole("button", { name: "Cancel takeover and hand back" });
  await expect.element(retry).toBeVisible();
  await expect.element(cancel).toBeVisible();
  expect(screen.container.querySelector('[data-phase="cleanup"]')).not.toBeNull();

  await userEvent.click(retry);
  expect(onRetry).toHaveBeenCalledOnce();

  await screen.rerender(
    screenFor(
      {
        ...base,
        entry: { deviceId, hostId, controllerId: selfId, epoch: 1 },
        requestPending: false,
      },
      onRetry,
      onCancel,
    ),
  );
  await expect.element(screen.getByRole("button", { name: "Hand back to AI" })).toBeVisible();
  expect(screen.container.querySelector('[data-phase="you"]')).not.toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Try closing the previous session again" }))
    .not.toBeInTheDocument();

  await screen.rerender(
    screenFor({ ...base, entry: seated, requestPending: false }, onRetry, onCancel),
  );
  await userEvent.click(screen.getByRole("button", { name: "Cancel takeover and hand back" }));
  expect(onCancel).toHaveBeenCalledOnce();

  await screen.rerender(
    screenFor(
      {
        ...base,
        entry: { deviceId, hostId, controllerId: null, epoch: 2 },
        requestPending: false,
      },
      onRetry,
      onCancel,
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: "Pause AI and take over" }))
    .toBeVisible();
  expect(screen.container.querySelector('[data-phase="agent"]')).not.toBeNull();

  await screen.rerender(
    screenFor(
      {
        snapshotKnown: true,
        selfSessionId: selfId,
        entry: { ...seated, controllerId: otherId },
        requestPending: false,
      },
      onRetry,
      onCancel,
    ),
  );
  await expect.element(screen.getByText("Another person can operate this device")).toBeVisible();
  expect(screen.container.querySelector("button")).toBeNull();
  expect(screen.container.querySelector('[data-phase="another"]')).not.toBeNull();
});
