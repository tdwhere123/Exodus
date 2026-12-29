import type {
  DocumentExtensionResponse,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../render";
import { DocumentExtensions } from "~/domains/settings/extensions/DocumentExtensions";
import "~/index.css";

const { run, scope, send } = vi.hoisted(() => ({ run: vi.fn(), scope: vi.fn(), send: vi.fn() }));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => run,
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: scope,
}));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("study"),
  useEnvironment: () => ({ label: "Study", connection: { phase: "connected" } }),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDispatchCommand: () => send,
  newExodusRequestId: () => "draft-document-package",
  useExodusDomainProjection: () => ({
    status: "ready",
    state: {
      conversations: {},
      currentBindings: {},
      bots: {
        a: { botId: "a", name: "Ada", lifecycle: "active" },
        b: { botId: "b", name: "Ben", lifecycle: "archived" },
      },
    },
  }),
}));

const environmentId = EnvironmentId.make("study");
const digest = "a".repeat(64);
const release = {
  digest,
  source: "local",
  provides: { name: "document.extract", major: 1 },
  title: "Plain headings",
  version: "1.0.0",
  withdrawn: false,
} as const;
const entry: DocumentExtensionState = {
  id: "personal.headings",
  revision: 5,
  installedDigest: digest,
  enabled: false,
  botIds: [],
  releases: [release],
};
const trial = {
  kind: "trial",
  provides: release.provides,
  id: entry.id,
  digest,
  title: release.title,
  version: release.version,
  passed: true,
  tests: 1,
  workUnits: 7,
} as const;
function respond(value: DocumentExtensionResponse) {
  run.mockResolvedValueOnce({ _tag: "Success", value });
}
function mount(extensions: readonly DocumentExtensionState[], authorized = true) {
  scope.mockReturnValue(authorized);
  run.mockReset();
  send.mockReset();
  respond({ kind: "catalog", extensions });
  return render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <DocumentExtensions environmentId={environmentId} />
    </GTProvider>,
  );
}

const service = { name: "tasks.collect", major: 2 };
const published = {
  ...release,
  source: "registry",
  origin: "http://127.0.0.1:7789",
  provides: service,
  preview: true,
} as const;
const consumer: DocumentExtensionState = {
  ...entry,
  id: "stats.duplicates",
  installedDigest: "d".repeat(64),
  enabled: true,
  releases: [
    {
      ...release,
      digest: "d".repeat(64),
      title: "Task totals",
      provides: { name: "stats.count", major: 1 },
      requires: service,
      preview: true,
      view: "lines",
    },
  ],
};

it("keeps the installed directory searchable without exposing author controls or uninstalled releases", async () => {
  scope.mockReturnValue(true);
  run.mockReset();
  respond({
    kind: "catalog",
    extensions: [entry, consumer, { ...entry, id: "other", installedDigest: null }],
  });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <DocumentExtensions
        environmentId={environmentId}
        matchesInstalled={(terms) => terms.includes("Plain headings")}
      />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Plain headings")).toBeVisible();
  await expect.element(screen.getByText("Task totals")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Import or create a package")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Discover from registry")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Enable", { exact: true })).not.toBeVisible();
  await screen.getByText("Plain headings").click();
  await expect.element(screen.getByRole("button", { name: "Enable" })).toBeVisible();
  await expect.element(screen.getByText("Withdraw")).not.toBeInTheDocument();
  await expect.element(screen.getByText("View source")).not.toBeInTheDocument();
  expect(run).toHaveBeenCalledTimes(1);
});

