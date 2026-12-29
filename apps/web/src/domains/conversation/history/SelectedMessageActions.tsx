import {
  createContext,
  lazy,
  Suspense,
  use,
  useState,
  type ReactNode,
  type RefCallback,
} from "react";
import { createPortal } from "react-dom";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { useGT, useLocale } from "gt-react";
import { SpaceStoreContext } from "~/space/spaceStore";
import { useViewAvailability } from "~/space/layout/useViewAvailability";
import { Button } from "~/ui/primitives/button";
import { publicFeedTarget } from "@exodus/contracts/observation";
import { extractMarkdownLinkHrefs } from "@exodus/shared/markdownLinks";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { toastManager } from "~/ui/layout/toast";
import { publicPageDraft, type PageProposal } from "~/domains/work/automation/automationTypes";

const FeedEditor = lazy(async () => ({
  default: (await import("~/domains/work/automation/connected/ConnectedAutomationEditorModal"))
    .ConnectedAutomationEditorModal,
}));

// A link in a message is only a draft. Selecting it never fetches, grants or subscribes.
function messageFeedChoices(text: string) {
  const urls = new Set<string>();
  const links = extractMarkdownLinkHrefs(text);
  const plain = text.matchAll(/(?:^|[\s<：，。])(https:\/\/[^\s<>"'。，、；！？]+)/giu);
  for (const match of plain) links.push(match[1]!.replace(/[.,;!]+$/, ""));
  for (const raw of links) {
    const url = publicFeedTarget(raw);
    if (url) urls.add(url);
  }
  return [...urls];
}

function messagePageDraft(text: string) {
  if (text.length > 4096) return;
  const body = text.trim();
  const json = /^```(?:json)?\s*\n([\s\S]+)\n```$/i.exec(body)?.[1]?.trim() ?? body;
  if (!json.startsWith("{") || !json.endsWith("}")) return;
  try {
    return publicPageDraft(JSON.parse(json));
  } catch {
    return;
  }
}

type SelectedFeed = { environmentId: EnvironmentId; feedUrl: string; proposal?: PageProposal };
const SelectFeed = createContext<((feed: SelectedFeed) => void) | null>(null);

export function MessageFeedAction({
  environmentId,
  text,
}: {
  environmentId: EnvironmentId;
  text: string;
}) {
  const select = use(SelectFeed);
  const gt = useGT();
  const host = usePrimaryEnvironmentId();
  if (!select || environmentId !== host) return null;
  const draft = messagePageDraft(text);
  if (draft)
    return (
      <Button size="xs" variant="ghost-muted" onClick={() => select({ environmentId, ...draft })}>
        {gt("Review page proposal")}
      </Button>
    );
  const choices = messageFeedChoices(text);
  if (!choices.length) return null;
  return (
    <details>
      <summary>{gt("Follow a website")}</summary>
      {choices.map((address) => (
        <Button
          key={address}
          size="xs"
          variant="ghost-muted"
          onClick={() => select({ environmentId, feedUrl: address })}
        >
          <bdi className="truncate">{address}</bdi>
        </Button>
      ))}
    </details>
  );
}

export function useOpenMessageDocument(environmentId: EnvironmentId) {
  const store = use(SpaceStoreContext);
  const { enabled } = useViewAvailability("daily-files");
  if (!enabled) return null;
  return (source: SourceRevisionRef) =>
    store.addViewToResources({
      kind: "daily-files",
      delivery: { environmentId, sourceId: source.sourceId, revision: source.revision },
    });
}

export function MessageDocumentAction({
  environmentId,
  source,
}: {
  environmentId: EnvironmentId;
  source: SourceRevisionRef;
}) {
  const open = useOpenMessageDocument(environmentId);
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  if (!open) return null;
  return (
    <Button size="xs" variant="ghost-muted" onClick={() => open(source)}>
      {zh ? gt("打开或保存为文档") : gt("Open or save as document")}
    </Button>
  );
}

// The rail owns the commands. Only the mounted selected row supplies their destination.
const Destination = createContext<HTMLDivElement | null | undefined>(undefined);
const Attach = createContext<RefCallback<HTMLDivElement> | null>(null);

export function MessageActionHost({ children }: { readonly children: ReactNode }) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [feed, setFeed] = useState<SelectedFeed>();
  const host = usePrimaryEnvironmentId();
  const gt = useGT();
  return (
    <SelectFeed value={setFeed}>
      <Attach value={setElement}>
        <Destination value={element}>{children}</Destination>
      </Attach>
      {feed && feed.environmentId === host && (
        <Suspense fallback={null}>
          <FeedEditor
            open
            initialFeedUrl={feed.feedUrl}
            initialPageProposal={feed.proposal}
            onOpenChange={(open) => {
              if (!open) setFeed(undefined);
            }}
            onSaved={(result) => {
              if (result.kind === "accepted")
                toastManager.add({
                  type: "success",
                  title: gt("Subscription saved"),
                  description: result.receipt.receiptId,
                });
            }}
          />
        </Suspense>
      )}
    </SelectFeed>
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
