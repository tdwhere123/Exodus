import type {
  NewsSourceCandidate,
  NewsSourceResponse,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNewsSourceQuery } from "~/domains/environment/observation/observationQueries";
import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Input } from "~/ui/primitives/input";
import { Radio, RadioGroup } from "~/ui/primitives/radio-group";
import {
  newsDraft,
  newsPreviewRequest,
  type SubscriptionSourceDraft,
} from "./sources/subscriptionSourceConfig";

function NewsStatus({
  status,
  region,
}: {
  readonly status: NewsSourceResponse["status"];
  readonly region: boolean;
}) {
  switch (status) {
    case "ready":
      return null;
    case "no_feed":
      return (
        <T>
          No feed or static content was found. Pages that load content with scripts are unsupported.
        </T>
      );
    case "invalid_samples":
      return region ? (
        <T>The text could not be found. Choose another region.</T>
      ) : (
        <T>These examples no longer match the page. Choose two other articles.</T>
      );
    case "ambiguous":
      return region ? (
        <T>Several regions match that text. Select the one you want.</T>
      ) : (
        <T>These examples match several lists. Choose two articles from the same list.</T>
      );
    case "drift":
      return <T>The page layout has changed. Select the content to follow again.</T>;
    case "restricted":
      return <T>This address is restricted or requires sign-in.</T>;
    case "timeout":
      return <T>The preview timed out. Try again.</T>;
    case "invalid":
      return <T>Check the address and filters, then preview again.</T>;
    case "parse_error":
      return <T>The response is not a valid RSS, Atom or JSON Feed.</T>;
    case "unavailable":
      return <T>The feed could not be reached. Try again.</T>;
    case "incomplete":
      return <T>Some feeds could not be checked. Select a verified feed or try a direct URL.</T>;
    case "forge":
      return <T>Use the repository or pull request view to follow this address.</T>;
  }
}

type Region = NonNullable<NewsSourceResponse["regions"]>[number];
type Example = NonNullable<NewsSourceResponse["examples"]>[number];
type PageScope =
  | { readonly listKey: string }
  | { readonly regionKey: string }
  | {
      readonly choices: readonly Example[];
      readonly regions: readonly Region[];
      readonly selected: readonly Example[] | Region;
    };

