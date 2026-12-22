import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import type { SpaceStore, SpaceStoreSnapshot } from "~/space/spaceStore";
import type { ExodusThemeId } from "~/ui/theme";
import type { SpecimenModelStore } from "./composer/modelCatalog";
import type { useSpecimenDirectory } from "./conversation/useSpecimenDirectory";
import type { SpecimenLocale } from "./i18n/localizedCopy";
import type { useSpecimenSettings } from "./settings/useSpecimenSettings";

/** Shared offline fixture context consumed by Design Lab settings and extensions. */
export interface SpecimenContext {
  readonly directory: ReturnType<typeof useSpecimenDirectory>;
  readonly locale: SpecimenLocale;
  readonly onLocaleChange: (locale: SpecimenLocale) => void;
  readonly theme: ExodusThemeId;
  readonly onThemeChange: (theme: ExodusThemeId) => void;
  readonly models: SpecimenModelStore;
  readonly onEffortDisplayChange: (mode: SpecimenModelStore["effortDisplay"]) => void;
  readonly initialSettingsSection: SettingsSectionId;
  readonly spaceStore: SpaceStore;
  readonly spaceSnapshot: SpaceStoreSnapshot;
  readonly toggleInbox: () => void;
  readonly fixtures: ReturnType<typeof useSpecimenSettings>;
  readonly onOpenSettingsSection: (sectionId: SettingsSectionId) => void;
}

/** Invoked model slugs for offline background Workers so each Worker badge renders its vendor mark. */
export const SPECIMEN_WORKER_MODELS: Readonly<Record<string, string>> = {
  sort: "anthropic/claude-sonnet-5-5",
  notes: "openai/gpt-6.2-astra",
  collect: "google/gemini-4-neon",
};
