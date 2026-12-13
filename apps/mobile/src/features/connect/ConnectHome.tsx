import { useGT } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useNavigation } from "@react-navigation/native";
import IconArrowLeft from "@tabler/icons-react-native/IconArrowLeft";
import IconDots from "@tabler/icons-react-native/IconDots";
import IconMenu2 from "@tabler/icons-react-native/IconMenu2";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";
import { Keyboard, Pressable, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";

import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useConnectionsReady, useWorkspaceEnvironments } from "../../state/workspace";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { ConnectConversation } from "./ConnectConversation";
import { ConnectMenu, type Menu } from "./ConnectMenu";
import { contactKey, contactsFor } from "./connectModel";
import { Notice, styles, useConnectStyle } from "./ConnectStyle";
import { streams, useConnectDrafts } from "./useConnectDrafts";

const idle = Atom.make(AsyncResult.initial<DomainProjectionState>());

export function ConnectHome({ onWorkspace }: { readonly onWorkspace: () => void }) {
  const navigation = useNavigation();
  const { colors } = useConnectStyle();
  const gt = useGT();
  const ready = useConnectionsReady();
  const hosts = useWorkspaceEnvironments();
  const retry = useRetryEnvironment();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [hostId, setHostId] = useState<EnvironmentId | null>(null);
  const [choices, setChoices] = useState<ReadonlyMap<EnvironmentId, string>>(new Map());
  const drafts = useConnectDrafts();
  // Do not follow a reorder, disconnect or removal to a different computer.
  if (ready && hostId === null && hosts.length === 1) setHostId(hosts[0]!.environmentId);
  const host = hosts.find((h) => h.environmentId === hostId);
  const connected = host?.isEnabled && host.connectionState === "connected";
  const read = useEnvironmentScope(hostId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(hostId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(hostId, AuthOrchestrationOperateScope);
  const projection = useAtomValue(
    connected && read && hostId
      ? streams.domainProjection({ environmentId: hostId, input: {} })
      : idle,
  );
  const state =
    connected &&
    read &&
    projection._tag === "Success" &&
    !projection.value.resync &&
    projection.value.cursor !== null
      ? projection.value
      : null;
  const contacts = state ? contactsFor(state) : [];
  const selectedKey = hostId ? choices.get(hostId) : undefined;
  const selected = selectedKey
    ? contacts.find((c) => contactKey(c) === selectedKey)
    : contacts.find((c) => c.kind === "main" && c.primary);
  // Pin the first confirmed Main too: changing the desktop's default cannot retarget a draft.
  if (selected && hostId && !selectedKey)
    setChoices(new Map(choices).set(hostId, contactKey(selected)));
  const show = (next: Menu) => {
    Keyboard.dismiss();
    setMenu(next);
  };
  const pair = () => {
    setMenu(null);
    navigation.navigate("ConnectionsNew");
  };
  const manage = () => {
    setMenu(null);
    navigation.navigate("Connections");
  };
  const title = selected?.name ?? "Exodus";
  const body = () => {
    if (!ready) return <Notice title={gt("Loading connections…")} />;
    if (!hosts.length)
      return (
        <Notice
          title={gt("Pick up where you left off")}
          detail={gt(
            "Get a pairing code in Exodus on your computer to continue the same conversation here.",
          )}
          action={gt("Connect a computer")}
          onPress={pair}
        />
      );
    if (!host || !hostId)
      return (
        <Notice
          title={gt("Choose a computer")}
          action={gt("Show computers")}
          onPress={() => show("more")}
        />
      );
    if (!connected)
      return (
        <Notice
          title={gt("Not connected")}
          detail={host.environmentLabel}
          action={!host.isEnabled ? gt("Enable connection") : gt("Reconnect")}
          onPress={() => void retry(host.environmentId)}
        />
      );
    if (denied || projection._tag === "Failure")
      return (
        <Notice
          title={
            denied ? gt("No permission to view conversations") : gt("Couldn’t sync conversations")
          }
          action={gt("Manage connections")}
          onPress={manage}
        />
      );
    if (!read || !state) return <Notice title={gt("Syncing conversations…")} />;
    if (!contacts.length)
      return (
        <Notice
          title={gt("No neighbors yet")}
          detail={gt("Create your first neighbor on your computer, then come back here.")}
        />
      );
    if (!selected)
      return (
        <Notice
          title={gt("Choose a conversation")}
          action={gt("Show conversations")}
          onPress={() => show("conversations")}
        />
      );
    const key = contactKey(selected);
    return (
      <ConnectConversation
        key={JSON.stringify([hostId, key])}
        state={state}
        contact={selected}
        environmentId={hostId}
        canOperate={operate}
        editor={drafts(hostId, key)}
      />
    );
  };
  return (
    <SafeAreaView testID="connect-home" style={[styles.fill, { backgroundColor: colors.canvas }]}>
      <NativeStackScreenOptions options={{ headerShown: false }} />
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        <View style={[styles.row, { paddingHorizontal: 16, paddingVertical: 8 }]}>
          <Pressable
            accessibilityLabel={gt("Switch conversation")}
            accessibilityRole="button"
            testID="connect-menu"
            style={styles.icon}
            onPress={() => show(contacts.length ? "conversations" : "more")}
          >
            <IconMenu2 color={colors.text} size={23} strokeWidth={1.8} />
          </Pressable>
          <View style={[styles.fill, styles.center, { gap: 2 }]}>
            <Text
              testID="connect-title"
              accessibilityRole="header"
              accessibilityLabel={title}
              numberOfLines={1}
              style={[styles.label, { color: colors.text }]}
            >
              {title}
            </Text>
            {host ? (
              <Text
                testID={state ? "connect-active-host-" + host.environmentId : undefined}
                numberOfLines={1}
                style={{ color: colors.muted, fontSize: 12 }}
              >
                {host.environmentLabel}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityLabel={gt("More")}
            accessibilityRole="button"
            testID="connect-more"
            style={styles.icon}
            onPress={() => show("more")}
          >
            <IconDots color={colors.text} size={23} strokeWidth={1.8} />
          </Pressable>
        </View>
        {body()}
      </KeyboardAvoidingView>
      {menu && (
        <ConnectMenu
          menu={menu}
          hosts={hosts}
          selectedHost={hostId}
          contacts={contacts}
          selected={selected ?? null}
          pick={(c) => {
            if (hostId) setChoices(new Map(choices).set(hostId, contactKey(c)));
            setMenu(null);
          }}
          switchHost={(id) => {
            setHostId(id);
            setMenu(null);
          }}
          pair={pair}
          connections={manage}
          workspace={onWorkspace}
          close={() => setMenu(null)}
        />
      )}
    </SafeAreaView>
  );
}

export function BackToConversations({ onPress }: { readonly onPress: () => void }) {
  const { colors } = useConnectStyle();
  const gt = useGT();
  return (
    <Pressable
      testID="connect-back"
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.row, { minHeight: 48, paddingHorizontal: 18, backgroundColor: colors.canvas }]}
    >
      <IconArrowLeft size={19} color={colors.text} />
      <Text style={[styles.label, { color: colors.text }]}>{gt("Back to conversations")}</Text>
    </Pressable>
  );
}
