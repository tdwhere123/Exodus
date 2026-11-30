import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { msg } from "gt-react";

import { Robot, UsersThree } from "~/ui/icons";
import { defineViewManifest, describeResourceTitle, type AnyViewManifest } from "./viewRegistry";

export const EXODUS_VIEW_MANIFESTS: readonly AnyViewManifest[] = [
  defineViewManifest({
    kind: "contacts",
    domain: "relations",
    title: (_, translate) => translate(msg("Contacts")),
    icon: UsersThree,
    containers: ["navigation"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    singleton: true,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/relations/contacts/ContactsView"),
  }),
  defineViewManifest({
    kind: "bot-profile",
    domain: "relations",
    title: (ref, translate) => describeResourceTitle(ref, translate),
    icon: Robot,
    containers: ["resources", "activity"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    singleton: false,
    defaultEnabled: true,
    disableable: false,
    load: () => import("~/domains/relations/companion/BotCompanionView"),
  }),
];
