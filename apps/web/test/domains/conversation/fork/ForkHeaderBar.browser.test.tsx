import { expect, it, vi } from "vite-plus/test";
import { ForkHeaderBar } from "~/domains/conversation/fork/ForkHeaderBar";
import { render } from "../../../render";
import "../conversation.test.css";
import "~/ui/tokens.css";

it.each([320, 360])(
  "leaves the title and both actions usable in a %ipx Fork pane",
  async (width) => {
    const onBack = vi.fn();
    const onBringBack = vi.fn();
    await using screen = await render(
      <div data-exodus-shell="" style={{ width }}>
        <ForkHeaderBar
          title={"Long conclusion 结论".repeat(8)}
          sourceLabel="Ada"
          botAvatar={<span>A</span>}
          onBack={onBack}
          onBringBack={onBringBack}
          onToggleCompanion={() => {}}
        />
      </div>,
      { router: false },
    );
    const header = screen.container.querySelector("header")!;
    expect(header.scrollWidth).toBeLessThanOrEqual(width);
    const title = screen
      .getByRole("button", { name: /Branch details/ })
      .element()
      .getBoundingClientRect();
    const back = screen.getByRole("button", { name: "Back to main" });
    const bring = screen.getByRole("button", { name: "Bring back conclusion" });
    expect(title.width).toBeGreaterThan(width / 2);
    expect(back.element().getBoundingClientRect().right).toBeLessThan(title.left);
    expect(bring.element().getBoundingClientRect().left).toBeGreaterThan(title.right);
    await back.click();
    await bring.click();
    expect(onBack).toHaveBeenCalledOnce();
    expect(onBringBack).toHaveBeenCalledOnce();
  },
);
