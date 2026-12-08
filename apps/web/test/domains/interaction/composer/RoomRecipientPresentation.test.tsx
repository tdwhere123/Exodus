import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { ConnectedRoomRecipientBar } from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
import { ComposerMentionPopover } from "~/domains/interaction/composer/ComposerControls";
import { BotId } from "@exodus/contracts/protocol/identity";
initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const botId = BotId.make("bot-one");
const member = { botId, name: "Research", avatar: null, isCoordinator: true };
const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
it("shows only a quiet default hint, not the repeated recipient chooser", () => {
  const html = render(
    <ConnectedRoomRecipientBar
      members={[member]}
      coordinator={member}
      selectedBotIds={[]}
      unavailableRecipientLabels={[]}
      onToggleMember={() => {}}
    />,
  );
  expect(html).toContain("Without a mention");
  expect(html).not.toContain('data-slot="room-recipient-toggle"');
});
it("does not repeat valid inline mentions but preserves legacy removal and unavailable warnings", () => {
  const props = {
    members: [member],
    coordinator: member,
    selectedBotIds: [botId],
    unavailableRecipientLabels: [],
    onToggleMember: () => {},
  };
  expect(
    render(<ConnectedRoomRecipientBar {...props} inlineMentionBotIds={[botId]} />),
  ).not.toContain("Research");
  expect(render(<ConnectedRoomRecipientBar {...props} />)).toContain(
    "Remove Research from recipients",
  );
  const html = render(
    <ConnectedRoomRecipientBar
      {...props}
      members={[]}
      inlineMentionBotIds={[botId]}
      unavailableRecipientLabels={["Research"]}
    />,
  );
  expect(html).toContain("Remove unavailable recipient");
});
it("uses the actual custom portrait in the mention popup", () => {
  const html = render(
    <ComposerMentionPopover
      candidates={[
        { kind: "bot", botId, name: "Research", avatar: "/portraits/research.png", isMain: false },
      ]}
      highlightedIndex={0}
      onSelectMention={() => {}}
    />,
  );
  expect(html).toContain("/portraits/research.png");
  expect(html).toContain('data-slot="neighbor-avatar"');
});