export function NewsSubscriptionFields({
  draft,
  onDraftChange,
  disabled: submitting,
  editing,
}: {
  readonly draft: SubscriptionSourceDraft;
  readonly onDraftChange: (patch: Partial<SubscriptionSourceDraft>) => void;
  readonly disabled: boolean;
  readonly editing: ObservationSubscription | null;
}) {
  const query = useNewsSourceQuery();
  const gt = useGT();
  const [result, setResult] = useState<NewsSourceResponse | null>(null);
  const [scope, setScope] = useState<PageScope | null>(null);
  const choosing = scope && "choices" in scope ? scope : null;
  const selectedRegion = choosing && "regionKey" in choosing.selected ? choosing.selected : null;
  const articles = choosing && !("regionKey" in choosing.selected) ? choosing.selected : [];
  const proposal = draft.pageProposal;
  const suggestedTitle = proposal && "examples" in proposal ? proposal.titleIncludes : undefined;
  const [savedTitle, setSavedTitle] = useState("");
  const target =
    proposal ??
    (scope && "choices" in scope
      ? selectedRegion
        ? { regionKey: selectedRegion.regionKey }
        : draft.pageSelection
      : (scope ?? undefined));
  const region = Boolean(target && ("regionKey" in target || "regionText" in target));
  const [pending, setPending] = useState(Boolean(editing));
  const disabled = submitting || Boolean(editing && pending && !draft.feedUrl);
  const request = useRef<AbortController | null>(null);
  function select(candidate: NewsSourceCandidate) {
    setScope(
      candidate.regionKey
        ? { regionKey: candidate.regionKey }
        : candidate.listKey
          ? { listKey: candidate.listKey }
          : null,
    );
    onDraftChange({ ...newsDraft(candidate), pageProposal: undefined });
  }
  function check(input: Parameters<typeof query>[0]) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    void query(input, controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      request.current = null;
      setPending(false);
      const first = response.candidates[0];
      if (
        response.status === "ready" &&
        response.candidates.length === 1 &&
        first &&
        (!editing || first.targetKey === editing.targetKey)
      ) {
        // Load the original options during repair, but never select a saved scope in place of a proposal.
        if (input.kind === "stored" && proposal) {
          setSavedTitle(first.titleIncludes);
          onDraftChange({
            ...newsDraft(first),
            titleIncludes: suggestedTitle ?? first.titleIncludes,
            news: null,
          });
          return;
        }
        if (input.kind === "stored" || (!first.listKey && !first.regionKey && !target))
          select(first);
      }
      setResult(response);
      if (
        response.status === "no_feed" &&
        ((response.examples?.length ?? 0) >= 2 || response.regions?.length)
      ) {
        // Selection keys belong to the page that supplied the content, after redirects.
        if (response.pageUrl && response.pageUrl !== draft.feedUrl) {
          if (editing) return;
          onDraftChange({ feedUrl: response.pageUrl });
        }
        setScope({
          choices: response.examples ?? [],
          regions: response.regions ?? [],
          selected: [],
        });
      }
    });
  }
  const readStored = useEffectEvent(() => {
    if (editing)
      check({
        kind: "stored",
        subscriptionId: editing.subscriptionId,
        version: editing.version,
      });
  });
  const subscriptionId = editing?.subscriptionId;
  const version = editing?.version;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- bind the host read to the mounted editor version and discard late replies.
  useEffect(() => {
    if (subscriptionId && version) readStored();
    return () => {
      request.current?.abort();
    };
  }, [subscriptionId, version]);

  function change(patch: Partial<SubscriptionSourceDraft>) {
    request.current?.abort();
    if (patch.feedUrl !== undefined) setScope(null);
    setResult(null);
    setPending(false);
    onDraftChange({
      ...patch,
      news: null,
      ...(patch.feedUrl !== undefined && {
        pageProposal: undefined,
        pageSelection: undefined,
        ...(suggestedTitle === draft.titleIncludes && { titleIncludes: savedTitle }),
      }),
    });
  }
  function choose(selected: readonly Example[] | Region) {
    if (!choosing) return;
    setResult(null);
    setScope({ ...choosing, selected });
    onDraftChange({
      news: null,
      pageSelection:
        "regionKey" in selected
          ? { regionText: selected.text }
          : selected[0] && selected[1]
            ? {
                examples: [selected[0].url, selected[1].url],
                titles: [selected[0].title, selected[1].title],
              }
            : undefined,
    });
  }
  function preview(rediscover = false) {
    setPending(true);
    setResult(null);
    if (rediscover) setScope(null);
    onDraftChange({ news: null, ...(rediscover && { pageSelection: undefined }) });
    check(newsPreviewRequest(draft, rediscover ? undefined : target));
  }
  return (
    <div data-slot="news-subscription-fields" className="min-w-0 text-(length:--ex-text-ui)">
      <FormRow
        label={<T>Website or feed URL</T>}
        htmlFor="news-feed-url"
        description={
          editing ? (
            <T>
              Create a new subscription for a different address. Changing the settings here revokes
              Bot access to this subscription.
            </T>
          ) : (
            <T>Use a public page or an RSS, Atom or JSON Feed address.</T>
          )
        }
        control={
          <Input
            id="news-feed-url"
            size="sm"
            readOnly={Boolean(editing)}
            value={editing?.targetKey ?? draft.feedUrl}
            onValueChange={(feedUrl) => change({ feedUrl })}
            disabled={disabled}
          />
        }
      />
      {proposal && (
        <div className="grid gap-1 wrap-anywhere">
          <strong>
            <T>Proposed page content</T>
          </strong>
          {"examples" in proposal ? (
            proposal.examples.map((url) => <bdi key={url}>{url}</bdi>)
          ) : (
            <blockquote>
              <bdi>{proposal.regionText}</bdi>
            </blockquote>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled || pending}
            onClick={() => change({ feedUrl: draft.feedUrl })}
          >
            <T>Discard proposal</T>
          </Button>
        </div>
      )}
      {region ? (
        <p className="text-(length:--ex-text-caption) text-(--ex-text-muted)">
          <T>Follow changes to this region. Article filters and limits do not apply.</T>
        </p>
      ) : (
        <>
          <FormRow
            label={<T>Keywords</T>}
            htmlFor="news-keywords"
            description={<T>Comma-separated. Every keyword must appear in the item.</T>}
            control={
              <Input
                id="news-keywords"
                size="sm"
                value={draft.keywords}
                onValueChange={(keywords) => change({ keywords })}
                disabled={disabled}
              />
            }
          />
          <FormRow
            label={<T>Title contains</T>}
            htmlFor="news-title"
            control={
              <Input
                id="news-title"
                size="sm"
                value={draft.titleIncludes}
                onValueChange={(titleIncludes) => change({ titleIncludes })}
                disabled={disabled}
              />
            }
          />
        </>
      )}
      <FormRow
        label={<T>Poll interval in seconds</T>}
        htmlFor="news-interval"
        control={
          <Input
            id="news-interval"
            size="sm"
            type="number"
            min={900}
            max={86400}
            value={draft.pollIntervalSeconds}
            onValueChange={(pollIntervalSeconds) => change({ pollIntervalSeconds })}
            disabled={disabled}
          />
        }
      />
      {!region && (
        <FormRow
          label={<T>Maximum articles</T>}
          htmlFor="news-limit"
          control={
            <Input
              id="news-limit"
              size="sm"
              type="number"
              min={1}
              max={40}
              value={draft.maxItems}
              onValueChange={(maxItems) => change({ maxItems })}
              disabled={disabled}
            />
          }
        />
      )}
      {choosing && choosing.choices.length >= 2 && (
        <fieldset className="mt-3 min-w-0" disabled={disabled || pending}>
          <legend className="mb-2 font-medium">
            <T>To follow new articles, choose two examples from the same list.</T>
          </legend>
          <div className="grid max-h-60 gap-2 overflow-y-auto">
            {choosing.choices.map((item) => {
              const checked = articles.includes(item);
              return (
                <label key={item.url} className="flex items-start gap-2 wrap-anywhere">
                  <Checkbox
                    checked={checked}
                    disabled={disabled || pending || (!checked && articles.length === 2)}
                    onCheckedChange={(next) =>
                      choose(
                        next ? [...articles, item] : articles.filter((entry) => entry !== item),
                      )
                    }
                  />
                  <span>
                    {item.title}
                    <span className="block text-(length:--ex-text-caption) text-(--ex-text-muted)">
                      {item.url}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      {choosing && choosing.regions.length > 0 && (
        <fieldset className="mt-3 min-w-0" disabled={disabled || pending}>
          <legend className="mb-2 font-medium">
            <T>To follow one region, select it or highlight text inside it.</T>
          </legend>
          <div className="max-h-60 overflow-y-auto">
            <RadioGroup
              aria-label={gt("Page regions")}
              value={selectedRegion?.regionKey ?? null}
              disabled={disabled || pending}
              onValueChange={(key) => {
                const match = choosing.regions.find((item) => item.regionKey === key);
                if (match) choose(match);
              }}
            >
              {choosing.regions.map((item) => (
                <label
                  key={item.regionKey}
                  className="flex items-start gap-2 rounded-(--ex-radius-control) border border-(--ex-control-border) p-2 wrap-anywhere has-aria-checked:border-(--ex-focus-ring)"
                  onPointerUp={(event) => {
                    const range = window.getSelection();
                    if (
                      !disabled &&
                      !pending &&
                      range &&
                      !range.isCollapsed &&
                      event.currentTarget.contains(range.anchorNode) &&
                      event.currentTarget.contains(range.focusNode)
                    )
                      choose(item);
                  }}
                >
                  <Radio value={item.regionKey} />
                  <bdi className="select-text">{item.text}</bdi>
                </label>
              ))}
            </RadioGroup>
          </div>
        </fieldset>
      )}
      <div className="my-2 flex flex-wrap gap-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || pending || !draft.feedUrl.trim() || (choosing !== null && !target)}
          onClick={() => preview()}
        >
          {region || (choosing && choosing.choices.length < 2) ? (
            <T>Preview page region</T>
          ) : scope || proposal ? (
            <T>Preview page list</T>
          ) : (
            <T>Preview feeds</T>
          )}
        </Button>
        {scope && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled || pending}
            onClick={() => preview(true)}
          >
            <T>Choose new examples</T>
          </Button>
        )}
      </div>
      <div role="status">
        {pending ? (
          <T>Checking feeds…</T>
        ) : editing && result?.pageUrl && result.pageUrl !== editing.targetKey ? (
          <T>This page redirects to a different address. Create a new subscription to follow it.</T>
        ) : (
          result &&
          !(choosing && result.status === "no_feed") && (
            <NewsStatus status={result.status} region={region} />
          )
        )}
      </div>
      {result?.candidates.map((candidate) => (
        <div key={candidate.targetKey} className="wrap-anywhere">
          <strong>{candidate.name}</strong>
          <p>{candidate.targetKey}</p>
          {candidate.state === "empty" ? (
            <T>This feed is empty.</T>
          ) : candidate.state === "filtered" ? (
            <T>No articles match these filters.</T>
          ) : null}
          {[...new Set(candidate.samples)].map((title) => (
            <p key={title}>{title}</p>
          ))}
          {candidate.targetKey === draft.news?.targetKey &&
          candidate.filterDigest === draft.news.filterDigest ? (
            <p>
              {candidate.regionKey ? (
                <T>Selected page region</T>
              ) : candidate.listKey ? (
                <T>Selected page list</T>
              ) : (
                <T>Selected feed</T>
              )}
            </p>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={disabled || (editing !== null && candidate.targetKey !== editing.targetKey)}
              onClick={() => select(candidate)}
            >
              {candidate.regionKey ? (
                <T>Select page region</T>
              ) : candidate.listKey ? (
                <T>Select page list</T>
              ) : (
                <T>Select feed</T>
              )}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
