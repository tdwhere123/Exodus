import { expect, it, vi } from "vite-plus/test";

import { settlePreferenceWrites } from "~/domains/settings/connected/controllers/settingsWriteReceipt";

const feedback = () => ({ setSaving: vi.fn(), markSaved: vi.fn(), markError: vi.fn() });

it("waits for both the local persistence and host receipts", async () => {
  const ui = feedback();
  const device = Promise.withResolvers<void>();
  const host = Promise.withResolvers<void>();
  const settled = settlePreferenceWrites(
    [
      { save: () => device.promise, failureMessage: "device" },
      { save: () => host.promise, failureMessage: "host" },
    ],
    ui,
    () => true,
  );
  expect(ui.setSaving).toHaveBeenCalledOnce();
  device.resolve();
  await Promise.resolve();
  expect(ui.markSaved).not.toHaveBeenCalled();
  host.resolve();
  await settled;
  expect(ui.markSaved).toHaveBeenCalledOnce();
  expect(ui.markError).not.toHaveBeenCalled();
});

it("does not call a partial write saved and leaves the relevant error for retry", async () => {
  const ui = feedback();
  await settlePreferenceWrites(
    [
      {
        save: async () => {
          throw new Error("disk full");
        },
        failureMessage: "device",
      },
      { save: async () => {}, failureMessage: "host" },
    ],
    ui,
    () => true,
  );
  expect(ui.markError).toHaveBeenCalledExactlyOnceWith("device");
  expect(ui.markSaved).not.toHaveBeenCalled();
});

it("never overwrites the latest user action with an earlier response", async () => {
  const ui = feedback();
  const earlier = Promise.withResolvers<void>();
  let latest = true;
  const pending = settlePreferenceWrites(
    [{ save: () => earlier.promise, failureMessage: "old" }],
    ui,
    () => latest,
  );
  latest = false;
  earlier.reject(new Error("late"));
  await pending;
  expect(ui.markError).not.toHaveBeenCalled();
  expect(ui.markSaved).not.toHaveBeenCalled();
});
