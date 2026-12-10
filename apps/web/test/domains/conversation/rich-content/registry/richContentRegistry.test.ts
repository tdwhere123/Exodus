import { RICH_UI_COMPONENT_KINDS } from "@exodus/contracts/content";
import { BotId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { describe, expect, it, vi } from "vite-plus/test";

import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import {
  L1_RICH_CARD_KINDS,
  createRichContentRegistry,
  type ApprovalCardL1,
} from "~/domains/conversation/rich-content/registry/richContentRegistry";

const BOT_PROFILE_RESOURCE: ResourceRef = {
  kind: "bot-profile",
  botId: BotId.make("bot-lin"),
};

describe("richContentRegistry", () => {
  it("fills only missing built-ins and restores each canonical channel after a replacement is disposed", () => {
    const registry = createRichContentRegistry();
    const first = { kind: "table", interactionChannel: "local" } as const;
    const second = { ...first } as const;
    const releaseFirst = registry.registerL2Component(first);
    registerDefaultRichContent(registry);
    expect(registry.getL2Component("table")).toBe(first);
    const releaseSecond = registry.registerL2Component(second);
    releaseFirst();
    registerDefaultRichContent(registry);
    expect(registry.getL2Component("table")).toBe(second);
    releaseSecond();
    expect(registry.getL2Component("table")).toBeUndefined();
    registerDefaultRichContent(registry);
    expect(registry.getL2Component("table")).not.toBe(first);
    expect(registry.getL2Component("table")).not.toBe(second);
    expect(registry.listL2Kinds().toSorted()).toEqual([...RICH_UI_COMPONENT_KINDS].sort());
    const expectedChannel: Record<
      (typeof RICH_UI_COMPONENT_KINDS)[number],
      "readonly" | "local" | "server"
    > = {
      stack: "readonly",
      grid: "readonly",
      card: "readonly",
      tabs: "local",
      divider: "readonly",
      text: "readonly",
      badge: "readonly",
      metric: "readonly",
      table: "local",
      chart: "readonly",
      steps: "readonly",
      excerpt: "local",
      artifact: "local",
      field: "local",
      choice: "local",
      button: "server",
    };
    for (const kind of RICH_UI_COMPONENT_KINDS) {
      expect(registry.getL2Component(kind)?.interactionChannel).toBe(expectedChannel[kind]);
    }
  });

  it("registers and resolves all canonical L1 deterministic card kinds and custom extensible cards", () => {
    const registry = createRichContentRegistry({ l3: null });

    for (const kind of L1_RICH_CARD_KINDS) {
      registry.registerL1Card({
        kind,
        render: ({ card }) => `${kind}:${String((card as { readonly kind: string }).kind)}`,
      });
    }

    expect(registry.listL1Kinds()).toEqual([...L1_RICH_CARD_KINDS]);

    const approvalPayload: ApprovalCardL1 = {
      kind: "approval",
      requestId: "req-1",
      scope: "workspace.write",
      title: "Approve edit",
    };
    const resolved = registry.resolveL1Card(approvalPayload);
    expect(resolved.status).toBe("ready");
    if (resolved.status === "ready") {
      expect(resolved.layer).toBe("system");
      expect(resolved.kind).toBe("approval");
      expect(resolved.render({ card: approvalPayload, context: {} })).toBe("approval:approval");
    }

    const unregisterCustom = registry.registerL1Card<{
      readonly kind: "custom_notice";
      readonly label: string;
    }>({
      kind: "custom_notice",
      validate: (raw): raw is { readonly kind: "custom_notice"; readonly label: string } =>
        typeof raw === "object" &&
        raw !== null &&
        (raw as { readonly label?: unknown }).label === "valid",
      render: ({ card }) => card.label,
    });

    expect(registry.resolveL1Card({ kind: "custom_notice", label: "invalid" })).toMatchObject({
      status: "degraded",
      reason: "invalid_l1_payload",
      originalKind: "custom_notice",
    });

    expect(registry.resolveL1Card({ kind: "custom_notice", label: "valid" }).status).toBe("ready");

    unregisterCustom();
    expect(registry.getL1Card("custom_notice")).toBeUndefined();
  });

  it("registers all 16 L2 primitive renderers and supports bulk unregister", () => {
    const registry = createRichContentRegistry({ l3: null });
    const dispose = registry.registerL2Components([
      { kind: "stack", interactionChannel: "readonly" },
      { kind: "grid", interactionChannel: "readonly" },
      { kind: "card", interactionChannel: "readonly" },
      { kind: "tabs", interactionChannel: "local" },
      { kind: "divider", interactionChannel: "readonly" },
      { kind: "text", interactionChannel: "readonly" },
      { kind: "badge", interactionChannel: "readonly" },
      { kind: "metric", interactionChannel: "readonly" },
      { kind: "table", interactionChannel: "local" },
      { kind: "chart", interactionChannel: "readonly" },
      { kind: "steps", interactionChannel: "readonly" },
      { kind: "excerpt", interactionChannel: "local" },
      { kind: "artifact", interactionChannel: "local" },
      { kind: "field", interactionChannel: "local" },
      { kind: "choice", interactionChannel: "local" },
      { kind: "button", interactionChannel: "server" },
    ]);

    expect(registry.listL2Kinds().toSorted()).toEqual([...RICH_UI_COMPONENT_KINDS].toSorted());

    const resolved = registry.resolveL2Component("metric");
    expect(resolved.status).toBe("ready");
    if (resolved.status === "ready") {
      expect(resolved.layer).toBe("exodus_ui");
      expect(resolved.kind).toBe("metric");
    }

    dispose();
    expect(registry.listL2Kinds()).toEqual([]);
  });

  it("provides L3 html_render by default and supports override and unregister", () => {
    const registry = createRichContentRegistry();
    expect(registry.getL3HtmlRender()?.kind).toBe("html_render");
    expect(registry.resolveL3HtmlRender().status).toBe("ready");

    registry.unregisterL3HtmlRender();
    expect(registry.resolveL3HtmlRender()).toEqual({
      status: "degraded",
      reason: "unregistered_renderer",
      originalKind: "html_render",
    });

    const customRender = vi.fn(() => "custom-html");
    registry.registerL3HtmlRender({ kind: "html_render", render: customRender });
    const resolved = registry.resolveL3HtmlRender();
    expect(resolved.status).toBe("ready");
  });

  it("degrades disabled L2 primitives cleanly and falls back to GenericResourceCard metadata for L1", () => {
    let enabled = false;
    const registry = createRichContentRegistry({ l3: null });

    registry.registerL2Component({
      kind: "artifact",
      interactionChannel: "local",
      isEnabled: () => enabled,
    });

    const disabledResolution = registry.resolveL2Component("artifact");
    expect(disabledResolution).toEqual({
      status: "degraded",
      reason: "unregistered_renderer",
      originalKind: "artifact",
    });

    enabled = true;
    expect(registry.resolveL2Component("artifact").status).toBe("ready");

    const unimplementedResolution = registry.resolveL1Card(
      { kind: "bot_batch_create_result" },
      BOT_PROFILE_RESOURCE,
    );
    expect(unimplementedResolution).toEqual({
      status: "resource_fallback",
      reason: "unimplemented",
      resource: BOT_PROFILE_RESOURCE,
    });
  });

  it("notifies subscribers and bumps version on registry mutations", () => {
    const registry = createRichContentRegistry({ l3: null });
    const listener = vi.fn();
    const unsubscribe = registry.subscribe(listener);
    const v0 = registry.getVersion();

    const removeL2 = registry.registerL2Component({
      kind: "table",
      interactionChannel: "local",
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(registry.getVersion()).toBe(v0 + 1);

    removeL2();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(registry.getVersion()).toBe(v0 + 2);

    unsubscribe();
    registry.registerL1Card({ kind: "approval", render: () => null });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
