import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { usePortraitUpload } from "~/domains/relations/avatar/usePortraitUpload";
import { render } from "../../../render";

function Picker({ open, finish }: { open: boolean; finish: (avatar: string | null) => void }) {
  const upload = usePortraitUpload(open);
  return (
    <button
      type="button"
      disabled={!open}
      onClick={() => upload.read(new File(["broken"], "test.png", { type: "image/png" }), finish)}
    >
      Choose portrait
    </button>
  );
}

it("rejects undecodable portraits before saving", async () => {
  const finish = vi.fn();
  await using view = await render(<Picker open finish={finish} />);
  await page.getByRole("button", { name: "Choose portrait" }).click();
  await vi.waitFor(() => expect(finish).toHaveBeenCalledWith(null));
  expect(view.container.querySelector("button")).not.toBeNull();
});

it("discards a pending decode after closing and reopening the editor", async () => {
  const finish = vi.fn();
  const decode = Promise.withResolvers<void>();
  const spy = vi.spyOn(HTMLImageElement.prototype, "decode").mockReturnValue(decode.promise);
  try {
    await using view = await render(<Picker open finish={finish} />);
    await page.getByRole("button", { name: "Choose portrait" }).click();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await view.rerender(<Picker open={false} finish={finish} />);
    await view.rerender(<Picker open finish={finish} />);
    decode.resolve();
    await decode.promise;
    expect(finish).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
