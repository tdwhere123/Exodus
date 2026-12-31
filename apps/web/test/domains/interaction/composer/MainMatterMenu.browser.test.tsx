import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { useMatterRead } from "~/domains/work/matter/MatterTimeline";
import { MainMatterMenu } from "~/domains/interaction/target/MainMatterMenu";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { MAIN_TARGET, CONV_MAIN } from "./composer.test-fixtures";
import { render } from "../../../render";

vi.mock(import("~/domains/work/matter/MatterTimeline"), { spy: true });
const ENV = EnvironmentId.make("matter-menu-fixture");
const cards = [
  { matterId: "research", title: "Research notes", status: "active" },
  { matterId: "writing", title: "Writing plan", status: "ongoing" },
];
vi.mocked(useMatterRead).mockImplementation(
  (_env, query) =>
    ({
      data: query ? { kind: "list", items: cards } : null,
      isSuccess: !!query,
      isPending: false,
      error: null,
      refresh: vi.fn(),
    }) as unknown as ReturnType<typeof useMatterRead>,
);

it("leaves ordinary conversations autonomous and treats an active matter as informational", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const view = (currentMatterId: string | null) => (
    <MainMatterMenu
      environmentId={ENV}
      target={{ ...MAIN_TARGET, currentMatterId }}
      store={store}
      online
      paused={false}
    />
  );
  await using screen = await render(view(null), { router: false });
  expect(screen.container.querySelector('[data-slot="menu-trigger"]')).toBeNull();
  expect(vi.mocked(useMatterRead).mock.calls.every(([, query]) => query === null)).toBe(true);
  await screen.rerender(view("research"));
  await expect.element(screen.getByText("Research notes", { exact: true })).toBeVisible();
  expect(screen.container.querySelector("button")).toBeNull();
  expect(screen.container.querySelector('[data-slot="composer-current-matter"]')).not.toBeNull();
});

it("asks only to resolve a stale draft boundary and preserves draft text", async () => {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(CONV_MAIN, "My unsent question");
  store.setMainDraftTarget(CONV_MAIN, store.getDraft(CONV_MAIN), {
    expectedVersion: 2,
    matterId: "writing",
  });
  await using screen = await render(
    <MainMatterMenu
      environmentId={ENV}
      target={{ ...MAIN_TARGET, currentMatterId: "research" }}
      store={store}
      online
      paused={false}
    />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Draft target changed" }).click();
  const menu = page.getByRole("menu");
  expect(menu.element().textContent).not.toContain("Continue now");
  await menu.getByRole("menuitem", { name: /Use current target.*Research notes/ }).click();
  expect(store.getDraft(CONV_MAIN)?.text).toBe("My unsent question");
  expect(store.getDraft(CONV_MAIN)?.mainTarget).toEqual({ expectedVersion: 3 });
  await expect.element(screen.getByText("Research notes", { exact: true })).toBeVisible();
});
