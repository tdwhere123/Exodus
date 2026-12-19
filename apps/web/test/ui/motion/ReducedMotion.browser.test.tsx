import "~/index.css";
import { MotionConfig } from "motion/react";
import { expect, it } from "vite-plus/test";

import { BranchRailPreviewCard } from "~/domains/conversation/branch-rail/BranchRailPreviewCard";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { act, render } from "../../render";

function Probe() {
  const reduced = useExodusReducedMotion();
  return <output data-testid="motion-preference">{String(reduced)}</output>;
}

it("updates mounted readers when the app motion preference changes", async () => {
  const previous = document.documentElement.getAttribute("data-ex-reduced-motion");
  document.documentElement.removeAttribute("data-ex-reduced-motion");
  try {
    await using screen = await render(
      <MotionConfig reducedMotion="never">
        <Probe />
      </MotionConfig>,
    );
    await expect.element(screen.getByTestId("motion-preference")).toHaveTextContent("false");
    await act(() => document.documentElement.setAttribute("data-ex-reduced-motion", "true"));
    await expect.element(screen.getByTestId("motion-preference")).toHaveTextContent("true");
    await act(() => document.documentElement.removeAttribute("data-ex-reduced-motion"));
    await expect.element(screen.getByTestId("motion-preference")).toHaveTextContent("false");
    await screen.rerender(
      <MotionConfig reducedMotion="always">
        <Probe />
      </MotionConfig>,
    );
    await expect.element(screen.getByTestId("motion-preference")).toHaveTextContent("true");
  } finally {
    if (previous !== null)
      document.documentElement.setAttribute("data-ex-reduced-motion", previous);
  }
});

it("shows branch preview at its final position immediately under the app motion preference", async () => {
  const previous = document.documentElement.getAttribute("data-ex-reduced-motion");
  document.documentElement.setAttribute("data-ex-reduced-motion", "true");
  try {
    await using screen = await render(
      <MotionConfig reducedMotion="never">
        <BranchRailPreviewCard
          role="assistant"
          authorLabel="Lin"
          excerpt="Preview"
          timestamp="Now"
          branchLabel={undefined}
          landmarkLabel={undefined}
          top={42}
        />
      </MotionConfig>,
    );
    const node = screen.container.querySelector<HTMLElement>('[data-slot="branch-rail-preview"]')!;
    expect(getComputedStyle(node).opacity).toBe("1");
    const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
    expect(matrix.a).toBe(1);
    expect(matrix.e).toBe(0);
    expect(matrix.f).toBe(42);
  } finally {
    if (previous === null) document.documentElement.removeAttribute("data-ex-reduced-motion");
    else document.documentElement.setAttribute("data-ex-reduced-motion", previous);
  }
});
