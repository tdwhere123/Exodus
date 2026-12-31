import { useState } from "react";
import { T, useGT } from "gt-react";
import { ImageProgressVisual } from "~/ui/surfaces/ImageProgressVisual";
import { ChatMarkdownImage } from "~/domains/conversation/markdown/blocks/ChatMarkdownMedia";
import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { Button } from "~/ui/primitives/button";
import type { ExhibitRenderContext } from "./galleryRegistry";
import "./image-motion-exhibit.css";

export function ImageMotionExhibit({ state }: ExhibitRenderContext) {
  const gt = useGT();
  const [preview, setPreview] = useState({ reveal: false, revision: 0 });
  const sample = NEIGHBOR_AVATARS.find((avatar) => avatar.id === "mira")!.headshot.src;
  return (
    <section data-slot="image-motion-exhibit">
      <div>
        <h3>
          <T>Image loading</T>
        </h3>
        <div data-slot="image-motion-sample" data-stage="loading">
          <ImageProgressVisual mode="loading" />
          <span>
            <T>Loading image</T>
          </span>
        </div>
      </div>
      <div>
        <h3>
          <T>Image generation preview</T>
        </h3>
        <div data-slot="image-motion-sample" data-stage="generation">
          {state === "error" && !preview.reveal ? (
            <p role="alert">
              <T>Image generation failed</T>
            </p>
          ) : (
            <ChatMarkdownImage
              key={preview.revision}
              standalone
              pendingVisualMode="generating"
              src={preview.reveal ? sample : null}
              alt={gt("Sample image")}
              copyMarkdown={undefined}
              actionsSource={{
                kind: "image",
                name: gt("Sample image"),
                src: preview.reveal ? sample : null,
              }}
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          )}
          {!preview.reveal && state !== "error" && (
            <span>
              <T>Generating image</T>
            </span>
          )}
        </div>
        <div data-slot="image-motion-controls">
          <Button
            size="compact"
            onClick={() => setPreview((value) => ({ ...value, reveal: true }))}
          >
            <T>Show sample image</T>
          </Button>
          <Button
            size="compact"
            variant="ghost-muted"
            onClick={() => setPreview((value) => ({ reveal: false, revision: value.revision + 1 }))}
          >
            <T>Reset preview</T>
          </Button>
        </div>
        <p>
          <T>Visual preview only. No image service is called.</T>
        </p>
      </div>
    </section>
  );
}
