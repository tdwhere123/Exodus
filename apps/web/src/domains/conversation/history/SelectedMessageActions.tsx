import { createContext, use, useState, type ReactNode, type RefCallback } from "react";
import { createPortal } from "react-dom";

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
