import { useSyncExternalStore } from "react";
import {
  DeskPalettePicker,
  DeskTypography,
  SettingsFocusBoundary,
} from "~/domains/settings/SettingsSurface";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import type { SpaceStore } from "~/space/spaceStore";
import type { useSpecimenDirectory } from "../specimen/conversation/useSpecimenDirectory";
import { SceneSettings } from "../specimen/settings/SceneSettings";
import type { useSpecimenSettings } from "../specimen/settings/useSpecimenSettings";
import { useLabConversation } from "./LabComposer";
import type { LabRenderContext } from "./labExperiment";
import { ExtensionLibrary } from "./desk/ExtensionLibrary";
import { SettingsExample } from "../specimen/settings/SettingsExample";
import { pick } from "../specimen/i18n/localizedCopy";
import "./desk/deskSettings.css";

export default function LabSettings({
  context,
  store,
  fixtures,
  directory,
  section,
  onSelect,
  onClose,
  onInbox,
}: {
  readonly context: LabRenderContext;
  readonly store: SpaceStore;
  readonly fixtures: ReturnType<typeof useSpecimenSettings>;
  readonly directory: ReturnType<typeof useSpecimenDirectory>;
  readonly section: SettingsSectionId | "extensions";
  readonly onSelect: (section: SettingsSectionId) => void;
  readonly onClose: () => void;
  readonly onInbox: () => void;
}) {
  const { models, setEffortDisplay } = useLabConversation();
  const spaceSnapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <SettingsFocusBoundary onClose={onClose}>
      <SceneSettings
        extensionLibrary={
          !context.isReference
            ? {
                title: pick({ zh: "插件与技能", en: "Plugins & Skills" }, context.locale),
                initiallySelected: section === "extensions",
                content: (
                  <ExtensionLibrary
                    locale={context.locale}
                    fixtures={fixtures}
                    directory={directory}
                  />
                ),
              }
            : undefined
        }
        sectionExample={
          !context.isReference &&
          section !== "extensions" && <SettingsExample section={section} locale={context.locale} />
        }
        appearanceSlot={
          context.typography && context.deskPalette && !context.isReference ? (
            <>
              <DeskPalettePicker locale={context.locale} {...context.deskPalette} />
              <DeskTypography locale={context.locale} {...context.typography} />
            </>
          ) : undefined
        }
        onClose={onClose}
        context={{
          ...context,
          fixtures,
          directory,
          models,
          spaceStore: store,
          spaceSnapshot,
          initialSettingsSection: section === "extensions" ? "profile" : section,
          onOpenSettingsSection: onSelect,
          toggleInbox: onInbox,
          onEffortDisplayChange: setEffortDisplay,
        }}
      />
    </SettingsFocusBoundary>
  );
}
