import type {
  NewsSourceCandidate,
  NewsSourceRequest,
  NewsSourceResponse,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { EntityVersion, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { NewsSubscriptionFields } from "~/domains/work/automation/NewsSubscriptionFields";
import {
  emptySubscriptionSourceDraft,
  type SubscriptionSourceDraft,
} from "~/domains/work/automation/sources/subscriptionSourceConfig";
import { act, render } from "../../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const query = vi.hoisted(() =>
  vi.fn<(input: NewsSourceRequest, signal?: AbortSignal) => Promise<NewsSourceResponse>>(),
);
vi.mock(import("~/domains/environment/observation/observationQueries"), async (original) => ({
  ...(await original()),
  useNewsSourceQuery: () => query,
}));

const feedUrl = "https://example.org/updates";
const regionKey = "a".repeat(64);
const example = { regionKey, text: "Service operational" };
const candidate: NewsSourceCandidate = {
  targetKey: feedUrl,
  regionKey,
  credentialScopeKey: "user:news",
  filterDigest: "verified-region",
  keywords: [],
  titleIncludes: "",
  name: "Status",
  samples: [example.text],
  maxItems: 1,
  pollIntervalSeconds: 1200,
  state: "matched",
};
const verified: NewsSourceResponse = { status: "ready", candidates: [candidate] };
const button = (name: string) => page.getByRole("button", { name });
const editing = {
  subscriptionId: ObservationSubscriptionId.make("personal-region"),
  targetKey: feedUrl,
  version: EntityVersion.make(3),
} as ObservationSubscription;

function Editor({
  editing = null,
  proposal,
}: {
  editing?: ObservationSubscription | null;
  proposal?: SubscriptionSourceDraft["pageProposal"];
}) {
  const [draft, setDraft] = useState<SubscriptionSourceDraft>(() => ({
    ...emptySubscriptionSourceDraft(),
    feedUrl,
    pageProposal: proposal,
  }));
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <NewsSubscriptionFields
        draft={draft}
        onDraftChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        editing={editing}
        disabled={false}
      />
      <output data-testid="selection">{JSON.stringify(draft.pageSelection)}</output>
      <output data-testid="verified">{draft.news?.filterDigest}</output>
    </GTProvider>
  );
}

it("switches from article examples to one region, disclosing only its text for a proposed draft", async () => {
  query
    .mockReset()
    .mockResolvedValueOnce({
      status: "no_feed",
      candidates: [],
      examples: [
        { url: feedUrl + "/1", title: "First" },
        { url: feedUrl + "/2", title: "Second" },
      ],
      regions: [{ regionKey: "b".repeat(64), text: "Service paused" }, example],
    })
    .mockResolvedValueOnce(verified);
  await using _screen = await render(<Editor />);
  await page.getByLabelText("Keywords").fill("one");
  await page.getByLabelText("Title contains").fill("two");
  await page.getByLabelText("Maximum articles").fill("3");
  await button("Preview feeds").click();
  const first = page.getByRole("checkbox", { name: /First/ });
  await first.click();
  await page.getByRole("checkbox", { name: /Second/ }).click();
  await expect
    .element(page.getByTestId("selection"))
    .toHaveTextContent(
      JSON.stringify({ examples: [feedUrl + "/1", feedUrl + "/2"], titles: ["First", "Second"] }),
    );
  const paused = page.getByText("Service paused").element();
  await act(() => {
    window.getSelection()?.selectAllChildren(paused);
    paused.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    window.getSelection()?.removeAllRanges();
  });
  await expect.element(page.getByRole("radio", { name: "Service paused" })).toBeChecked();
  const region = page.getByRole("radio", { name: example.text });
  await region.click();
  await expect.element(region).toBeChecked();
  await expect.element(first).not.toBeChecked();
  await expect
    .element(page.getByTestId("selection"))
    .toHaveTextContent(JSON.stringify({ regionText: example.text }));
  await expect.element(page.getByLabelText("Keywords")).not.toBeInTheDocument();
  await button("Preview page region").click();
  expect(query.mock.calls[1]?.[0]).toEqual({ kind: "preview", feedUrl, regionKey });
  await expect.element(page.getByTestId("verified")).toBeEmptyDOMElement();
  await button("Select page region").click();
  await expect.element(page.getByTestId("verified")).toHaveTextContent("verified-region");
  await page.getByLabelText("Website or feed URL").fill("https://example.org/other");
  await expect.element(page.getByTestId("verified")).toBeEmptyDOMElement();
  await expect.element(page.getByTestId("selection")).toBeEmptyDOMElement();
  await expect.element(button("Preview feeds")).toBeEnabled();
});