it("discovers a registry on request and keeps its releases separate from local publishing", async () => {
  await using screen = await mount([]);
  await expect.element(screen.getByText("No document packages yet.")).toBeVisible();
  const discover = screen.getByRole("button", { name: "Discover from registry" });
  respond({ kind: "rejected", reason: "catalog_unavailable" });
  await discover.click();
  await expect.element(screen.getByText(/registry is unavailable/)).toBeVisible();
  respond({
    kind: "catalog",
    extensions: [{ ...entry, installedDigest: null, releases: [published] }],
  });
  await discover.click();
  await screen.getByText("Plain headings", { exact: true }).click();
  await expect.element(screen.getByText(/127\.0\.0\.1:7789/)).toBeVisible();
  await expect.element(screen.getByText(/Provides tasks.collect v2/)).toBeVisible();
  await expect.element(screen.getByText(/Requests selected text/)).toBeVisible();
  await expect.element(screen.getByText(/Installed disabled/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
  expect(run.mock.calls.map(([call]) => call.input.action)).toEqual([
    "list",
    "discover",
    "discover",
  ]);
  respond({ kind: "catalog", extensions: [{ ...entry, releases: [published] }] });
  await screen.getByRole("button", { name: "Install" }).click();
  expect(run.mock.calls.at(-1)?.[0].input).toEqual({
    action: "install",
    id: entry.id,
    expectedRevision: entry.revision,
    digest,
    acceptPreview: true,
  });
  expect(send).not.toHaveBeenCalled();
});

it("distinguishes missing, incompatible and unavailable input services", async () => {
  await using screen = await mount([consumer]);
  await screen.getByText("Task totals", { exact: true }).click();
  await expect.element(screen.getByText(/Install a provider for tasks.collect v2/)).toBeVisible();
  const refresh = screen.getByRole("button", { name: "Refresh" });
  respond({
    kind: "catalog",
    extensions: [
      consumer,
      { ...entry, enabled: true, releases: [{ ...published, provides: { ...service, major: 1 } }] },
    ],
  });
  await refresh.click();
  await expect.element(screen.getByText(/Incompatible provider/)).toBeVisible();
  respond({ kind: "catalog", extensions: [consumer, { ...entry, releases: [published] }] });
  await refresh.click();
  await expect.element(screen.getByText(/Enable a provider that accepts/)).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Input provider" }))
    .not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
});

it("pins the chosen provider, escapes list output and clears it on switch and revision change", async () => {
  await page.viewport(360, 640);
  const first = { ...entry, enabled: true, releases: [published] };
  const otherDigest = "b".repeat(64);
  const second = {
    ...first,
    id: "other.input",
    installedDigest: otherDigest,
    releases: [{ ...published, title: "Other tasks", digest: otherDigest }],
  };
  await using screen = await mount([consumer, first, second]);
  await screen.getByText("Task totals", { exact: true }).click();
  const panel = screen.getByRole("article", { name: "Task totals" });
  const select = panel.getByRole("combobox", { name: "Input provider" });
  const preview = panel.getByRole("button", { name: "Run preview" });
  await panel.getByRole("textbox", { name: "Manual preview input" }).fill("original");
  await expect.element(select).toHaveTextContent("Choose a provider");
  await expect.element(preview).toBeDisabled();
  const chooseProvider = async (name: RegExp) => {
    await select.click();
    await page.getByRole("option", { name }).click();
  };
  await chooseProvider(/Plain headings/);
  await expect.element(panel.getByText(/provider receives your original input/)).toBeVisible();
  respond({
    kind: "preview",
    text: "<strong>literal</strong>\n2\n3\n4\n5\n6\n7\n8\nremaining",
    workUnits: 7,
  });
  await preview.click();
  expect(run.mock.calls.at(-1)?.[0].input).toMatchObject({
    action: "preview",
    id: consumer.id,
    text: "original",
    provider: { id: first.id, digest, revision: 5 },
  });
  await expect.element(panel.getByText("<strong>literal</strong>")).toBeVisible();
  expect(panel.getByRole("listitem").elements()).toHaveLength(8);
  await panel.getByText("More lines").click();
  await expect.element(panel.getByText("remaining")).toBeVisible();
  await chooseProvider(/Other tasks/);
  await expect.element(panel.getByText("remaining")).not.toBeInTheDocument();
  respond({ kind: "preview", text: "new totals", workUnits: 3 });
  await preview.click();
  await expect.element(panel.getByText("new totals")).toBeVisible();
  expect(run.mock.calls.at(-1)?.[0].input.provider).toEqual({
    id: second.id,
    digest: otherDigest,
    revision: 5,
  });
  respond({ kind: "catalog", extensions: [consumer, first, { ...second, revision: 6 }] });
  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(select).toHaveTextContent("Choose a provider");
  await expect.element(preview).toBeDisabled();
  await expect.element(panel.getByText("new totals")).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
});

it("reads one bounded UTF-8 file locally and only sends it for a requested check", async () => {
  await using screen = await mount([]);
  await screen.getByText("Import or create a package").click();
  const input = screen.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const upload = (data: BlobPart) =>
    userEvent.upload(input, new File([data], "package.json", { type: "application/json" }));
  await upload("a".repeat(65537));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Packages must fit within 64 KiB.");
  await upload(new Uint8Array([0xff]));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not read this file as UTF-8.");
  const json = JSON.stringify({ title: "笔记" });
  await upload(json);
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("textbox", { name: "Document package JSON" }))
    .toHaveValue(json);
  expect(run).toHaveBeenCalledTimes(1);
  respond(trial);
  await screen.getByRole("button", { name: "Check package" }).click();
  expect(run.mock.calls.at(-1)?.[0].input).toEqual({ action: "inspect", json });
  expect(send).not.toHaveBeenCalled();
});

it("checks exactly the edited draft and requires an explicit private installation", async () => {
  await page.viewport(360, 640);
  await using screen = await mount([]);
  await expect.element(screen.getByText("No document packages yet.")).toBeVisible();
  await screen.getByText("Import or create a package").click();
  await screen.getByRole("button", { name: "Use example" }).click();
  const check = screen.getByRole("button", { name: "Check package" });
  const install = screen.getByRole("button", { name: "Install privately" });
  respond(trial);
  await check.click();
  await expect.element(install).toBeVisible();
  expect(run.mock.calls.map(([call]) => call.input.action)).toEqual(["list", "inspect"]);
  const json = run.mock.calls[1]![0].input.json + "\n";
  await screen.getByRole("textbox", { name: "Document package JSON" }).fill(json);
  await expect.element(install).not.toBeInTheDocument();
  respond({ ...trial, passed: false });
  await check.click();
  await expect.element(screen.getByText(/Checks failed/)).toBeVisible();
  await expect.element(install).not.toBeInTheDocument();
  respond(trial);
  await check.click();
  respond({
    kind: "catalog",
    extensions: [{ ...entry, releases: [{ ...release, source: "personal" }] }],
  });
  await install.click();
  expect(run.mock.calls.at(-1)?.[0]).toEqual({
    environmentId,
    input: { action: "installLocal", id: entry.id, expectedRevision: 0, digest, json },
  });
  await screen.getByText("Plain headings", { exact: true }).click();
  await expect.element(screen.getByText("Private")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Enable" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
});

it("uses Host revisions for Bot access and version changes, and refreshes on unknown outcome", async () => {
  const next = { ...release, digest: "b".repeat(64), version: "2.0.0" };
  const current = { ...entry, enabled: true, releases: [next, release] };
  await using screen = await mount([current]);
  await screen.getByText("Plain headings", { exact: true }).click();
  const grant = screen.getByRole("button", { name: "Allow Ada" });
  await expect.element(grant).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Allow Ben" })).not.toBeInTheDocument();
  respond({
    kind: "catalog",
    extensions: [{ ...current, revision: 6, botIds: [BotId.make("a")] }],
  });
  await grant.click();
  expect(run.mock.calls.at(-1)?.[0].input).toEqual({
    action: "grant",
    id: entry.id,
    expectedRevision: 5,
    botId: "a",
  });
  await expect.element(screen.getByRole("button", { name: "Revoke access for Ada" })).toBeVisible();
  const upgraded = { ...current, revision: 7, installedDigest: next.digest, enabled: false };
  respond({ kind: "catalog", extensions: [upgraded] });
  await expect
    .element(screen.getByText(/Replacing the installed version disables it and clears Bot access/))
    .toBeVisible();
  await screen.getByRole("button", { name: "Upgrade" }).click();
  expect(run.mock.calls.at(-1)?.[0].input).toEqual({
    action: "install",
    id: entry.id,
    expectedRevision: 6,
    digest: next.digest,
  });
  await expect.element(grant).toBeVisible();
  run.mockResolvedValueOnce({ _tag: "Failure", cause: new Error("offline") });
  await screen.getByRole("button", { name: "Roll back" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Host status unknown. Refresh before making changes.");
  await expect.element(grant).not.toBeInTheDocument();
  respond({ kind: "catalog", extensions: [upgraded] });
  await screen.getByRole("button", { name: "Refresh" }).click();
  await screen.getByText("Plain headings", { exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Roll back" })).toBeVisible();
});

it.each(["publish", "installLocal"] as const)(
  "shows manual input before %s and only accepts it for installation",
  async (action) => {
    await using screen = await mount([]);
    await screen.getByText("Import or create a package").click();
    await screen.getByRole("button", { name: "Use example" }).click();
    const source = screen.getByRole("textbox", { name: "Document package JSON" });
    const json = (source.element() as HTMLTextAreaElement).value.replace(
      '"selection"',
      '"selection", "manualInput", "observationSummary"',
    );
    await source.fill(json);
    respond({ ...trial, preview: true, summary: true });
    await screen.getByRole("button", { name: "Check package" }).click();
    await expect.element(screen.getByText("Manual input")).toBeVisible();
    await expect
      .element(screen.getByText(/Transform monitored event titles only with separate permission/))
      .toBeVisible();
    expect(run).toHaveBeenCalledTimes(2);
    respond({ kind: "catalog", extensions: [] });
    const name = action === "publish" ? "Publish to local catalog" : "Install privately";
    await screen.getByRole("button", { name }).click();
    expect(run.mock.calls.at(-1)?.[0].input).toEqual({
      action,
      id: entry.id,
      expectedRevision: 0,
      digest,
      json,
      ...(action === "installLocal" ? { acceptPreview: true, acceptSummary: true } : {}),
    });
  },
);

it("confirms event title access independently without granting manual input or Bot access", async () => {
  const next = { ...release, version: "2.0.0", digest: "b".repeat(64), summary: true as const };
  const current = { ...entry, enabled: true, releases: [next, release] };
  await using screen = await mount([current]);
  await screen.getByText("Plain headings", { exact: true }).click();
  await screen.getByRole("button", { name: "Upgrade" }).click();
  await expect
    .element(screen.getByText(/This version adds event title transformations/))
    .toBeVisible();
  expect(run).toHaveBeenCalledTimes(1);
  respond({
    kind: "catalog",
    extensions: [{ ...current, revision: 6, installedDigest: next.digest }],
  });
  await screen.getByRole("button", { name: "Allow new permissions and install" }).click();
  expect(run.mock.calls.at(-1)?.[0].input).toEqual({
    action: "install",
    id: entry.id,
    expectedRevision: 5,
    digest: next.digest,
    acceptSummary: true,
  });
  await expect.element(screen.getByRole("button", { name: "Allow Ada" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Run preview" })).not.toBeInTheDocument();
  expect(run).toHaveBeenCalledTimes(2);
});

it("confirms added manual input and previews only the enabled version as plain text", async () => {
  await page.viewport(360, 640);
  const next = { ...release, version: "2.0.0", digest: "b".repeat(64), preview: true as const };
  const current = { ...entry, enabled: true, releases: [next, release] };
  await using screen = await mount([current]);
  await screen.getByText("Plain headings", { exact: true }).click();
  const input = screen.getByRole("textbox", { name: "Manual preview input" });
  const upgrade = screen.getByRole("button", { name: "Upgrade" });
  await expect.element(screen.getByText("Manual input")).toBeVisible();
  await expect.element(input).not.toBeInTheDocument();
  await upgrade.click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await upgrade.click();
  expect(run).toHaveBeenCalledTimes(1);
  const installed = { ...current, installedDigest: next.digest, enabled: false, revision: 6 };
  respond({ kind: "catalog", extensions: [installed] });
  await screen.getByRole("button", { name: "Allow new permissions and install" }).click();
  expect(run.mock.calls.at(-1)?.[0].input).toEqual({
    action: "install",
    id: entry.id,
    expectedRevision: 5,
    digest: next.digest,
    acceptPreview: true,
  });
  const enable = screen.getByRole("button", { name: "Enable" });
  await expect.element(enable).toBeVisible();
  await expect.element(input).not.toBeInTheDocument();
  respond({ kind: "catalog", extensions: [{ ...installed, enabled: true, revision: 7 }] });
  await enable.click();
  const preview = screen.getByRole("button", { name: "Run preview" });
  await expect.element(preview).toBeDisabled();
  await input.fill("x".repeat(4097));
  await expect.element(preview).toBeDisabled();
  await input.fill("x".repeat(4096));
  await expect.element(preview).toBeEnabled();
  await input.fill("manual only");
  expect(run).toHaveBeenCalledTimes(3);
  const literal = "<strong>literal</strong>";
  respond({ kind: "preview", text: literal, workUnits: 12 });
  await preview.click();
  expect(run.mock.calls.at(-1)?.[0]).toEqual({
    environmentId,
    input: {
      action: "preview",
      id: entry.id,
      expectedRevision: 7,
      digest: next.digest,
      text: "manual only",
    },
  });
  await expect.element(screen.getByText(literal)).toBeVisible();
  expect(send).not.toHaveBeenCalled();
  respond({ kind: "catalog", extensions: [{ ...current, revision: 8 }] });
  await screen.getByRole("button", { name: "Roll back" }).click();
  await expect.element(input).not.toBeInTheDocument();
  await expect.element(screen.getByText(literal)).not.toBeInTheDocument();
});

it("retires late preview results even after restoring the original input", async () => {
  const current = { ...entry, enabled: true, releases: [{ ...release, preview: true as const }] };
  await using screen = await mount([current]);
  await screen.getByText("Plain headings", { exact: true }).click();
  const input = screen.getByRole("textbox", { name: "Manual preview input" });
  const preview = screen.getByRole("button", { name: "Run preview" });
  await input.fill("before");
  const late = Promise.withResolvers<{ _tag: "Success"; value: DocumentExtensionResponse }>();
  run.mockReturnValueOnce(late.promise);
  await preview.click();
  await input.fill("after");
  await input.fill("before");
  late.resolve({ _tag: "Success", value: { kind: "preview", text: "stale", workUnits: 1 } });
  await expect.element(preview).toBeEnabled();
  await expect.element(screen.getByText("stale")).not.toBeInTheDocument();
  respond({ kind: "preview", text: "fresh", workUnits: 1 });
  await preview.click();
  await expect.element(screen.getByText("fresh", { exact: true })).toBeVisible();
  await input.fill("changed");
  await expect.element(screen.getByText("fresh", { exact: true })).not.toBeInTheDocument();
  respond({ kind: "preview", text: "final preview", workUnits: 1 });
  await preview.click();
  await expect.element(screen.getByText("final preview")).toBeVisible();
  respond({ kind: "catalog", extensions: [{ ...current, enabled: false, revision: 6 }] });
  await screen.getByRole("button", { name: "Disable" }).click();
  await expect.element(input).not.toBeInTheDocument();
  await expect.element(screen.getByText("final preview")).not.toBeInTheDocument();
});

it("discards a checked package without publishing or installing it", async () => {
  await using screen = await mount([]);
  await screen.getByText("Import or create a package").click();
  await screen.getByRole("button", { name: "Use example" }).click();
  respond(trial);
  await screen.getByRole("button", { name: "Check package" }).click();
  const publish = screen.getByRole("button", { name: "Publish to local catalog" });
  await expect.element(publish).toBeVisible();
  await screen.getByRole("button", { name: "Discard" }).click();
  await expect.element(publish).not.toBeInTheDocument();
  expect(run).toHaveBeenCalledTimes(2);
});

it("does not read or edit a Host catalog without permission", async () => {
  await using screen = await mount([], false);
  await expect.element(screen.getByText(/Viewing installed packages requires/)).toBeVisible();
  expect(run).not.toHaveBeenCalled();
});

it("shows installed metadata to a read-only user without package effects", async () => {
  scope.mockImplementation((_environmentId, requested) => requested === AuthOrchestrationReadScope);
  run.mockReset();
  respond({ kind: "catalog", extensions: [entry] });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <DocumentExtensions environmentId={environmentId} />
    </GTProvider>,
  );
  await expect.element(screen.getByText(/Read-only access shows installed versions/)).toBeVisible();
  await screen.getByText("Plain headings", { exact: true }).click();
  await expect.element(screen.getByText("Disabled", { exact: true }).last()).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Enable", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Discover from registry")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Import or create a package")).not.toBeInTheDocument();
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["list"]);
});

it("drops the management catalog immediately when access becomes read-only", async () => {
  await using screen = await mount([
    { ...entry, installedDigest: null, releases: [{ ...release, title: "Private draft" }] },
  ]);
  await expect.element(screen.getByText("Private draft", { exact: true })).toBeVisible();
  scope.mockImplementation((_environmentId, requested) => requested === AuthOrchestrationReadScope);
  run.mockReturnValueOnce(new Promise(() => {}));
  await screen.rerender(
    <GTProvider locale="en" translations={{ en: {} }}>
      <DocumentExtensions environmentId={environmentId} />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Private draft", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Read-only access shows installed versions/)).toBeVisible();
});

it("keeps cached results visible and identifies failed releases after partial discovery", async () => {
  await using screen = await mount([entry]);
  await expect.element(screen.getByText("Plain headings")).toBeVisible();
  respond({
    kind: "catalog",
    extensions: [entry],
    sources: [
      {
        origin: "local:directory:fixture",
        status: "partial",
        failures: [{ id: "broken.package", version: "2.0.0", digest, reason: "invalid_release" }],
      },
    ],
  });
  await screen.getByText("Discover from registry").click();
  await expect.element(screen.getByText("Plain headings")).toBeVisible();
  await expect.element(screen.getByText(/Partially refreshed/)).toBeVisible();
  await expect.element(screen.getByText(/broken.package/)).toBeVisible();
});

it("asks the chosen Bot to search before drafting without sending the editor or authorizing installation", async () => {
  await using screen = await mount([]);
  await expect.element(screen.getByText("No document packages yet.")).toBeVisible();
  await screen.getByText("Import or create a package").click();
  await screen.getByRole("textbox", { name: "Document package JSON" }).fill("private-draft");
  await screen.getByText("Find or create with a Bot").click();
  const submit = screen.getByRole("button", { name: "Send in chat" });
  await expect.element(submit).toBeDisabled();
  await screen.getByRole("textbox", { name: "What would you like to do?" }).fill("Keep TODO lines");
  await expect.element(submit).toBeDisabled();
  await screen.getByText("Ada", { exact: true }).click();
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValueOnce({ _tag: "Success", value: { outcome: { kind: "success" } } });
  await submit.click();
  await expect.element(screen.getByText(/Request accepted/)).toBeVisible();
  expect(send).toHaveBeenCalledTimes(1);
  const [host, envelope] = send.mock.calls[0]!;
  expect(host).toBe(environmentId);
  expect(envelope.command).toBe("main.send");
  expect(envelope.payload).toEqual({ botId: "a", text: expect.any(String) });
  expect(envelope.payload.text).toContain("Keep TODO lines");
  expect(envelope.payload.text).toContain("Search the extension catalog");
  expect(envelope.payload.text).toContain("installation request");
  expect(envelope.payload.text).not.toContain("document.extract");
  expect(envelope.payload.text).not.toContain("private-draft");
  await expect
    .element(screen.getByRole("textbox", { name: "Document package JSON" }))
    .toHaveValue("private-draft");
  expect(run).toHaveBeenCalledTimes(1);
});

it.each(["permission_denied", "unknown_outcome", "offline"])(
  "keeps the drafting outcome visible without resending after %s",
  async (outcome) => {
    await using screen = await mount([]);
    const toggle = screen.getByText("Find or create with a Bot");
    await toggle.click();
    await screen.getByText("Ada", { exact: true }).click();
    await screen
      .getByRole("textbox", { name: "What would you like to do?" })
      .fill("Remove headings");
    send.mockResolvedValueOnce(
      outcome === "offline"
        ? { _tag: "Failure", cause: new Error("offline") }
        : { _tag: "Success", value: { outcome: { kind: "error", error: { _tag: outcome } } } },
    );
    const submit = screen.getByRole("button", { name: "Send in chat" });
    await submit.click();
    await toggle.click();
    await toggle.click();
    await expect
      .element(
        screen.getByText(outcome === "permission_denied" ? /Request declined/ : /Delivery unknown/),
      )
      .toBeVisible();
    await expect.element(submit).not.toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  },
);

it("locks the draft during a check and drops the old Host’s result after switching", async () => {
  await using screen = await mount([]);
  await screen.getByText("Import or create a package").click();
  await screen.getByRole("button", { name: "Use example" }).click();
  const check = Promise.withResolvers<{ _tag: "Success"; value: DocumentExtensionResponse }>();
  run.mockReturnValueOnce(check.promise);
  await screen.getByRole("button", { name: "Check package" }).click();
  const draft = screen.getByRole("textbox", { name: "Document package JSON" });
  await expect.element(draft).toHaveAttribute("readonly");
  respond({ kind: "catalog", extensions: [] });
  await screen.rerender(
    <GTProvider locale="en" translations={{ en: {} }}>
      <DocumentExtensions environmentId={EnvironmentId.make("other")} />
    </GTProvider>,
  );
  check.resolve({ _tag: "Success", value: trial });
  await expect.element(screen.getByText("No document packages yet.")).toBeVisible();
  await screen.getByText("Import or create a package").click();
  await expect.element(draft).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Install privately" }))
    .not.toBeInTheDocument();
  expect(run.mock.calls.at(-1)?.[0]).toEqual({ environmentId: "other", input: { action: "list" } });
});

it("grants only on a local portrait drop and waits for the new Host revision", async () => {
  await using screen = await mount([entry]);
  await screen.getByText("Plain headings", { exact: true }).click();
  const button = screen.getByRole("button", { name: "Allow Ada" });
  const target = screen.container.querySelector<HTMLElement>("[data-audience-target]")!;
  const dataTransfer = new DataTransfer();
  const sendDrag = (element: Element, type: string) =>
    element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  dataTransfer.setData("application/x-exodus-extension-bot", "a");
  sendDrag(target, "drop");
  expect(run).toHaveBeenCalledTimes(1);
  sendDrag(button.element(), "dragstart");
  await expect.element(screen.getByText("Drop here to allow Ada")).toBeVisible();
  respond({ kind: "catalog", extensions: [{ ...entry, revision: 6, botIds: [BotId.make("a")] }] });
  sendDrag(target, "dragover");
  sendDrag(target, "drop");
  await expect.element(screen.getByRole("button", { name: "Revoke access for Ada" })).toBeVisible();
  expect(run.mock.calls.at(-1)?.[0].input).toEqual({
    action: "grant",
    id: entry.id,
    expectedRevision: 5,
    botId: "a",
  });
});
it("keeps a chosen recipient separate from script installation, activation and grant", async () => {
  scope.mockReturnValue(true);
  run.mockReset();
  const candidate = {
    ...entry,
    installedDigest: null,
    releases: [{ ...release, runtime: "quickjs" as const }],
  };
  respond({ kind: "catalog", extensions: [candidate] });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <DocumentExtensions selectedId={entry.id} environmentId={environmentId} />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Choose Ada for installation" }).click();
  await screen.getByRole("button", { name: "Install", exact: true }).click();
  expect(run).toHaveBeenCalledTimes(1);
  respond({
    kind: "catalog",
    extensions: [{ ...candidate, installedDigest: digest, revision: 6 }],
  });
  await screen.getByRole("button", { name: "Allow new permissions and install" }).click();
  await expect.element(screen.getByRole("button", { name: "Enable" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Allow Ada" })).toBeVisible();
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1]?.[0].input).toEqual({
    action: "install",
    id: entry.id,
    digest,
    expectedRevision: 5,
    acceptScript: true,
  });
});
