import {
  Archive,
  Bell,
  Clock,
  Cpu,
  DeviceMobile,
  FolderSimple,
  type Icon,
  Keyboard,
  Layout,
  Palette,
  SlidersHorizontal,
  TrendUp,
  UserCircle,
  Wrench,
} from "~/ui/icons";
import type { SettingsSectionId } from "./settingsNavigation";

export const SETTINGS_SECTION_ICONS = {
  general: SlidersHorizontal,
  profile: UserCircle,
  account: UserCircle,
  appearance: Palette,
  shortcuts: Keyboard,
  models: Cpu,
  projects: FolderSimple,
  automations: Clock,
  observation: Bell,
  spaces: Layout,
  usage: TrendUp,
  devices: DeviceMobile,
  diagnostics: Wrench,
  backup: Archive,
} satisfies Record<SettingsSectionId, Icon>;
