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
      composing
      members={[member]}
      coordinator={member}
      selectedBotIds={[]}
      unavailableRecipientLabels={[]}
      onToggleMember={() => {}}
    />,
  );
  expect(html).toContain("Research replies by default");
  expect(html).not.toContain('data-slot="room-recipient-toggle"');
});
it("shows resolved inline recipients once but preserves legacy removal and unavailable warnings", () => {
  const props = {
    members: [member],
    coordinator: member,
    selectedBotIds: [botId],
    unavailableRecipientLabels: [],
    onToggleMember: () => {},
  };
  expect(render(<ConnectedRoomRecipientBar {...props} inlineMentionBotIds={[botId]} />)).toContain(
    "To Research",
  );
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
it("counts the entire resolved selection and only offers removal for extra saved recipients", () => {
  const members = Array.from({ length: 5 }, (_, index) => ({
    ...member,
    botId: BotId.make(`bot-${index}`),
    name: `Member ${index}`,
    isCoordinator: index === 0,
  }));
  const ids = members.map((entry) => entry.botId);
  const html = render(
    <ConnectedRoomRecipientBar
      members={members}
      coordinator={members[0]!}
      selectedBotIds={ids}
      inlineMentionBotIds={[...ids.slice(0, 4), ids[0]!]}
      unavailableRecipientLabels={[]}
      onToggleMember={() => {}}
    />,
  );
  expect(html).toContain("To 5 members");
  expect(html).toContain("Remove Member 4 from recipients");
  expect(html).not.toContain("Remove Member 0");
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
