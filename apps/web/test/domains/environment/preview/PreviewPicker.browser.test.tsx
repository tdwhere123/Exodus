import { ConnectedPreviewWorkspace } from "~/domains/environment/preview/PreviewWorkspaceView";
import type { PreviewStreamElement } from "@exodus/client-runtime/workspace";
import { createRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { PreviewPicker } from "~/domains/environment/preview/PreviewPicker";
import { render } from "../../../render";

function fixture() {
  const canvasRef = createRef<HTMLCanvasElement>();
  const response = createRef<(id: number, element: PreviewStreamElement | null) => void>();
  const attach = vi.fn<(file: File, label: string) => void>();
  const inspect = vi.fn(() => 1);
  const fail = vi.fn();
  function Surface() {
    const [active, setActive] = useState(true);
    return (
      <div data-testid="surface" style={{ position: "relative", width: 200, height: 200 }}>
        <canvas
          ref={canvasRef}
          width={400}
          height={200}
          style={{ width: "100%", height: "100%", objectFit: "contain" }}
        />
        {active && (
          <PreviewPicker
            pick={{ attach, fail, cancel: () => setActive(false) }}
            inspect={inspect}
            response={response}
            canvasRef={canvasRef}
          />
        )}
      </div>
    );
  }
  return { Surface, response, inspect, attach, fail };
}

const element = { x: 0.25, y: 0.25, width: 0.5, height: 0.5, label: "#card" };

it("click crops the visible element without letterbox pixels", async () => {
  const { Surface, inspect, attach, response } = fixture();
  await using screen = await render(<Surface />);
  await screen.getByTestId("surface").click();
  expect(inspect).toHaveBeenLastCalledWith({ x: 0.5, y: 0.5 }, true);
  response.current?.(1, element);
  await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  const [file, label] = attach.mock.calls[0]!;
  expect(label).toBe("#card");
  const bitmap = await createImageBitmap(file);
  expect([bitmap.width, bitmap.height]).toEqual([200, 100]);
  bitmap.close();
});

it("attaches the crop even when toBlob callbacks are deferred", async () => {
  const { Surface, attach, response } = fixture();
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(() => {});
  try {
    await using screen = await render(<Surface />);
    await screen.getByTestId("surface").click();
    response.current?.(1, element);
    await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    const [file, label] = attach.mock.calls[0]!;
    expect(label).toBe("#card");
    expect(file.type).toBe("image/png");
    const bitmap = await createImageBitmap(file);
    expect([bitmap.width, bitmap.height]).toEqual([200, 100]);
    bitmap.close();
  } finally {
    toBlob.mockRestore();
  }
});

it("escape discards an outstanding hit test", async () => {
  const { Surface, attach, response } = fixture();
  await using screen = await render(<Surface />);
  await screen.getByTestId("surface").click();
  const late = response.current;
  await userEvent.keyboard("{Escape}");
  expect(response.current).toBeNull();
  late?.(1, element);
  expect(attach).not.toHaveBeenCalled();
});

it("reverse drag selects just the region without inspecting DOM", async () => {
  const { Surface, attach, inspect } = fixture();
  await using screen = await render(<Surface />);
  const overlay = screen.container.querySelector<HTMLElement>('[data-slot="preview-picker"]')!;
  vi.spyOn(overlay, "setPointerCapture").mockImplementation(() => {});
  const { left, top } = overlay.getBoundingClientRect();
  for (const [type, offset] of [
    ["pointerdown", 130],
    ["pointermove", 90],
    ["pointerup", 90],
  ] as const) {
    overlay.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        isPrimary: true,
        clientX: left + offset,
        clientY: top + offset,
      }),
    );
  }
  expect(inspect).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  const bitmap = await createImageBitmap(attach.mock.calls[0]![0]);
  expect([bitmap.width, bitmap.height]).toEqual([80, 80]);
  bitmap.close();
});

it("toggles the single toolbar picker without navigating", async () => {
  const navigate = vi.fn();
  function Toolbar() {
    const [active, toggle] = useState(false);
    return (
      <ConnectedPreviewWorkspace
        resource={{ kind: "preview", sessionId: "pick" }}
        visible
        status="live"
        adapter={{ kind: "stream", renderStream: () => null }}
        onNavigate={navigate}
        elementPicker={{ enabled: true, active, toggle: () => toggle(!active) }}
      />
    );
  }
  await using screen = await render(<Toolbar />);
  const button = screen.getByRole("button", { name: "Select element or region" });
  await button.click();
  await expect.element(button).toHaveAttribute("aria-pressed", "true");
  await button.click();
  await expect.element(button).toHaveAttribute("aria-pressed", "false");
  expect(navigate).not.toHaveBeenCalled();
});
