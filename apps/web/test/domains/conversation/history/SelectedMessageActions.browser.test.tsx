import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  MessageActionHost,
  MessageFeedAction,
} from "~/domains/conversation/history/SelectedMessageActions";
import { render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => "primary",
}));
vi.mock("~/domains/work/automation/connected/ConnectedAutomationEditorModal", () => ({
  ConnectedAutomationEditorModal: ({
    initialFeedUrl,
    initialPageProposal,
  }: {
    initialFeedUrl: string;
    initialPageProposal?: unknown;
  }) => (
    <output>
      {initialFeedUrl} {JSON.stringify(initialPageProposal)}
    </output>
  ),
}));

it("opens only the chosen public URL as a draft on the message's host", async () => {
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <MessageActionHost>
        <MessageFeedAction
          environmentId={EnvironmentId.make("other")}
          text="https://other.example.com/"
        />
        <MessageFeedAction
          environmentId={EnvironmentId.make("primary")}
          text={
            "[First](https://one.example.com/rss) https://one.example.com/rss https://two.example.com/feed。 https://user:pass@hidden.example.com/ https://hidden.example.com/?token=private"
          }
        />
      </MessageActionHost>
    </GTProvider>,
  );
  await page.getByText("Follow a website").click();
  await expect
    .element(page.getByRole("button", { name: "https://one.example.com/rss" }))
    .toBeVisible();
  await expect.element(page.getByText(/hidden\.example|other\.example/)).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "https://two.example.com/feed" }).click();
  await expect.element(page.getByRole("status")).toHaveTextContent("https://two.example.com/feed");
});

const feedUrl = "https://updates.example.com/blog";
const examples = [feedUrl + "/1", feedUrl + "/2"];
it.each([{ examples, titleIncludes: "Mars" }, { regionText: "Next launch at noon" }])(
  "opens a complete public proposal only after review is requested (%j)",
  async (proposal) => {
    const host = EnvironmentId.make("primary");
    const message = JSON.stringify({ feedUrl, ...proposal });
    const invalid = [
      { feedUrl, examples, subscriptionId: "other" },
      { feedUrl, examples, regionText: "both" },
      { feedUrl, examples, titles: ["A", "B"] },
      { feedUrl, examples, titleIncludes: "  " },
      { feedUrl, examples, titleIncludes: "x".repeat(161) },
      { feedUrl, examples: [examples[0], "https://other.example.com/"] },
      { feedUrl, examples: [examples[0], examples[0]] },
      { feedUrl, regionText: "x".repeat(257) },
      { feedUrl: feedUrl + "?token=secret", regionText: "price" },
    ].map((value) => JSON.stringify(value));
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <MessageActionHost>
          <MessageFeedAction environmentId={EnvironmentId.make("other")} text={message} />
          {[...invalid, message.slice(0, -1), "prefix " + message, message + " suffix"].map(
            (text) => (
              <MessageFeedAction key={text} environmentId={host} text={text} />
            ),
          )}
          <MessageFeedAction
            environmentId={host}
            text={"examples" in proposal ? message : "```json\r\n" + message + "\r\n```"}
          />
        </MessageActionHost>
      </GTProvider>,
    );
    await expect.element(page.getByRole("status")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Review page proposal" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(feedUrl + " " + JSON.stringify(proposal));
  },
);
