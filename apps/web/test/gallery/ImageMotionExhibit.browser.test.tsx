import { expect, it } from "vite-plus/test";
import { ImageMotionExhibit } from "~/gallery/ImageMotionExhibit";
import { render } from "../render";

it("keeps generation preview separate from image retrieval and reveals only the actual sample", async () => {
  const props = { state: "interactive", theme: "grove", locale: "en", viewport: "wide" } as const;
  await using screen = await render(<ImageMotionExhibit {...props} />);
  expect(screen.container.querySelector('[data-mode="generating"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-mode="loading"]')).not.toBeNull();
  await expect
    .element(screen.getByText("Visual preview only. No image service is called."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Show sample image" }).click();
  await expect.element(screen.getByAltText("Sample image")).toBeVisible();
  await expect
    .poll(() => screen.container.querySelector('[data-image-settled="true"]'))
    .not.toBeNull();
  await expect
    .poll(() => screen.container.querySelector('[data-mode="generating"]'), { timeout: 4500 })
    .toBeNull();
  await screen.getByRole("button", { name: "Reset preview" }).click();
  await expect.element(screen.getByText("Generating image")).toBeVisible();
  await screen.rerender(<ImageMotionExhibit {...props} state="error" />);
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Image generation failed");
});
