export interface SettingsWriteFeedback {
  readonly setSaving: () => void;
  readonly markSaved: () => void;
  readonly markError: (message: string) => void;
}

interface PreferenceWrite {
  readonly save: () => Promise<unknown>;
  readonly failureMessage: string;
}

/** A combined setting is saved only after all participating storage authorities acknowledge it. */
export async function settlePreferenceWrites(
  writes: readonly PreferenceWrite[],
  feedback: SettingsWriteFeedback,
  isLatest: () => boolean,
): Promise<void> {
  if (writes.length === 0) return;
  feedback.setSaving();
  const receipts = await Promise.allSettled(writes.map(({ save }) => Promise.resolve().then(save)));
  if (!isLatest()) return;
  const failed = receipts.findIndex((receipt) => receipt.status === "rejected");
  if (failed === -1) feedback.markSaved();
  else feedback.markError(writes[failed]!.failureMessage);
}