it("binds a new region to the redirected page but keeps existing subscriptions at their original address", async () => {
  const pageUrl = feedUrl + "/";
  const moved: NewsSourceResponse = {
    status: "no_feed",
    candidates: [],
    pageUrl,
    regions: [example],
  };
  query
    .mockReset()
    .mockResolvedValueOnce(moved)
    .mockResolvedValueOnce({ status: "ready", candidates: [{ ...candidate, targetKey: pageUrl }] })
    .mockResolvedValueOnce({
      status: "ready",
      candidates: [{ ...candidate, state: "stored", samples: [] }],
    })
    .mockResolvedValueOnce(moved);
  const address = page.getByLabelText("Website or feed URL");
  const region = page.getByRole("radio", { name: example.text });
  await using screen = await render(<Editor />);
  await button("Preview feeds").click();
  await expect.element(address).toHaveValue(pageUrl);
  await region.click();
  await button("Preview page region").click();
  expect(query.mock.calls[1]?.[0]).toEqual({ kind: "preview", feedUrl: pageUrl, regionKey });
  await screen.rerender(<Editor key="edit" editing={editing} />);
  await button("Choose new examples").click();
  await expect.element(address).toHaveValue(feedUrl);
  await expect.element(page.getByText(/redirects to a different address/)).toBeVisible();
  await expect.element(region).not.toBeInTheDocument();
  await expect.element(page.getByTestId("verified")).toBeEmptyDOMElement();
});

it("keeps a repair proposal separate from the stored version and requires a new preview and selection", async () => {
  query
    .mockReset()
    .mockResolvedValueOnce({
      status: "ready",
      candidates: [
        {
          ...candidate,
          regionKey: "b".repeat(64),
          state: "stored",
          samples: [],
          filterDigest: "old",
        },
      ],
    })
    .mockResolvedValueOnce(verified);
  await using _screen = await render(
    <Editor editing={editing} proposal={{ regionText: "operational" }} />,
  );
  await expect.element(button("Preview page region")).toBeEnabled();
  expect(query.mock.calls.map(([input]) => input)).toEqual([
    { kind: "stored", subscriptionId: editing.subscriptionId, version: 3 },
  ]);
  await expect.element(page.getByTestId("verified")).toBeEmptyDOMElement();
  await expect.element(button("Select page region")).not.toBeInTheDocument();
  await button("Preview page region").click();
  expect(query.mock.calls[1]?.[0]).toEqual({
    kind: "preview",
    feedUrl,
    regionText: "operational",
    pollIntervalSeconds: 1200,
  });
  await expect.element(page.getByTestId("verified")).toBeEmptyDOMElement();
  await button("Select page region").click();
  await expect.element(page.getByTestId("verified")).toHaveTextContent("verified-region");
  await expect.element(button("Discard proposal")).not.toBeInTheDocument();
});

it("uses the edited title filter when previewing a proposed list and restores the stored filter on discard", async () => {
  const examples = [feedUrl + "/1", feedUrl + "/2"] as const;
  const { regionKey: _, ...list } = candidate;
  query
    .mockReset()
    .mockResolvedValueOnce({
      status: "ready",
      candidates: [
        { ...list, listKey: "b".repeat(64), state: "stored", samples: [], titleIncludes: "Old" },
      ],
    })
    .mockResolvedValue({ status: "ambiguous", candidates: [] });
  await using _screen = await render(
    <Editor editing={editing} proposal={{ examples, titleIncludes: "New" }} />,
  );
  const title = page.getByLabelText("Title contains");
  await expect.element(title).toHaveValue("New");
  await title.fill("");
  await button("Preview page list").click();
  expect(query.mock.calls[1]?.[0]).toEqual({
    kind: "preview",
    feedUrl,
    examples,
    maxItems: 1,
    pollIntervalSeconds: 1200,
  });
  await title.fill("New");
  await button("Discard proposal").click();
  await expect.element(title).toHaveValue("Old");
  await expect.element(button("Preview feeds")).toBeEnabled();
  expect(query).toHaveBeenCalledTimes(2);
});

it("drops a late preview when the user changes the proposed page address", async () => {
  const response = Promise.withResolvers<NewsSourceResponse>();
  query.mockReset().mockReturnValueOnce(response.promise);
  await using _screen = await render(
    <Editor proposal={{ examples: [feedUrl + "/1", feedUrl + "/2"] }} />,
  );
  await expect.element(page.getByText(feedUrl + "/1")).toBeVisible();
  expect(query).not.toHaveBeenCalled();
  await button("Preview page list").click();
  await page.getByLabelText("Website or feed URL").fill("https://example.org/elsewhere");
  expect(query.mock.calls[0]?.[1]?.aborted).toBe(true);
  await act(async () => {
    response.resolve(verified);
  });
  await expect.element(button("Select page region")).not.toBeInTheDocument();
  await expect.element(button("Discard proposal")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("verified")).toBeEmptyDOMElement();
});
