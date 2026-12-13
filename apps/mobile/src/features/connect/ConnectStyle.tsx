import { isBuiltInBotPortraitId, type BuiltInBotPortraitId } from "@exodus/contracts/bot";
import { Image } from "expo-image";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useControlTheme } from "../../components/ui/useControlTheme";

// Native equivalents of the desktop Ember / dark semantic tokens (web/src/ui/tokens.css).
const paper = {
  canvas: "#f9f7f2",
  surface: "#fcfbf8",
  quiet: "#efeae0",
  text: "#221e19",
  muted: "#71675c",
  accent: "#9a5234",
  action: "#221e19",
  onAction: "#faf8f3",
  bubble: "#ede7dc",
  error: "#b73b33",
};
const night = {
  canvas: "#080808",
  surface: "#161616",
  quiet: "#1f1f1f",
  text: "#eceae4",
  muted: "#a09c94",
  accent: "#82ba9c",
  action: "#eceae4",
  onAction: "#141311",
  bubble: "#1f1f1f",
  error: "#ff8c81",
};
export function useConnectStyle() {
  const { colorScheme, fontSize } = useControlTheme();
  return { colors: colorScheme === "dark" ? night : paper, fontSize: Math.max(fontSize, 16) };
}

// Metro requires static asset references. Never fetch a Host-local path on the phone.
const portraits: Record<BuiltInBotPortraitId, number> = {
  ada: require("../../../../web/src/assets/avatars/middle/ada-headshot.webp"),
  arun: require("../../../../web/src/assets/avatars/middle/arun-headshot.webp"),
  clara: require("../../../../web/src/assets/avatars/middle/clara-headshot.webp"),
  ren: require("../../../../web/src/assets/avatars/middle/ren-headshot.webp"),
  ellis: require("../../../../web/src/assets/avatars/senior/ellis-headshot.webp"),
  hugo: require("../../../../web/src/assets/avatars/senior/hugo-headshot.webp"),
  lan: require("../../../../web/src/assets/avatars/senior/lan-headshot.webp"),
  nila: require("../../../../web/src/assets/avatars/senior/nila-headshot.webp"),
  finn: require("../../../../web/src/assets/avatars/young/finn-headshot.webp"),
  mira: require("../../../../web/src/assets/avatars/young/mira-headshot.webp"),
  noah: require("../../../../web/src/assets/avatars/young/noah-headshot.webp"),
  xi: require("../../../../web/src/assets/avatars/young/xi-headshot.webp"),
};
export function Portrait({
  name,
  avatar,
  size,
}: {
  readonly name: string;
  readonly avatar: string | null;
  readonly size: number;
}) {
  const { colors } = useConnectStyle();
  const id = avatar?.trim().toLowerCase();
  const shape = { width: size, height: size, borderRadius: size / 2 };
  return id && isBuiltInBotPortraitId(id) ? (
    <Image source={portraits[id]} style={shape} accessible={false} />
  ) : (
    <View style={[shape, styles.center, { backgroundColor: colors.bubble }]}>
      <Text style={{ color: colors.accent, fontSize: size * 0.44, fontWeight: "600" }}>
        {Array.from(name.trim())[0]}
      </Text>
    </View>
  );
}

export function Notice({
  title,
  detail,
  action,
  onPress,
}: {
  readonly title: string;
  readonly detail?: string;
  readonly action?: string;
  readonly onPress?: () => void;
}) {
  const { colors } = useConnectStyle();
  return (
    <View style={[styles.fill, styles.center, { paddingHorizontal: 30, gap: 14 }]}>
      <Text style={[styles.heading, { color: colors.text }]}>{title}</Text>
      {detail ? <Text style={[styles.note, { color: colors.muted }]}>{detail}</Text> : null}
      {action && onPress ? (
        <Pressable
          accessibilityRole="button"
          onPress={onPress}
          testID="connect-action"
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: colors.action, opacity: pressed ? 0.75 : 1 },
          ]}
        >
          <Text style={{ fontSize: 16, fontWeight: "600", color: colors.onAction }}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { justifyContent: "center", alignItems: "center" },
  heading: {
    textAlign: "center",
    fontSize: 24,
    letterSpacing: -0.45,
    lineHeight: 32,
    fontWeight: "600",
  },
  note: { textAlign: "center", fontSize: 14, lineHeight: 21 },
  label: { fontSize: 16, fontWeight: "600" },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 22 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  button: { minHeight: 48, borderRadius: 24, justifyContent: "center", paddingHorizontal: 24 },
});
