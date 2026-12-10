import type { ComponentType } from "react";

import { registerShellViewLoaders, type SpaceShellViewLoaders } from "~/space/exodusViewManifests";
import type { ViewProps } from "~/space/viewRegistry";

const SHELL_VIEW_LOADERS: SpaceShellViewLoaders = {
  contacts: (): Promise<{ readonly default: ComponentType<ViewProps<"contacts">> }> =>
    import("../ConnectedContactsWorkspace").then((module) => ({
      default: module.ConnectedContactsWorkspace,
    })),
  conversation: (): Promise<{ readonly default: ComponentType<ViewProps<"conversation">> }> =>
    import("../ConnectedConversationWorkspace").then((module) => ({
      default: module.ConnectedConversationWorkspace,
    })),
};

export function registerDefaultShellViewLoaders(): void {
  registerShellViewLoaders(SHELL_VIEW_LOADERS);
}

registerDefaultShellViewLoaders();
