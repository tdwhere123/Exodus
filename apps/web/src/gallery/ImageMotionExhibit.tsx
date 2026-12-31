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
  const [reveal, setReveal] = useState(false);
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
          {reveal ? (
            <ChatMarkdownImage
              standalone
              src={sample}
              alt={gt("Sample image")}
              copyMarkdown={undefined}
              actionsSource={{ kind: "image", name: gt("Sample image"), src: sample }}
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          ) : state === "error" ? (
            <p role="alert">
              <T>Image generation failed</T>
            </p>
          ) : (
            <>
              <ImageProgressVisual mode="generating" />
              <span>
                <T>Generating image</T>
              </span>
            </>
          )}
        </div>
        <div data-slot="image-motion-controls">
          <Button size="compact" onClick={() => setReveal(true)}>
            <T>Show sample image</T>
          </Button>
          <Button size="compact" variant="ghost-muted" onClick={() => setReveal(false)}>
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
