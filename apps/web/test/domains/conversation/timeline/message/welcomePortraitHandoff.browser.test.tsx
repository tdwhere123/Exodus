import { useRef } from "react";
import { GTProvider } from "gt-react";
import { expect, it } from "vite-plus/test";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { useWelcomePortraitHandoff } from "~/domains/conversation/timeline/viewport/useWelcomePortraitHandoff";
import { render } from "../../../../render";

function Scene({
  empty,
  accepted = null,
  reduced = false,
  who = "mira",
  scope = "first-conversation",
}: {
  empty: boolean;
  accepted?: string | null;
  reduced?: boolean;
  who?: string;
  scope?: string;
}) {
  const stage = useRef<HTMLDivElement>(null);
  useWelcomePortraitHandoff(stage, empty ? "valid-empty" : "ready", accepted, true, reduced, scope);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: 400, width: 320 }}>
        <header data-companion-island>
          {!empty && <NeighborAvatar name={who} avatar={who} size={56} />}
        </header>
        <div ref={stage} style={{ paddingBlockStart: 100 }}>
          {empty && (
            <section data-empty-kind="main">
              <NeighborAvatar name="mira" avatar="mira" variant="half-body" size={156} />
            </section>
          )}
          <input aria-label="message" />
        </div>
      </div>
    </GTProvider>
  );
}

const readDestination = (container: HTMLElement) =>
  container.querySelector<HTMLElement>(
    '[data-companion-island] [data-slot="neighbor-avatar-stage"]',
  )!;

it("hands the same portrait to the header once after acceptance without moving input focus", async () => {
  await using screen = await render(<Scene empty />, { router: false });
  const input = screen.container.querySelector("input")!;
  input.focus();
  await screen.rerender(<Scene empty={false} accepted="actual-id" />);
  const destination = readDestination(screen.container);
  expect(destination.getAnimations()).toHaveLength(1);
  expect(document.activeElement).toBe(input);
  const [animation] = destination.getAnimations();
  animation!.finish();
  await screen.rerender(<Scene empty={false} accepted="later-id" />);
  expect(destination.getAnimations()).toHaveLength(0);
});

it.each([
  { accepted: null },
  { accepted: "actual-id", reduced: true },
  { accepted: "actual-id", who: "xi" },
  { accepted: "actual-id", scope: "different-conversation" },
])(
  "does not animate history, reduced motion or a different neighbor/conversation (%o)",
  async (options) => {
    await using screen = await render(<Scene empty />, { router: false });
    await screen.rerender(<Scene empty={false} {...options} />);
    expect(readDestination(screen.container).getAnimations()).toHaveLength(0);
  },
);
