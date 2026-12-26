import { createContext, use, useState, type ReactNode, type RefCallback } from "react";
import { createPortal } from "react-dom";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { useGT, useLocale } from "gt-react";
import { SpaceStoreContext } from "~/space/spaceStore";
import { useViewAvailability } from "~/space/layout/useViewAvailability";
import { Button } from "~/ui/primitives/button";

export function MessageDocumentAction({
  environmentId,
  source,
}: {
  environmentId: EnvironmentId;
  source: SourceRevisionRef;
}) {
  const store = use(SpaceStoreContext);
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const { enabled } = useViewAvailability("daily-files");
  if (!enabled) return null;
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      onClick={() =>
        store.addViewToResources({
          kind: "daily-files",
          delivery: { environmentId, sourceId: source.sourceId, revision: source.revision },
        })
      }
    >
      {zh ? gt("打开或保存为文档") : gt("Open or save as document")}
    </Button>
  );
}

// The rail owns the commands. Only the mounted selected row supplies their destination.
const Destination = createContext<HTMLDivElement | null | undefined>(undefined);
const Attach = createContext<RefCallback<HTMLDivElement> | null>(null);

export function MessageActionHost({ children }: { readonly children: ReactNode }) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  return (
    <Attach value={setElement}>
      <Destination value={element}>{children}</Destination>
    </Attach>
  );
}

export function MessageActionTarget() {
  const attach = use(Attach);
  return attach ? <div ref={attach} data-slot="message-action-target" /> : null;
}

export function SelectedMessageActions({ children }: { readonly children: ReactNode }) {
  const destination = use(Destination);
  if (destination === undefined) return children;
  return destination ? createPortal(children, destination) : null;
}
