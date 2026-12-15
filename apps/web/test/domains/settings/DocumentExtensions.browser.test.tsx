import type {
  DocumentExtensionResponse,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../render";
import { DocumentExtensions } from "~/domains/settings/extensions/DocumentExtensions";
import "~/index.css";

const { run, scope, send } = vi.hoisted(() => ({ run: vi.fn(), scope: vi.fn(), send: vi.fn() }));
vi.mock("~/rpc/atomHooks", () => ({ useAtomCommand: () => run }));
vi.mock("~/environments/access", () => ({ useEnvironmentScope: scope }));
vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => EnvironmentId.make("study"),
  useEnvironment: () => ({ label: "Study", connection: { phase: "connected" } }),
}));
vi.mock("~/environments/exodus", () => ({
  useExodusDispatchCommand: () => send,
  newExodusRequestId: () => "draft-document-package",
  useExodusDomainProjection: () => ({
    status: "ready",
    state: {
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

it("checks exactly the edited draft and requires an explicit private installation", async () => {
  await page.viewport(360, 640);
  await using screen = await mount([]);
  await expect.element(screen.getByText("No document packages yet.")).toBeVisible();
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
  await expect.element(screen.getByText("Private")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Enable" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
});

it("uses Host revisions for Bot access and version changes, and refreshes on unknown outcome", async () => {
  const next = { ...release, digest: "b".repeat(64), version: "2.0.0" };
  const current = { ...entry, enabled: true, releases: [next, release] };
  await using screen = await mount([current]);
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
  await expect.element(screen.getByRole("button", { name: "Roll back" })).toBeVisible();
});

it("discards a checked package without publishing or installing it", async () => {
  await using screen = await mount([]);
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
  await expect.element(screen.getByText(/Managing packages requires/)).toBeVisible();
  expect(run).not.toHaveBeenCalled();
});

it("sends only the request and public example to the chosen Bot, without installing the reply", async () => {
  await using screen = await mount([]);
  await expect.element(screen.getByText("No document packages yet.")).toBeVisible();
  await screen.getByRole("textbox", { name: "Document package JSON" }).fill("private-draft");
  await screen.getByText("Ask a Bot to draft a package").click();
  const submit = screen.getByRole("button", { name: "Send request to Main" });
  await expect.element(submit).toBeDisabled();
  await screen
    .getByRole("textbox", { name: "What should the package do?" })
    .fill("Keep TODO lines");
  await expect.element(submit).toBeDisabled();
  await screen.getByRole("combobox", { name: "Drafting Bot" }).selectOptions("a");
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValueOnce({ _tag: "Success", value: { outcome: { kind: "success" } } });
  await submit.click();
  await expect.element(screen.getByText(/Request accepted/)).toBeVisible();
  expect(send).toHaveBeenCalledTimes(1);
  const [host, envelope] = send.mock.calls[0]!;
  expect(host).toBe(environmentId);
  expect(envelope.command).toBe("main.send");
  expect(envelope.payload).toEqual({ botId: "a", documentDraft: true, text: expect.any(String) });
  expect(envelope.payload.text).toContain("Keep TODO lines");
  expect(envelope.payload.text).toContain("document.extract");
  expect(envelope.payload.text).toContain('"tests"');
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
    const toggle = screen.getByText("Ask a Bot to draft a package");
    await toggle.click();
    await screen.getByRole("combobox", { name: "Drafting Bot" }).selectOptions("a");
    await screen
      .getByRole("textbox", { name: "What should the package do?" })
      .fill("Remove headings");
    send.mockResolvedValueOnce(
      outcome === "offline"
        ? { _tag: "Failure", cause: new Error("offline") }
        : { _tag: "Success", value: { outcome: { kind: "error", error: { _tag: outcome } } } },
    );
    const submit = screen.getByRole("button", { name: "Send request to Main" });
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
  await expect.element(draft).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Install privately" }))
    .not.toBeInTheDocument();
  expect(run.mock.calls.at(-1)?.[0]).toEqual({ environmentId: "other", input: { action: "list" } });
});
