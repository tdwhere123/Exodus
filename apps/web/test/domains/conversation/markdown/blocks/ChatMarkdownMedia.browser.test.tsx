import "../../conversation.test.css";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { render } from "../../../../render";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import {
  ChatMarkdownAssetImage,
  ChatMarkdownImage,
  ChatMarkdownVideo,
  MarkdownLinkContext,
  WorkspaceMutationIdContext,
  markdownImageCopy,
} from "~/domains/conversation/markdown/blocks/ChatMarkdownMedia";

const PIXEL_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

it("renders standalone loading state, settles to decoded img, and opens expand preview on click", async () => {
  const onExpand = vi.fn();
  const renderImage = (src: string | null) => (
    <ChatMarkdownImage
      src={src}
      alt="Diagram"
      copyMarkdown="![Diagram](diagram.png)"
      standalone
      actionsSource={{ kind: "image", name: "Diagram", src }}
      onImageExpand={onExpand}
    />
  );
  await using screen = await render(renderImage(null));
  await expect.element(screen.getByRole("status", { name: "Loading image" })).toBeVisible();
  expect(screen.container.querySelector('[data-slot="chat-image-dots"]')).not.toBeNull();
  await screen.rerender(renderImage(PIXEL_PNG));

  const img = screen.getByAltText("Diagram");
  await expect.element(img).toBeVisible();
  await expect
    .poll(() => screen.container.querySelector('[data-image-phase="revealing"]'))
    .not.toBeNull();
  const decoded = screen.container.querySelector("img")!;
  const reveal = decoded
    .getAnimations()
    .find(
      (animation) =>
        animation instanceof CSSAnimation && animation.animationName === "ex-image-wash-in",
    )!;
  expect(reveal).toBeDefined();
  reveal.pause();
  const duration = Number(reveal.effect!.getTiming().duration);
  expect(duration).toBeGreaterThanOrEqual(1500);
  reveal.currentTime = duration * 0.22;
  const early = getComputedStyle(decoded);
  expect(Number(early.opacity)).toBeLessThan(0.4);
  expect(early.filter).toContain("blur(15px)");
  reveal.currentTime = duration * 0.54;
  const middle = getComputedStyle(decoded);
  expect(Number(middle.opacity)).toBeGreaterThan(0.55);
  expect(middle.filter).toContain("blur(8px)");
  reveal.finish();
  await expect
    .element(screen.getByRole("status", { name: "Loading image" }))
    .not.toBeInTheDocument();
  await expect
    .poll(() => screen.container.querySelector('[data-slot="chat-image-dots"]'))
    .toBeNull();
  await userEvent.click(img);
  expect(onExpand).toHaveBeenCalledOnce();
  expect(onExpand.mock.calls[0]![0]).toMatchObject({
    images: [{ src: PIXEL_PNG, name: "Diagram" }],
    index: 0,
  });
});

it("suppresses image expansion when nested inside a markdown link", async () => {
  const onExpand = vi.fn();
  await using screen = await render(
    <MarkdownLinkContext value>
      <a href="https://example.com">
        <ChatMarkdownImage
          src={PIXEL_PNG}
          alt="Linked"
          copyMarkdown="![Linked](linked.png)"
          standalone={false}
          actionsSource={{ kind: "image", name: "Linked", src: PIXEL_PNG }}
          onImageExpand={onExpand}
        />
      </a>
    </MarkdownLinkContext>,
  );

  const img = screen.container.querySelector("img")!;
  expect(img.getAttribute("role")).toBeNull();
  expect(onExpand).not.toHaveBeenCalled();
});

it("renders failure fallback for missing source or video error", async () => {
  await using screen = await render(
    <div>
      <ChatMarkdownImage
        src={null}
        sourceFailed
        unavailableDetail="Permission denied"
        alt="Broken"
        copyMarkdown="![Broken](broken.png)"
        standalone={false}
        actionsSource={{ kind: "image", name: "Broken", src: null }}
      />
      <ChatMarkdownVideo
        src={null}
        sourceFailed
        unavailableDetail="Missing file access"
        alt="Demo"
        copyMarkdown="![Demo](demo.mp4)"
      />
    </div>,
  );

  expect(screen.container.textContent).toContain("Image unavailable · Broken · Permission denied");
  expect(screen.container.textContent).toContain("Video unavailable · Demo · Missing file access");
});

it("delegates ChatMarkdownAssetImage and WorkspaceMutationIdContext to host renderAssetMedia", async () => {
  const renderAssetMedia = vi.fn(
    ({ fallbackSrc, alt }: { fallbackSrc?: string | undefined; alt: string }) => (
      <span data-asset-alt={alt}>{fallbackSrc ?? "no-src"}</span>
    ),
  );

  await using screen = await render(
    <MarkdownHostContext value={{ renderAssetMedia }}>
      <WorkspaceMutationIdContext value="mut-9">
        <ChatMarkdownAssetImage
          environmentId={EnvironmentId.make("env-1")}
          resource={{
            _tag: "workspace-file",
            threadId: ThreadId.make("thread-1"),
            path: "assets/shot.png",
          }}
          alt="Shot"
          fallbackSrc={PIXEL_PNG}
        />
      </WorkspaceMutationIdContext>
    </MarkdownHostContext>,
  );

  expect(screen.container.querySelector('[data-asset-alt="Shot"]')?.textContent).toBe(PIXEL_PNG);
  expect(renderAssetMedia).toHaveBeenCalledOnce();
  expect(renderAssetMedia.mock.calls[0]![0]).toMatchObject({ workspaceMutationId: "mut-9" });
});

it("escapes spaces and parentheses in markdownImageCopy destinations", () => {
  expect(markdownImageCopy("shot", "dir/my (screen shot).png", undefined)).toBe(
    "![shot](<dir/my (screen shot).png>)",
  );
});
