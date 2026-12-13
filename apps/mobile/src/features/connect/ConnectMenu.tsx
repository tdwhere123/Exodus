import { useGT } from "gt-react-native";
import IconCheck from "@tabler/icons-react-native/IconCheck";
import IconDeviceDesktop from "@tabler/icons-react-native/IconDeviceDesktop";
import IconPlus from "@tabler/icons-react-native/IconPlus";
import IconSettings from "@tabler/icons-react-native/IconSettings";
import IconUsers from "@tabler/icons-react-native/IconUsers";
import IconX from "@tabler/icons-react-native/IconX";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { useWorkspaceEnvironments } from "../../state/workspace";

import { contactKey, type Contact } from "./connectModel";
import { Portrait, styles, useConnectStyle } from "./ConnectStyle";

export type Menu = "conversations" | "more";

export function ConnectMenu(props: {
  readonly menu: Menu;
  readonly hosts: ReturnType<typeof useWorkspaceEnvironments>;
  readonly selectedHost: EnvironmentId | null;
  readonly contacts: readonly Contact[];
  readonly selected: Contact | null;
  readonly pick: (contact: Contact) => void;
  readonly switchHost: (id: EnvironmentId) => void;
  readonly pair: () => void;
  readonly connections: () => void;
  readonly workspace: () => void;
  readonly close: () => void;
}) {
  const { colors } = useConnectStyle();
  const gt = useGT();
  const [query, setQuery] = useState("");
  const visible = props.contacts.filter((c) =>
    c.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const row = (
    key: string,
    title: string,
    icon: ReactNode,
    press: () => void,
    selected = false,
  ) => (
    <Pressable
      key={key}
      testID={key}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ selected }}
      onPress={press}
      style={({ pressed }) => [
        styles.row,
        {
          paddingHorizontal: 12,
          minHeight: 58,
          borderRadius: 20,
          backgroundColor: pressed || selected ? colors.quiet : colors.canvas,
        },
      ]}
    >
      <View style={[styles.center, { width: 36 }]}>{icon}</View>
      <Text
        style={[
          styles.fill,
          { color: colors.text, fontSize: 17, fontWeight: selected ? "600" : "400" },
        ]}
      >
        {title}
      </Text>
      {selected ? <IconCheck size={19} color={colors.accent} /> : null}
    </Pressable>
  );
  const section = (label: string) => (
    <Text
      style={{
        marginHorizontal: 14,
        marginTop: 22,
        marginBottom: 7,
        color: colors.muted,
        fontSize: 14,
        fontWeight: "500",
      }}
    >
      {label}
    </Text>
  );
  const group = (kind: Contact["kind"], label: string) => {
    const members = visible.filter((c) => c.kind === kind);
    return !members.length ? null : (
      <>
        {section(label)}
        {members.map((c) =>
          row(
            "connect-" + c.kind + "-" + c.id,
            c.name,
            c.kind === "main" ? (
              <Portrait avatar={c.avatar} name={c.name} size={36} />
            ) : (
              <IconUsers color={colors.accent} />
            ),
            () => props.pick(c),
            props.selected !== null && contactKey(c) === contactKey(props.selected),
          ),
        )}
      </>
    );
  };
  const conversations = props.menu === "conversations";
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={props.close}>
      <SafeAreaView
        style={[styles.fill, { backgroundColor: colors.canvas, paddingHorizontal: 12 }]}
      >
        <View style={[styles.row, { padding: 10 }]}>
          <Text
            accessibilityRole="header"
            style={[styles.fill, { color: colors.text, fontSize: 24, fontWeight: "600" }]}
          >
            {conversations ? gt("Conversations") : gt("More")}
          </Text>
          <Pressable
            testID="connect-dismiss"
            accessibilityLabel={gt("Close")}
            accessibilityRole="button"
            style={[styles.icon, { backgroundColor: colors.quiet }]}
            onPress={props.close}
          >
            <IconX size={20} color={colors.text} />
          </Pressable>
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: 24 }}
        >
          {conversations ? (
            <>
              <TextInput
                placeholder={gt("Search neighbors and rooms")}
                placeholderTextColor={colors.muted}
                value={query}
                onChangeText={setQuery}
                autoCorrect={false}
                returnKeyType="search"
                style={{
                  minHeight: 48,
                  borderRadius: 22,
                  paddingHorizontal: 18,
                  marginHorizontal: 6,
                  fontSize: 16,
                  color: colors.text,
                  backgroundColor: colors.quiet,
                }}
              />
              {group("main", gt("Neighbors"))}
              {group("room", gt("Rooms"))}
              {!visible.length ? section(gt("No matching conversations")) : null}
            </>
          ) : (
            <>
              {section(gt("Computers"))}
              {props.hosts.map((host) =>
                row(
                  "connect-host-" + host.environmentId,
                  host.environmentLabel,
                  <IconDeviceDesktop color={colors.text} />,
                  () => props.switchHost(host.environmentId),
                  host.environmentId === props.selectedHost,
                ),
              )}
              {row(
                "connect-pair",
                gt("Connect a computer"),
                <IconPlus color={colors.text} />,
                props.pair,
              )}
              {section("Exodus")}
              {row(
                "connect-settings",
                gt("Manage connections"),
                <IconSettings color={colors.text} />,
                props.connections,
              )}
              {row(
                "connect-workspace",
                gt("Open workspace"),
                <IconDeviceDesktop color={colors.text} />,
                props.workspace,
              )}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
