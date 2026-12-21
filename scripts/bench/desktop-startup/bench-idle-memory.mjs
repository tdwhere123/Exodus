// Linux process metrics: each current descendant once. SQLite worker_threads share server RSS.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { verifyInstalledBenchmarkRenderer } from "./bench-installed-renderer.mjs";
import { packagedHostContext } from "../desktop-idle/idle-owned-host.mjs";
import {
  atStage,
  machine,
  noteTerminalExit,
  pathToFileURL,
  report,
  runProbe,
} from "./bench-startup-options.mjs";
import { withDesktop, withServer } from "./bench-startup.mjs";
import {
  capturePair,
  confirmExit,
  observeTerminalCloseSockets,
  requireMainReceipts,
  requireOwnedHost,
  terminalFeed,
  waitForOriginalExit,
} from "../desktop-idle/idle-terminal-witness.mjs";
const { readFile, readdir } = NodeFSP;
const path = NodePath;
const { setTimeout: sleep } = NodeTimersPromises;
const field = (s, k) => {
  const m = new RegExp("^" + k + ":\\s+(\\d+) kB$", "m").exec(s);
  return m ? Number(m[1]) : null;
};
export function processIdentity(stat) {
  const end = stat.lastIndexOf(") ");
  if (end < 0) throw Error("Invalid /proc/stat");
  const p = stat.slice(end + 2).split(" ");
  return { ppid: Number(p[1]), start: p[19] };
}
async function proc(p, key) {
  return readFile("/proc/" + p + "/" + key, "utf8");
}
export async function sampleProcesses(root, rootRole, electronRoles = new Map()) {
  if (machine.platform !== "linux")
    return {
      status: "unsupported",
      reason:
        "requires Linux procfs; do not equate a Windows working set or macOS footprint with Linux RSS/PSS",
    };
  const roles = Object.create(null),
    pending = [{ pid: root, parent: 0 }],
    seen = new Set(),
    issues = [];
  // Some Linux sandboxes do not implement /proc/<pid>/task/<tid>/children.
  // Build just the pid/ppid/start index; only read argv and memory for the owned subtree.
  const children = new Map(),
    ident = new Map();
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const id = Number(entry);
    try {
      const x = processIdentity(await proc(id, "stat"));
      ident.set(id, x);
      const siblings = children.get(x.ppid) ?? [];
      siblings.push(id);
      children.set(x.ppid, siblings);
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ESRCH") issues.push("incomplete_process_index");
    }
  }
  let n = 0,
    pssAvailable = true,
    totalRss = 0,
    totalPss = 0;
  while (pending.length) {
    const { pid, parent } = pending.pop();
    if (seen.has(pid)) continue;
    seen.add(pid);
    try {
      const before = processIdentity(await proc(pid, "stat"));
      if (ident.get(pid)?.start !== before.start || (parent && before.ppid !== parent)) {
        issues.push("child_reparented");
        continue;
      }
      const tids = await readdir("/proc/" + pid + "/task");
      const kids = children.get(pid) ?? [];
      const cmd = (await proc(pid, "cmdline")).split("\0");
      const role =
        pid === root
          ? rootRole
          : (electronRoles.get(pid) ??
            (cmd.some((v) => /(^|[\\/])bin\.mjs$|server\.asar[\\/]/.test(v))
              ? "server"
              : cmd.some((v) => v === "--type=renderer")
                ? "renderer"
                : cmd.some((v) => v === "--type=gpu-process")
                  ? "gpu"
                  : cmd.some((v) => v.startsWith("--type="))
                    ? "electron-utility"
                    : "other-owned"));
      let rollup;
      try {
        rollup = await proc(pid, "smaps_rollup");
      } catch {
        /* RSS fallback; do not invent PSS */
      }
      const rss =
        (rollup ? field(rollup, "Rss") : null) ?? field(await proc(pid, "status"), "VmRSS");
      const pss = rollup ? field(rollup, "Pss") : null;
      const after = processIdentity(await proc(pid, "stat"));
      if (after.start !== before.start || after.ppid !== before.ppid) {
        issues.push("pid_identity_changed");
        continue;
      }
      for (const child of kids) pending.push({ pid: child, parent: pid });
      if (rss === null) {
        issues.push("rss_unavailable");
        continue;
      }
      n++;
      const row = (roles[role] ??= { processes: 0, threads: 0, rssKiB: 0, pssKiB: 0 });
      row.processes++;
      row.threads += tids.length;
      row.rssKiB += rss;
      totalRss += rss;
      if (pss === null) {
        pssAvailable = false;
        row.pssKiB = null;
      } else {
        totalPss += pss;
        if (row.pssKiB !== null) row.pssKiB += pss;
      }
    } catch {
      issues.push(pid === root ? "root_gone_or_unreadable" : "child_gone_or_unreadable");
    }
  }
  return {
    status: n > 0 && !issues.length ? "measured" : "partial",
    processes: n,
    roles,
    totalRssKiB: n ? totalRss : null,
    totalPssKiB: n && pssAvailable ? totalPss : null,
    issues: [...new Set(issues)],
  };
}
// Declarative fixture only: stable visible selectors and exact four distinct active conversation markers.
// A terminal must produce an additional actual terminal surface ID. Closing must remove those IDs.
export function validateJourney(spec) {
  if (
    !Array.isArray(spec.conversations) ||
    spec.conversations.length !== 4 ||
    new Set(spec.conversations.map((c) => c.markerText)).size !== 4 ||
    spec.conversations.some((c) => !c.open || !c.markerText)
  )
    throw Error("Four distinct synthetic conversation message markers required");
  if (
    !Array.isArray(spec.terminals) ||
    spec.terminals.length !== 2 ||
    spec.terminals.some((t) => !t.open || !t.focus || !t.closeView) ||
    !spec.idleReady
  )
    throw Error("Two real terminals (open, focus and closeView) and idleReady required");
}
// Only a failed surface check may ask whether the panel existed. A wedged CDP transport
// must not replace the first failure with the outer process timeout.
export async function terminalPanelMissing(terminal, wait = sleep) {
  const deadline = new AbortController();
  try {
    return await Promise.race([
      wait(350, false, { signal: deadline.signal }),
      Promise.resolve()
        .then(() => terminal.count())
        .then((count) => count === 0),
    ]);
  } catch {
    return false;
  } finally {
    deadline.abort();
  }
}
export async function exercise(page, spec, native) {
  validateJourney(spec);
  const witnessStep = (stage, operation) => (native ? atStage(stage, operation) : operation());
  if (native)
    await witnessStep("b8-terminal-history-receipts", () =>
      requireMainReceipts(spec, native.histories),
    );
  const timeout = 8000;
  const click = (sel) =>
    sel === "key:Control+j"
      ? page.keyboard.press("Control+j")
      : page.locator(sel).click({ timeout });
  // Optional fixture preparation acts through the actual UI after the pristine 60s sample.
  for (const step of spec.prepare ?? []) {
    if (typeof step.click === "string") await click(step.click);
    else if (typeof step.fill === "string" && typeof step.text === "string")
      await page.locator(step.fill).fill(step.text, { timeout });
    else throw Error("Invalid local fixture setup step");
  }
  const timeline = page.locator('[data-slot="conversation-timeline"]:visible');
  await witnessStep("b8-terminal-visible-histories", async () => {
    for (const c of spec.conversations) {
      await click(c.open);
      await timeline
        .getByText(c.markerText, { exact: true })
        .waitFor({ state: "visible", timeout });
    }
  });
  const terminal = page.locator(
    '[data-slot="terminal-resource-view"][data-visible="true"]:visible',
  );
  const opened = [];
  for (const [i, t] of spec.terminals.entries()) {
    const openingStage = (phase) => `b8-terminal-${i === 0 ? "first" : "second"}-${phase}`;
    if (native) {
      await witnessStep(openingStage("route"), async () => {
        await click(spec.conversations[i].open);
        await timeline
          .getByText(spec.conversations[i].markerText, { exact: true })
          .waitFor({ state: "visible", timeout });
      });
    }
    await witnessStep(openingStage("keyboard"), async () => {
      if (t.openMenu) await click(t.openMenu);
      await click(t.open);
    });
    const surface = terminal.locator("[data-terminal-surface]");
    let mountStage = openingStage("surface");
    await witnessStep(
      () => mountStage,
      async () => {
        try {
          await surface.waitFor({ state: "visible", timeout });
        } catch (error) {
          if (native && (await terminalPanelMissing(terminal))) mountStage = openingStage("view");
          throw error;
        }
      },
    );
    await witnessStep(openingStage("live"), () =>
      terminal
        .locator('[data-slot="terminal-status-dot"][data-status="live"]')
        .waitFor({ state: "visible", timeout }),
    );
    const id = await witnessStep(openingStage("surface"), () =>
      surface.getAttribute("data-terminal-surface"),
    );
    await witnessStep("b8-terminal-identity", () => {
      if (!id || opened.includes(id))
        throw Error("Expected a new live terminal identity, not a tab switch");
    });
    opened.push(id);
    if (native && t.detach) {
      // Close presentation only. No other active Main should inherit this open view.
      await witnessStep("b8-terminal-detach", async () => {
        await click(t.closeView);
        await terminal.locator("[data-terminal-surface]").waitFor({ state: "hidden", timeout });
      });
    }
  }
  const feed = native ? terminalFeed(native) : null;
  const frame = feed ? await witnessStep("b8-terminal-metadata", () => feed.snapshot()) : null;
  const pair = native
    ? await witnessStep("b8-terminal-ownership", () =>
        capturePair(
          native.host,
          opened.map((terminalId, i) => ({ terminalId, threadId: native.histories[i].threadId })),
          frame,
        ),
      )
    : null;
  for (let i = 1; i >= 0; i--) {
    const t = spec.terminals[i];
    await witnessStep("b8-terminal-refocus", async () => {
      if (native) {
        await click(spec.conversations[i].open);
        await timeline
          .getByText(spec.conversations[i].markerText, { exact: true })
          .waitFor({ state: "visible", timeout });
      }
      await click(t.focus);
      await terminal
        .locator('[data-slot="terminal-status-dot"][data-status="live"]')
        .waitFor({ state: "visible", timeout });
      if (
        (await terminal
          .locator("[data-terminal-surface]")
          .getAttribute("data-terminal-surface")) !== opened[i]
      )
        throw Error("Wrong terminal selected for shutdown");
    });
    const terminate = () =>
      terminal.getByRole("button", { name: "Terminate session", exact: true }).click({ timeout });
    if (native) {
      const prefix = i === 1 ? "b8-terminal-exit-b-" : "b8-terminal-exit-a-";
      const exitStep = (stage, operation) =>
        witnessStep(
          typeof stage === "function" ? () => prefix + stage() : prefix + stage,
          operation,
        );
      native.socketObserver?.disarm();
      const exitEvidence = {};
      const clickWithWitness = () => {
        native.socketObserver?.arm(page, native.origin, pair[i]);
        return terminate();
      };
      const event = await feed
        .waitForExit(frame.managerId, pair[i], clickWithWitness, exitStep, exitEvidence)
        .catch((error) => {
          noteTerminalExit(error, exitEvidence, native.socketObserver?.receipt());
          throw error;
        });
      await exitStep("kernel", () => waitForOriginalExit(pair[i].pid, pair[i].start));
      await exitStep("survivor", () =>
        confirmExit(native.host, pair[i], event, i === 1 ? pair[0] : null),
      );
      await exitStep("view", async () => {
        // The verified close may have already unmounted the resource; never close its replacement.
        if (
          (await terminal
            .locator("[data-terminal-surface]")
            .getAttribute("data-terminal-surface", { timeout: 250 })
            .catch((e) => {
              if (e.name !== "TimeoutError") throw e;
              return null;
            })) === opened[i]
        )
          await click(t.closeView);
      });
    } else {
      await terminate();
      await terminal
        .locator('[data-slot="terminal-status-dot"][data-status="exited"]')
        .waitFor({ state: "visible", timeout });
      await click(t.closeView);
    }
  }
  await witnessStep("b8-terminal-return-idle", async () => {
    for (const c of [...spec.conversations].reverse()) if (c.close) await click(c.close);
    if (spec.returnIdle === "activity:empty-attention") {
      // Settings is only an overlay. Replace the active conversation via an actual dock action.
      const workbench = page.getByRole("button", { name: "Workbench", exact: true });
      if ((await workbench.getAttribute("aria-pressed")) === "false")
        await workbench.click({ timeout });
      const resourceTabs = page.getByRole("tablist", { name: "Resources", exact: true });
      await resourceTabs
        .locator('xpath=ancestor::*[@data-connected="tabbar-shell"][1]')
        .getByRole("button", { name: "Add view", exact: true })
        .click({ timeout });
      await page.getByRole("menuitem", { name: "Pending", exact: true }).click({ timeout });
      await resourceTabs
        .getByRole("tab", { name: "Attention", exact: true })
        .click({ button: "right", timeout });
      await page
        .getByRole("menu", { name: "Tab layout actions", exact: true })
        .getByRole("menuitem", { name: "Move to activity", exact: true })
        .click({ timeout });
    } else if (spec.returnIdle) await click(spec.returnIdle);
    await page.locator(spec.idleReady).waitFor({ state: "visible", timeout });
    if (native) {
      if ((await terminal.count()) !== 0)
        throw Error("Terminal still visible after returning to idle");
      for (const c of spec.conversations)
        if (await timeline.getByText(c.markerText, { exact: true }).isVisible())
          throw Error("Main history still visible after returning idle");
    }
  });
  return {
    distinctRenderedConversations: 4,
    distinctLiveTerminals: 2,
    observedExitedTerminals: 2,
    closedViews: true,
    terminalExitEvidence: native
      ? "matched authorized close receipts and disappearance of both original native identities"
      : "visible product status after Terminate session; not an OS-level PTY receipt",
    durableMainHistories: native ? 4 : 0,
    osConfirmedTerminalExits: native ? 2 : 0,
  };
}
const classifyElectron = (type) =>
  ({ Browser: "electron-main", Tab: "renderer", GPU: "gpu", Utility: "electron-utility" })[type] ??
  "electron-other";
