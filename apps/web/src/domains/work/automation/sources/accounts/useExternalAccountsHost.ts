import type { ExternalAccountListResponse } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { listExternalAccounts } from "~/domains/environment/observation/observationQueries";
import {
  reserveGoogleSignInPopup,
  type GoogleSignInPopup,
} from "~/host/identity/googleAuthorizationPopup";
import { useAtomCommand } from "~/rpc/atomHooks";
import { withUiCleanup } from "~/ui/withUiCleanup";

type ExternalAccountList =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | ({ readonly status: "ready" } & typeof ExternalAccountListResponse.Type);

export function useExternalAccountsHost(
  environmentId: EnvironmentId | null,
  onGmailResult: (connected: boolean) => void,
) {
  const listAccounts = useAtomCommand(listExternalAccounts, {
    label: "external-account-list",
    reportFailure: false,
    reportDefect: false,
  });
  const [accountList, setAccountList] = useState<ExternalAccountList>({ status: "loading" });
  const listRequest = useRef<AbortController | null>(null);
  const listMounted = useRef(false);
  const waiting = useRef<string | null>(null);
  const popup = useRef<GoogleSignInPopup | null>(null);

  function reservePopup() {
    popup.current = reserveGoogleSignInPopup(window);
    return popup.current;
  }
  function releasePopup() {
    popup.current?.discard();
    popup.current = null;
  }

  async function refreshAccounts(startedAccount?: string) {
    if (environmentId === null || !listMounted.current) return;
    if (startedAccount) waiting.current = startedAccount;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    if (!waiting.current) setAccountList({ status: "loading" });
    return withUiCleanup(
      async () => {
        const result = await listAccounts(
          { environmentId, input: {} },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (result._tag === "Failure") return setAccountList({ status: "error" });
        const { accounts, gmailDesktop } = result.value;
        setAccountList({ status: "ready", ...result.value });
        const previous = waiting.current;
        waiting.current = gmailDesktop?.waitingFor ?? null;
        if (previous && waiting.current !== previous) {
          const account = accounts.find((candidate) => candidate.accountId === previous);
          if (account?.status !== "revoked") onGmailResult(account?.status === "active");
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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- poll only while the host owns an outstanding Gmail callback
  useEffect(() => {
    if (accountList.status !== "ready" || !accountList.gmailDesktop?.waitingFor) return;
    const timer = window.setTimeout(() => void refreshOnMount(), 2_000);
    return () => window.clearTimeout(timer);
  }, [accountList]);
  return {
    accountList,
    refreshAccounts,
    reservePopup,
    releasePopup,
    isMounted: () => listMounted.current,
  };
}
