import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { ConversationWorkLocation } from "~/domains/conversation/header/ConversationHeader";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { render } from "../../../render";
import "../conversation.test.css";
import "~/ui/tokens.css";
import "~/ui/crate.css";
import "~/domains/interaction/composer/composer.css";

it("distinguishes the next folder and actual run at narrow width and restores keyboard focus", async () => {
  const projectId = ProjectId.make("project");
  const dispatch = vi.fn();
  await using screen = await render(
    <div data-exodus-shell="" style={{ width: 320 }}>
      <div data-slot="exodus-composer">
        <ComposerSurface.ContextStrip>
          <div data-slot="composer-location">
            <ConversationWorkLocation
              domainState={emptyDomainProjectionState}
              botId={null}
              projects={[]}
              location={{
                kind: "bound",
                projectId,
                cwd: "/work/next",
                branch: "feature/very-long-branch-name",
              }}
              running={{ host: "laptop", cwd: "/work/current" }}
              host="remote"
              online
              display="smart"
              onDispatchEnvelope={dispatch}
            />
          </div>
          <span data-composer-context="">20%</span>
        </ComposerSurface.ContextStrip>
      </div>
    </div>,
    { router: false },
  );
  const trigger = screen.getByRole("button", { name: /Next message.*remote.*next/ });
  const label = trigger
    .element()
    .querySelector<HTMLElement>('[data-slot="conversation-header-project-name"]')!;
  expect(label.clientWidth).toBeGreaterThan(20);
  await trigger.click();
  const menu = page.getByRole("menu");
  await expect.element(menu).toBeVisible();
  expect(menu.element().textContent).not.toContain("/work/next");
  const detailsTrigger = page.getByRole("menuitem", { name: "Location details" });
  detailsTrigger.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByText("/work/next", { exact: true })).toBeVisible();
  const details = page.getByRole("menu").last();
  expect(details.element().textContent).toContain("/work/next");
  expect(details.element().textContent).toContain("Current run started in");
  expect(details.element().textContent).toContain("laptop · /work/current");
  expect(details.element().textContent).toContain("Folder locking is unavailable");
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{Escape}");
  await expect.element(trigger).toHaveFocus();
  expect(dispatch).not.toHaveBeenCalled();
});

it("keeps the known folder visible while the connected host projection catches up", async () => {
  const projectId = ProjectId.make("project");
  const view = (connectionPhase: "connected" | "offline") => (
    <ConversationWorkLocation
      domainState={emptyDomainProjectionState}
      botId={null}
      projects={[]}
      location={{ kind: "bound", projectId, cwd: "/work/next", branch: null }}
      host={null}
      online={false}
      connectionPhase={connectionPhase}
      display="smart"
      onDispatchEnvelope={vi.fn()}
    />
  );
  await using screen = await render(view("connected"), { router: false });
  await expect.element(screen.getByRole("button", { name: /next/ })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Disconnected");
  await screen.rerender(view("offline"));
  await expect.element(screen.getByRole("button", { name: /Disconnected/ })).toBeVisible();
});