export async function memory(args, { withWorkload } = {}) {
  if (args.nativeWorkload || withWorkload) {
    await atStage("workload-preflight", async () => {
      if (
        machine.platform !== "linux" ||
        args.mode !== "desktop" ||
        !args.workload ||
        !args.executable ||
        args.desktopMain ||
        Number(process.env.EXODUS_BENCH_SUPERVISOR_PID) !== process.ppid
      )
        throw Error(
          "Native workload requires the bounded Linux supervisor, packaged executable and workload specification",
        );
      args = { ...args, nativeWorkload: true };
      withWorkload ??= (await import("../desktop-idle/idle-main-session.mjs")).withMainHistories;
      if (typeof withWorkload !== "function") throw Error("Native workload fixture is unavailable");
    });
  }
  let artifactSha256;
  let samples = [],
    groups = [],
    issues = [];
  for (let run = 1; run <= args.runs; run++) {
    const measure = async (context) => {
      const initialStart =
        machine.platform === "linux"
          ? processIdentity(await proc(context.pid, "stat")).start
          : null;
      const take = async (scenario) => {
        await sleep(args.idleSeconds * 1000);
        if (
          !context.isRunning() ||
          (initialStart !== null &&
            processIdentity(await proc(context.pid, "stat")).start !== initialStart)
        )
          throw Error("Owned root exited or was replaced before memory sample");
        const metricRoles = context.app
          ? new Map(
              (
                await context.app.evaluate(({ app }) =>
                  app.getAppMetrics().map((x) => ({ pid: x.pid, type: x.type })),
                )
              ).map((x) => [x.pid, classifyElectron(x.type)]),
            )
          : new Map();
        const data = await sampleProcesses(
          context.pid,
          context.app ? "electron-main" : "server",
          metricRoles,
        );
        if (data.status !== "measured") issues.push(scenario + ": " + data.status);
        groups.push({ run, scenario, ...data });
        if (data.totalRssKiB != null)
          samples.push({
            run,
            scenario,
            name: "ownedProcessRssSum",
            unit: "KiB",
            value: data.totalRssKiB,
          });
        if (data.totalPssKiB != null)
          samples.push({
            run,
            scenario,
            name: "ownedProcessPss",
            unit: "KiB",
            value: data.totalPssKiB,
          });
      };
      if (withWorkload)
        await atStage("renderer-verification", () => verifyInstalledBenchmarkRenderer(context));
      await atStage("idle-sample", () => take("cold-idle"));
      if (context.page && args.workload) {
        const spec = await atStage("workload-spec", async () =>
          JSON.parse(await readFile(args.workload, "utf8")),
        );
        if (withWorkload) {
          if (
            machine.platform !== "linux" ||
            !(await context.app.evaluate(({ app }) => app.isPackaged))
          )
            throw Error("Verified native workload requires packaged Linux app");
          const desktop = { pid: context.pid, start: initialStart };
          let proof,
            invoked = false;
          const verifiedContext = await atStage("host-identity", () =>
            packagedHostContext(context, args.repo, desktop),
          );
          await atStage(
            () => (proof ? "workload-cleanup" : "main-histories"),
            () =>
              withWorkload(verifiedContext, async (native) => {
                if (invoked) throw Error("Main fixture must run exactly once per profile");
                invoked = true;
                await atStage("host-identity", async () => {
                  const owner = await verifiedContext.verifyOwnedHost();
                  if (owner.pid !== native.host.pid || owner.start !== native.host.start)
                    throw Error("Main and terminal use different hosts");
                  await requireOwnedHost(desktop, native.host);
                });
                try {
                  proof = await atStage("terminal-journey", () =>
                    exercise(context.page, spec, {
                      ...native,
                      origin: verifiedContext.origin,
                      socketObserver: context.socketObserver,
                    }),
                  );
                } finally {
                  context.socketObserver?.dispose();
                }
              }),
          );
          await atStage("workload-cleanup", () => {
            if (!proof) throw Error("Main/terminal fixture did not finish");
          });
          groups.push({ run, scenario: "post-work-journey", proof });
        } else {
          const proof = await atStage("terminal-journey", () => exercise(context.page, spec));
          groups.push({ run, scenario: "post-work-journey", proof });
          issues.push(
            "selector-only replay: persisted Main histories and native PTY identities were not independently verified",
          );
        }
        await atStage("idle-sample", () => take("post-work-idle"));
      } else
        issues.push(
          "post-work requires a verified local four-conversation / two-terminal fixture and desktop",
        );
      if (!context.app) issues.push("server-only; not whole desktop");
      return context.artifactSha256;
    };
    artifactSha256 =
      args.mode === "server"
        ? await atStage("server-readiness", () => withServer(args, measure))
        : await withDesktop(
            {
              ...args,
              ...(args.nativeWorkload ? { observeSockets: observeTerminalCloseSockets } : {}),
            },
            measure,
          );
  }
  if (args.idleSeconds !== 60) issues.push("idle period is not the required 60 seconds");
  return {
    ...report("idle-memory", args, samples),
    status: issues.length ? "partial" : "measured",
    prerequisites: [...new Set(issues)],
    artifactSha256,
    groups,
    idleSeconds: args.idleSeconds,
    accounting:
      "RSS summed across owned processes double-counts shared pages; PSS separately apportions shared pages. SQLite worker_threads are in server process RSS. Terminal UI close does not imply a PTY exited.",
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runProbe("idle-memory", memory);
}
