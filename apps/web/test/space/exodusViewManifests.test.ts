import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { BotId, ConversationId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";
import { ChatCircle, GitBranch, Robot, TerminalWindow, UsersThree } from "~/ui/icons";
import { EXODUS_VIEW_MANIFESTS, registerShellViewLoaders } from "~/space/exodusViewManifests";
import { defaultSpaceStore } from "~/space/spaceStore";
import { createViewRegistry, describeResourceKind } from "~/space/viewRegistry";

describe("EXODUS_VIEW_MANIFESTS", () => {
  it("declares core, workbench, work, and optional secondary view manifests cleanly", () => {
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

    const botProfile = registry.get("bot-profile");
    expect(botProfile?.domain).toBe("relations");
    expect(botProfile?.containers).toEqual(["resources", "activity"]);
    expect(botProfile?.icon).toBe(Robot);

    const alphaRef = { kind: "bot-profile", botId: BotId.make("bot-alpha") } as const;
    const betaRef = { kind: "bot-profile", botId: BotId.make("bot-beta") } as const;
    expect(botProfile?.title(alphaRef, m)).toContain("bot-alpha");
    expect(botProfile?.identityKey(alphaRef)).not.toBe(botProfile?.identityKey(betaRef));

    const conversation = registry.get("conversation");
    expect(conversation?.domain).toBe("conversation");
    expect(conversation?.containers).toEqual(["activity", "resources"]);
    expect(registry.get("file")?.containers).toContain("activity");
    expect(conversation?.keepAlive).toBe(true);
    expect(conversation?.disableable).toBe(false);
    expect(conversation?.icon).toBe(ChatCircle);
    expect(
      conversation?.title(
        {
          kind: "conversation",
          conversationId: ConversationId.make("13c454ff-1ad5-0000-0000-000000000001"),
        },
        m,
      ),
    ).toBe("Conversation");

    const git = registry.get("git");
    expect(git?.domain).toBe("git");
    expect(git?.disableable).toBe(true);
    expect(git?.widthHint?.minPx).toBe(520);
    expect(git?.icon).toBe(GitBranch);

    const terminal = registry.get("terminal");
    expect(terminal?.domain).toBe("environment");
    expect(terminal?.keepAlive).toBe(true);
    expect(terminal?.disableable).toBe(true);
    expect(terminal?.icon).toBe(TerminalWindow);

    for (const kind of ["attention", "activity-feed", "background-work", "automation"] as const) {
      expect(registry.get(kind)?.domain).toBe("work");
      expect(registry.isEnabled(kind)).toBe(true);
    }

    for (const kind of ["pr", "issue"] as const) {
      expect(registry.get(kind)?.disableable).toBe(true);
      expect(registry.get(kind)?.defaultEnabled).toBe(true);
      expect(registry.isEnabled(kind)).toBe(true);
    }

    for (const kind of ["workflow", "device"] as const) {
      expect(registry.get(kind)?.disableable).toBe(true);
      expect(registry.get(kind)?.defaultEnabled).toBe(false);
      expect(registry.isEnabled(kind)).toBe(false);
    }
  });

  it("registers the complete production view inventory on defaultSpaceStore", () => {
    expect(EXODUS_VIEW_MANIFESTS.map((manifest) => manifest.kind).sort()).toEqual([
      "activity-feed",
      "artifact",
      "attention",
      "automation",
      "background-work",
      "bot-profile",
      "contacts",
      "conversation",
      "daily-files",
      "device",
      "diff",
      "file",
      "git",
      "issue",
      "matter",
      "observation",
      "pr",
      "preview",
      "terminal",
      "workflow",
    ]);
    for (const manifest of EXODUS_VIEW_MANIFESTS) {
      expect(defaultSpaceStore.registry.get(manifest.kind)).toBe(manifest);
    }
    expect(defaultSpaceStore.registry.isEnabled("contacts")).toBe(true);
    expect(defaultSpaceStore.registry.isEnabled("conversation")).toBe(true);
    expect(defaultSpaceStore.registry.isEnabled("git")).toBe(true);
    expect(defaultSpaceStore.registry.isEnabled("pr")).toBe(true);
    expect(defaultSpaceStore.registry.isEnabled("issue")).toBe(true);
    expect(defaultSpaceStore.registry.isEnabled("workflow")).toBe(false);
    expect(defaultSpaceStore.registry.isEnabled("device")).toBe(false);
    expect(defaultSpaceStore.registry.isEnabled("artifact")).toBe(true);
    expect(defaultSpaceStore.registry.isEnabled("observation")).toBe(true);
  });

  it("enables focus mode across workbench, work, and collaboration views and keeps icons unified", () => {
    const registry = createViewRegistry(EXODUS_VIEW_MANIFESTS);
    const focusKinds = [
      "file",
      "diff",
      "git",
      "terminal",
      "preview",
      "pr",
      "issue",
      "workflow",
      "activity-feed",
      "background-work",
      "automation",
      "attention",
    ] as const;

    for (const kind of focusKinds) {
      expect(registry.get(kind)?.containers).toContain("focus");
    }

    for (const manifest of EXODUS_VIEW_MANIFESTS) {
      expect(manifest.icon).toBe(describeResourceKind(manifest.kind).icon);
    }
  });

  it("loads shell-provided views through registerShellViewLoaders without importing shell from space", async () => {
    const registry = createViewRegistry(EXODUS_VIEW_MANIFESTS);
    const ContactsStub = () => null;
    const ConversationStub = () => null;

    await expect(registry.get("contacts")!.load()).rejects.toThrow(
      /Shell view loader "contacts" was requested before shell views were registered\./,
    );

    registerShellViewLoaders({
      contacts: async () => ({ default: ContactsStub }),
      conversation: async () => ({ default: ConversationStub }),
    });

    await expect(registry.get("contacts")!.load()).resolves.toEqual({ default: ContactsStub });
    await expect(registry.get("conversation")!.load()).resolves.toEqual({
      default: ConversationStub,
    });
  });
});
