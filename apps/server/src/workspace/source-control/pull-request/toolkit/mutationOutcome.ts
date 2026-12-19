export function mutationOutcome(
  identity: { readonly number?: number; readonly url?: string },
  completedSteps: ReadonlyArray<string>,
  detail: string,
) {
  const pullRequest = {
    ...(identity.number === undefined ? {} : { number: identity.number }),
    ...(identity.url === undefined ? {} : { url: identity.url }),
  };
  const target =
    identity.url ?? (identity.number === undefined ? undefined : `PR #${identity.number}`);
  return {
    ...(target === undefined ? {} : { pullRequest }),
    completedSteps: [...completedSteps],
    detail: `${detail} Completed${target === undefined ? "" : ` on ${target}`}: ${completedSteps.join(", ")}.`,
  };
}
