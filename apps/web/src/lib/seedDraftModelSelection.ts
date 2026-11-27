import type { ScopedProjectRef } from "@exodus/contracts/host";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@exodus/shared/usageLimits";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { coercePiRuntimeModelSelection, filterPiRuntimeProviders } from "../piRuntime";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";

/** Gives a draft that moved project or machine the model a new thread there would start with. */
export function seedDraftModelSelection(draftId: DraftId, projectRef: ScopedProjectRef): void {
  const store = useComposerDraftStore.getState();
  if (hasExplicitComposerModelSelection(store.getComposerDraft(draftId))) return;
  store.applyStickyState(draftId);
  const project = readProject(projectRef);
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  const providers = filterPiRuntimeProviders(
    readEnvironmentProviders(projectRef.environmentId) ?? [],
  );
  const defaultSelection = coercePiRuntimeModelSelection(
    providers,
    settings
      ? resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).settings
          .defaultModelSelection
      : (project?.defaultModelSelection ?? null),
  );
  const resolution = resolveNewThreadModelSelection({
    defaultSelection:
      defaultSelection ??
      (useComposerDraftStore.getState().stickyActiveProvider !== null || !settings
        ? null
        : resolveProjectDefaultProviderModelSelection(providers, settings, projectRef.projectId)),
    fallbackSelection: coercePiRuntimeModelSelection(
      providers,
      settings?.fallbackModelSelection ?? null,
    ),
    providers,
    ...(settings ? { settings } : {}),
    projectId: projectRef.projectId,
    now: Date.now(),
  });
  const selection = resolution.fallback ? resolution.selection : defaultSelection;
  if (selection) store.setModelSelection(draftId, selection, { replaceOptions: true });
}
