import { expect, it } from "vite-plus/test";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { Select, SelectTrigger, SelectValue } from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import "~/index.css";

import { render } from "../../render";

function subject(width: number) {
  return (
    <div style={{ width }} data-exodus-shell="" data-exodus-theme="ember">
      <FormSection title="Worktree">
        <FormRow label="Fetch changes" control={<Switch aria-label="Fetch" />} />
        <FormRow
          label="Automatic worktree cleanup"
          description="Clean up merged and inactive worktrees automatically."
          control={
            <>
              <Select defaultValue="14" items={[{ value: "14", label: "14 days" }]}>
                <SelectTrigger aria-label="Worktree retention days">
                  <SelectValue />
                </SelectTrigger>
              </Select>
              <Switch aria-label="Enable cleanup" defaultChecked />
            </>
          }
        />
      </FormSection>
    </div>
  );
}

it("keeps simple toggles inline and stacks multi-control settings only in a narrow section", async () => {
  await using screen = await render(subject(360), { router: false });
  const rowFor = (label: string) => {
    const row = screen
      .getByText(label, { exact: true })
      .element()
      .closest('[data-slot="form-row"]');
    if (!row) throw new Error("Missing settings row");
    return row;
  };
  const lone = rowFor("Fetch changes");
  const compound = rowFor("Automatic worktree cleanup");
  expect(getComputedStyle(lone).flexDirection).toBe("row");
  expect(getComputedStyle(compound).flexDirection).toBe("column");
  await expect
    .element(screen.getByRole("combobox", { name: "Worktree retention days" }))
    .toBeVisible();
  const toggle = screen.getByRole("switch", { name: "Enable cleanup" });
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");

  await screen.rerender(subject(680));
  expect(getComputedStyle(compound).flexDirection).toBe("row");
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
});
