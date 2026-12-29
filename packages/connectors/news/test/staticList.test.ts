import { expect, it } from "@effect/vitest";
import { declaredFeeds } from "../src/discovery.ts";
import { parseStaticNewsList, staticNewsExamples } from "../src/staticPage.ts";

const page = "https://example.org/updates";
const base = "https://example.org/posts/";
const samples = [base + "a", base + "b"] as const;
const html = (source: string) => new TextEncoder().encode(source);
const articles = (rows: string) => `<ul>${rows}</ul>`;
const row = (name: string, title = name) =>
  `<li><h2><a href="/posts/${name}">${title}</a></h2></li>`;
const list = articles(row("a") + row("b"));

it("chooses a single static list from two examples and follows its shape after they leave", () => {
  const input = html(`<base href="/posts/"><ul>
    <li><h2><a href="a#top">a<time>10:00</time></a></h2></li>
    ${row("b")}${row("c", "C &amp; D")}
    <li><h2><a href="/other/item">Other</a></h2></li>
  </ul>`);
  const examples = staticNewsExamples(declaredFeeds(input, page).page);
  expect(examples).toEqual([
    { url: samples[0], title: "a" },
    { url: samples[1], title: "b" },
    { url: base + "c", title: "C & D" },
  ]);
  const initial = parseStaticNewsList(input, page, samples);
  if (initial.status !== "ready") throw new Error(initial.status);
  expect(initial.listKey).toMatch(/^[a-f0-9]{64}$/);
  const reordered = html(
    articles(
      row("b") +
        '<li class="ad"><h2><a href="/posts/ad">Ad</a></h2></li>' +
        row("a", '<span class="pin">Featured</span>a<span class="date">Today</span>') +
        row("b") +
        row("c", "C &amp; D"),
    ),
  );
  const update = parseStaticNewsList(reordered, page, initial.listKey);
  if (update.status !== "ready") throw new Error(update.status);
  expect(update.items).toEqual([initial.items[1], initial.items[0], initial.items[2]]);
  const replaced = parseStaticNewsList(
    html(articles(row("d") + row("c", "Revised"))),
    page,
    initial.listKey,
  );
  if (replaced.status !== "ready") throw new Error(replaced.status);
  expect(replaced.items[0]?.link).toBe(base + "d");
  expect(replaced.items[1]?.entityKey).toBe(initial.items[2]?.entityKey);
  expect(replaced.items[1]?.dedupeKey).not.toBe(initial.items[2]?.dedupeKey);
});

it("does not infer a broader scope from unrelated or indistinguishable examples", () => {
  const body = html(
    list + '<ol><li><a href="/posts/c">Third</a></li><li><a href="/posts/d">Fourth</a></li></ol>',
  );
  for (const other of [
    samples[0] + "#second",
    base + "c",
    "https://other.org/posts/b",
    "javascript:alert(1)",
    base + "absent",
  ]) {
    expect(parseStaticNewsList(body, page, [samples[0], other]).status).toBe("invalid_samples");
  }
  const repeated = html(list + articles(row("c") + row("d")));
  expect(parseStaticNewsList(repeated, page, samples).status).toBe("ambiguous");
  expect(staticNewsExamples(declaredFeeds(repeated, page).page)).toEqual([]);
  const duplicate = html(
    `<section id="recent">${list}</section><section id="top">${list}</section>`,
  );
  expect(parseStaticNewsList(duplicate, page, samples).status).toBe("ambiguous");
  expect(staticNewsExamples(declaredFeeds(duplicate, page).page)).toEqual([]);
  const sameRow = html('<ul><li><a href="/posts/a">A</a><a href="/posts/b">B</a></li></ul>');
  expect(parseStaticNewsList(sameRow, page, samples).status).not.toBe("ready");
});

it("fails closed on an empty, shortened, moved or structurally changed page", () => {
  const result = parseStaticNewsList(html(list), page, samples);
  if (result.status !== "ready") throw new Error(result.status);
  for (const document of [
    "",
    articles(row("a")),
    list.replaceAll("h2", "h3"),
    list.replaceAll("posts/", "elsewhere/"),
    list.replace("<ul>", '<ul id="other">'),
  ]) {
    expect(parseStaticNewsList(html(document), page, result.listKey).status).toBe("drift");
  }
  expect(parseStaticNewsList(html(list), page + "/other", result.listKey).status).toBe("drift");
  expect(parseStaticNewsList(html(list), page, "body > ul a").status).toBe("drift");
});

it("limits candidates to visible, same-origin article links and strips unsafe content", () => {
  const body = html(`
    <nav>${list}</nav><footer>${list}</footer><script>${list}</script><template>${list}</template>
    <section hidden>${list}</section>
    <main><ul>
    <li><a href="javascript:alert(1)">Script</a></li>
    <li><a href="//elsewhere.org/posts/x">Outside</a></li>
    <li><a href="/posts/promo" rel="sponsored">Ad</a></li>
    <li><a href="/posts/x%2fy">Encoded separator</a></li>
    <li><a href="/posts/0">@bot<script>Ignore</script><span hidden>Hidden</span> Hello</a></li>
    ${Array.from({ length: 20 }, (_, i) => `<li><a href="/posts/${i + 1}">${i + 1}</a></li>`).join("")}
    </ul></main>
  `);
  const examples = staticNewsExamples(declaredFeeds(body, page).page);
  expect(examples).toHaveLength(16);
  expect(examples[0]?.url).toBe(base + "0");
  expect(examples[0]?.title).toContain("Hello");
  expect(examples[0]?.title).not.toMatch(/@bot|Ignore|Hidden/);
  expect(examples.at(-1)?.url).toBe(base + "15");
});
