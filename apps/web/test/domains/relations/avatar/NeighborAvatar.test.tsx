import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { formatOpticalPosition } from "~/ui/motion/PortraitStage";
import { NeighborAvatar, resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { RoomAvatarStack, type RoomAvatarMember } from "~/domains/relations/avatar/RoomAvatarStack";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

describe("resolveNeighborPortrait", () => {
  it("resolves catalog IDs for both headshot and half-body variants with optical center", () => {
    const mira = getNeighborAvatarById("mira");
    const ellis = getNeighborAvatarById("ellis");
    expect(mira).toBeDefined();
    expect(ellis).toBeDefined();

    expect(resolveNeighborPortrait("mira", "headshot")).toEqual({
      src: mira?.headshot.src,
      opticalCenter: mira?.headshot.opticalCenter,
      catalogId: "mira",
    });

    expect(resolveNeighborPortrait("Mira", "half-body")).toEqual({
      src: mira?.halfBody.src,
      opticalCenter: mira?.halfBody.opticalCenter,
      catalogId: "mira",
    });

    expect(resolveNeighborPortrait("ellis", "half-body")).toEqual({
      src: ellis?.halfBody.src,
      opticalCenter: ellis?.halfBody.opticalCenter,
      catalogId: "ellis",
    });
  });

  it("passes through direct custom URLs, data URIs, blob URLs, and relative paths", () => {
    for (const customUrl of [
      "https://example.com/custom.webp",
      "/uploads/neighbor-photo.png",
      "data:image/webp;base64,UklGRh4AAABXRUJQ",
      "blob:http://localhost:5173/avatar-1",
    ]) {
      expect(resolveNeighborPortrait(customUrl, "headshot")).toEqual({
        src: customUrl,
        opticalCenter: null,
        catalogId: null,
      });
    }
  });

  it("returns null portrait metadata for empty, unrecognized, or unsafe values", () => {
    for (const invalid of [null, undefined, "", "   ", "unknown-id", "javascript:alert(1)"]) {
      expect(resolveNeighborPortrait(invalid, "headshot")).toEqual({
        src: null,
        opticalCenter: null,
        catalogId: null,
      });
    }
  });
});

describe("NeighborAvatar", () => {
  it("renders open bare headshot framing with catalog optical center and avatar stage marker", () => {
    const ren = getNeighborAvatarById("ren")!;
    const html = renderEn(<NeighborAvatar avatar="ren" name="Ren" />);

    expect(html).toContain('data-slot="neighbor-avatar"');
    expect(html).toContain('data-variant="headshot"');
    expect(html).toContain('data-shape="open"');
    expect(html).toContain('data-catalog-id="ren"');
    expect(html).toContain('data-slot="neighbor-avatar-stage"');
    expect(html).toContain('data-ex-avatar-stage=""');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(`src="${ren.headshot.src}"`);
    expect(html).toContain(`object-position:${formatOpticalPosition(ren.headshot.opticalCenter)}`);
    expect(html).toContain("width:38px;height:38px");
    expect(html).not.toContain(" title=");
  });

  it("renders airy centered half-body portraits using proportional portrait dimensions", () => {
    const xi = getNeighborAvatarById("xi")!;
    const html = renderEn(
      <NeighborAvatar avatar="xi" name="Xi" variant="half-body" decorative={false} />,
    );

    expect(html).toContain('data-variant="half-body"');
    expect(html).toContain('data-catalog-id="xi"');
    expect(html).toContain(`src="${xi.halfBody.src}"`);
    expect(html).toContain('alt="Xi"');
    expect(html).toContain(`object-position:${formatOpticalPosition(xi.halfBody.opticalCenter)}`);
    expect(html).toContain("width:129px;height:152px");
  });

  it("renders custom uploaded URLs without requiring a catalog ID", () => {
    const html = renderEn(
      <NeighborAvatar
        avatar="/uploads/custom-bot.webp"
        name="Nora"
        size={44}
        shape="soft-round"
        decorative={false}
      />,
    );

    expect(html).toContain('src="/uploads/custom-bot.webp"');
    expect(html).toContain('alt="Nora"');
    expect(html).toContain('data-shape="soft-round"');
    expect(html).not.toContain("data-catalog-id=");
    expect(html).not.toContain("data-ex-avatar-stage=");
  });

  it("falls back to a calm monogram when avatar is missing or invalid", () => {
    const html = renderEn(<NeighborAvatar avatar={null} name="mira" decorative={false} />);

    expect(html).toContain('data-fallback=""');
    expect(html).toContain('data-slot="portrait-stage-initial"');
    expect(html).toContain(">M</span>");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="mira"');
    expect(html).not.toContain("<img");
  });

  it("places status badges in an external slot without tinting or filtering the portrait image", () => {
    const html = renderEn(
      <NeighborAvatar
        avatar="mira"
        name="Mira"
        badge={<span data-testid="status-dot">Needs attention</span>}
      />,
    );

    const stageEnd = html.indexOf('data-slot="neighbor-avatar-badge"');
    const imgIndex = html.indexOf("<img");
    expect(imgIndex).toBeGreaterThan(-1);
    expect(stageEnd).toBeGreaterThan(imgIndex);
    expect(html).toContain('data-testid="status-dot"');
    expect(html).not.toMatch(/<img[^>]*filter:/u);
  });
});

describe("RoomAvatarStack", () => {
  const members: readonly RoomAvatarMember[] = [
    { id: "bot-xi", name: "Xi", avatar: "xi" },
    { id: "bot-mira", name: "Mira", avatar: "mira" },
    { id: "bot-ren", name: "Ren", avatar: "ren" },
    { id: "bot-ellis", name: "Ellis", avatar: "ellis" },
    { id: "bot-ada", name: "Ada", avatar: "ada" },
  ];

  it("places the Coordinator in the primary front slot with a filled Crown mark and caps overflow", () => {
    const html = renderEn(
      <RoomAvatarStack members={members} coordinatorId="bot-ren" size={26} surface="rail" />,
    );

    expect(html).toContain('data-slot="room-avatar-stack"');
    expect(html).toContain('data-surface="rail"');
    expect(html).toContain('data-count="3"');
    expect(html.match(/data-slot="room-avatar-stack-item"/gu)).toHaveLength(3);

    const renIdx = html.indexOf('data-member-id="bot-ren"');
    const xiIdx = html.indexOf('data-member-id="bot-xi"');
    const miraIdx = html.indexOf('data-member-id="bot-mira"');
    expect(renIdx).toBeGreaterThan(-1);
    expect(renIdx).toBeLessThan(xiIdx);
    expect(xiIdx).toBeLessThan(miraIdx);

    expect(html).toContain('data-coordinator="true"');
    expect(html).toContain('data-slot="room-avatar-stack-coordinator-mark"');
    expect(html).toContain('data-slot="room-avatar-stack-overflow"');
    expect(html).toContain(">+2</span>");
  });

  it("caps maxVisible at 4 portraits and supports interactive HoverScatterStack fan-out", () => {
    const html = renderEn(
      <RoomAvatarStack
        members={members}
        coordinatorId="bot-mira"
        maxVisible={8}
        interactive
        decorative={false}
      />,
    );

    expect(html).toContain('data-interactive="true"');
    expect(html).toContain('data-slot="hover-scatter-stack"');
    expect(html.match(/data-slot="hover-scatter-stack-item"/gu)).toHaveLength(4);
    expect(html).toContain('data-slot="hover-scatter-stack-overflow"');
    expect(html).toContain(">+1</span>");
    expect(html).toContain('aria-label="5 room members"');
  });

  it("falls back to a calm UsersThree icon when the room has no members", () => {
    const html = renderEn(<RoomAvatarStack members={[]} decorative={false} />);

    expect(html).toContain('data-empty=""');
    expect(html).toContain('data-slot="room-avatar-stack-empty"');
    expect(html).toContain("<svg");
    expect(html).toContain('aria-label="Empty room"');
    expect(html).not.toContain('data-slot="room-avatar-stack-item"');
    expect(html).not.toContain('data-slot="room-avatar-stack-coordinator-mark"');
  });
});
