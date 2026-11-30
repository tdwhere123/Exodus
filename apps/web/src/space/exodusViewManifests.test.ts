import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { BotId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";
import { Robot, UsersThree } from "~/ui/icons";
import { EXODUS_VIEW_MANIFESTS } from "./exodusViewManifests";
import { defaultSpaceStore } from "./spaceStore";
import { createViewRegistry } from "./viewRegistry";

describe("EXODUS_VIEW_MANIFESTS", () => {
  it("declares contacts and bot-profile manifests with expected domains, containers, flags, and keys", () => {
    const registry = createViewRegistry(EXODUS_VIEW_MANIFESTS);

    const contacts = registry.get("contacts");
    expect(contacts).toBeDefined();
    expect(contacts?.domain).toBe("relations");
    expect(contacts?.containers).toEqual(["navigation"]);
    expect(contacts?.singleton).toBe(true);
    expect(contacts?.defaultEnabled).toBe(true);
    expect(contacts?.disableable).toBe(false);
    expect(contacts?.icon).toBe(UsersThree);
    expect(contacts?.title({ kind: "contacts" }, m)).toBe("Contacts");

    const contactsRef = { kind: "contacts" } as const;
    const expectedContactsKey = resourceRefIdentityKey(contactsRef);
    expect(contacts?.identityKey(contactsRef)).toBe(expectedContactsKey);
    expect(contacts?.persistenceKey(contactsRef)).toBe(expectedContactsKey);
    expect(contacts?.identityKey(contactsRef)).toBe(contacts?.persistenceKey(contactsRef));

    const botProfile = registry.get("bot-profile");
    expect(botProfile).toBeDefined();
    expect(botProfile?.domain).toBe("relations");
    expect(botProfile?.containers).toEqual(["resources", "activity"]);
    expect(botProfile?.singleton).toBe(false);
    expect(botProfile?.defaultEnabled).toBe(true);
    expect(botProfile?.disableable).toBe(false);
    expect(botProfile?.icon).toBe(Robot);

    const alphaRef = { kind: "bot-profile", botId: BotId.make("bot-alpha") } as const;
    const betaRef = { kind: "bot-profile", botId: BotId.make("bot-beta") } as const;
    expect(botProfile?.title(alphaRef, m)).toContain("bot-alpha");
    expect(botProfile?.identityKey(alphaRef)).toBe(resourceRefIdentityKey(alphaRef));
    expect(botProfile?.persistenceKey(alphaRef)).toBe(resourceRefIdentityKey(alphaRef));
    expect(botProfile?.identityKey(alphaRef)).toBe(botProfile?.persistenceKey(alphaRef));
    expect(botProfile?.identityKey(alphaRef)).not.toBe(botProfile?.identityKey(betaRef));
  });

  it("registers production view manifests on defaultSpaceStore", () => {
    expect(defaultSpaceStore.registry.get("contacts")).toBeDefined();
    expect(defaultSpaceStore.registry.get("bot-profile")).toBeDefined();
    expect(defaultSpaceStore.registry.isEnabled("contacts")).toBe(true);
    expect(defaultSpaceStore.registry.isEnabled("bot-profile")).toBe(true);
  });
});
