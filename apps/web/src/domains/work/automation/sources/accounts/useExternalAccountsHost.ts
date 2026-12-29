import {
  makeCreateObservationSubscriptionEnvelope,
  observationSubscriptionVersion,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  GMAIL_CONNECTOR_KIND,
  type ExternalAccountPublic,
  type ExternalAccountListResponse,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { listExternalAccounts } from "~/domains/environment/observation/observationQueries";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import {
  reserveGoogleSignInPopup,
  type GoogleSignInPopup,
} from "~/host/identity/googleAuthorizationPopup";
import { useAtomCommand } from "~/rpc/atomHooks";
import { withUiCleanup } from "~/ui/withUiCleanup";
import {
  canFollowInbox,
  gmailAttemptOutcome,
  inboxIdentity,
  type GoogleAttempt,
  type GmailOutcome,
  type InboxAction,
} from "../externalAccountModel";
import { confirmsSave, matchesCreatedSubscription } from "../../connected/automationEditorSubmit";

type ExternalAccountList =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | ({ readonly status: "ready" } & typeof ExternalAccountListResponse.Type);

type InboxAttempt = {
  readonly envelope: ReturnType<typeof makeCreateObservationSubscriptionEnvelope>;
  readonly result: "saving" | "unknown" | "failed" | ObservationSubscription;
};

export function useExternalAccountsHost(
  environmentId: EnvironmentId | null,
  projection: ObservationProjectionState,
  inboxReady: boolean,
  onResult: (outcome: GmailOutcome, calendar: boolean) => void,
) {
  const dispatch = useExodusDispatchCommand({ reportFailure: false, reportDefect: false });
  const [attempts, setAttempts] = useState<Readonly<Record<string, InboxAttempt>>>({});
  const listAccounts = useAtomCommand(listExternalAccounts, {
    label: "external-account-list",
    reportFailure: false,
    reportDefect: false,
  });
  const [accountList, setAccountList] = useState<ExternalAccountList>({ status: "loading" });
  const listRequest = useRef<AbortController | null>(null);
  const listMounted = useRef(false);
  const waiting = useRef<GoogleAttempt | null>(null);
  const popup = useRef<GoogleSignInPopup | null>(null);
  const subscriptions = Object.values(projection.subscriptions);

  function inboxAction(account: ExternalAccountPublic): InboxAction | null {
    if (!inboxReady || !canFollowInbox(account)) return null;
    const attempt = attempts[account.accountId];
    const result =
      attempt &&
      attempt.envelope.payload.expectedGmailGrantRevision === account.gmailGrantRevision &&
      attempt.envelope.payload.credentialScopeKey === account.credentialScopeKey
        ? attempt.result
        : undefined;
    if (result === "saving") return result;
    // A receipt bridges projection lag only. A later pause, revocation or deletion wins.
    if (
      typeof result === "object" &&
      observationSubscriptionVersion(projection, result.subscriptionId) < result.version
    )
      return result.status === "paused" ? "paused" : "saved";
    const expected = inboxIdentity(account);
    const existing = subscriptions.find((sub) => matchesCreatedSubscription(sub, expected));
    if (existing) return existing.status === "paused" ? "paused" : null;
    return typeof result === "string" ? result : "follow";
  }

  async function followInbox(account: ExternalAccountPublic, requestId?: string) {
    const action = inboxAction(account);
    if (
      environmentId === null ||
      account.gmailGrantRevision == null ||
      (action !== "follow" && action !== "unknown" && action !== "failed")
    )
      return;
    const previous = attempts[account.accountId];
    const envelope =
      action === "unknown" && previous
        ? previous.envelope
        : makeCreateObservationSubscriptionEnvelope({
            ...inboxIdentity(account),
            expectedGmailGrantRevision: account.gmailGrantRevision,
            requestId: requestId ?? newExodusRequestId(),
          });
    function record(result: InboxAttempt["result"]) {
      setAttempts((current) => ({
        ...current,
        [account.accountId]: { envelope, result },
      }));
    }
    record("saving");
    const result = await dispatch(environmentId, envelope).catch(() => null);
    if (!listMounted.current) return;
    const receipt = result?._tag === "Success" ? result.value : null;
    if (!confirmsSave(receipt, envelope) || receipt.command !== envelope.command) {
      record("unknown");
    } else {
      record(receipt.outcome.kind !== "success" ? "failed" : receipt.outcome.value.subscription);
    }
  }

  function reservePopup() {
    popup.current = reserveGoogleSignInPopup(window);
    return popup.current;
  }
  function releasePopup() {
    popup.current?.discard();
    popup.current = null;
  }

  async function refreshAccounts(startedAccount?: GoogleAttempt) {
    if (environmentId === null || !listMounted.current) return;
    if (startedAccount) waiting.current = startedAccount;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    if (
      !waiting.current &&
      !(
        accountList.status === "ready" &&
        (accountList.gmailDesktop?.waitingFor || accountList.calendarDesktop?.waitingFor)
      )
    )
      setAccountList({ status: "loading" });
    return withUiCleanup(
      async () => {
        const result = await listAccounts(
          { environmentId, input: {} },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (result._tag === "Failure") return setAccountList({ status: "error" });
        const { accounts, gmailDesktop, calendarDesktop } = result.value;
        setAccountList({ status: "ready", ...result.value });
        const previous = waiting.current;
        if (
          previous &&
          (previous.calendar ? calendarDesktop : gmailDesktop)?.waitingFor !== previous.accountId
        ) {
          waiting.current = null;
          const account = accounts.find((candidate) => candidate.accountId === previous.accountId);
          if (account?.status !== "revoked") {
            const outcome = previous.calendar
              ? account?.status === "active" &&
                account.connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND
                ? "connected"
                : "failed"
              : gmailAttemptOutcome(
                  previous.previous,
                  account?.connectorKind === GMAIL_CONNECTOR_KIND ? account : undefined,
                );
            const intent = previous.inbox;
            const follow = !!(
              intent &&
              account &&
              !previous.calendar &&
              outcome === "connected" &&
              canFollowInbox(account, intent)
            );
            onResult(
              intent && outcome === "connected" && !follow ? "mismatched" : outcome,
              previous.calendar,
            );
            if (follow && account && intent) await followInbox(account, intent.requestId);
          }
        }
      },
      () => {
        if (listRequest.current === controller) listRequest.current = null;
      },
    );
  }

  const refreshOnMount = useEffectEvent(refreshAccounts);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads a host account list and cancels ownership on unmount
  useEffect(() => {
    listMounted.current = true;
    void refreshOnMount();
    return () => {
      listMounted.current = false;
      popup.current?.discard();
      popup.current = null;
      listRequest.current?.abort();
      listRequest.current = null;
    };
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- poll only while the host owns an outstanding Google callback
  useEffect(() => {
    if (
      accountList.status !== "ready" ||
      !(accountList.gmailDesktop?.waitingFor || accountList.calendarDesktop?.waitingFor)
    )
      return;
    const timer = window.setTimeout(() => void refreshOnMount(), 2_000);
    return () => window.clearTimeout(timer);
  }, [accountList]);
  return {
    accountList,
    inboxAction,
    followInbox,
    subscriptions,
    savingInbox: Object.values(attempts).some((attempt) => attempt.result === "saving"),
    refreshAccounts,
    reservePopup,
    releasePopup,
    isMounted: () => listMounted.current,
  };
}
