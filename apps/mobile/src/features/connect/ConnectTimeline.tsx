import { useGT } from "gt-react-native";
import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { Text, View } from "react-native";
import type { Contact, Message } from "./connectModel";
import { Portrait, styles, useConnectStyle } from "./ConnectStyle";

export function ConnectTimeline({
  contact,
  rows,
  empty,
}: {
  readonly contact: Contact;
  readonly rows: readonly Message[];
  readonly empty: string;
}) {
  const { colors, fontSize } = useConnectStyle();
  const gt = useGT();
  if (!rows.length)
    return (
      <View
        testID="connect-timeline"
        style={[styles.fill, styles.center, { gap: 18, paddingHorizontal: 24 }]}
      >
        <Portrait name={contact.name} avatar={contact.avatar} size={88} />
        <Text style={[styles.heading, { color: colors.text }]}>{empty}</Text>
      </View>
    );
  return (
    <LegendList
      testID="connect-timeline"
      alignItemsAtEnd
      initialScrollAtEnd
      maintainScrollAtEnd
      extraData={{ colors, fontSize, gt }}
      renderScrollComponent={NativeScrollView}
      style={styles.fill}
      data={rows}
      ListHeaderComponent={
        <Text style={[styles.note, { color: colors.muted, marginVertical: 16 }]}>
          {contact.kind === "main"
            ? gt("Recent messages in this segment")
            : gt("Recent room messages")}
        </Text>
      }
      keyExtractor={(m) => m.id}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 12 }}
      renderItem={({ item }) => (
        <View
          style={{
            marginVertical: 10,
            alignSelf: item.mine ? "flex-end" : "stretch",
            maxWidth: item.mine ? "86%" : "100%",
            gap: 6,
          }}
        >
          {item.author ? (
            <Text style={{ color: colors.accent, fontSize: 14, fontWeight: "600" }}>
              {item.author}
            </Text>
          ) : null}
          <View
            style={
              item.mine
                ? {
                    backgroundColor: colors.bubble,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    borderRadius: 22,
                    borderBottomRightRadius: 7,
                  }
                : undefined
            }
          >
            <Text
              testID={"connect-message-" + item.id}
              selectable
              style={{ fontSize, lineHeight: fontSize * 1.5, color: colors.text }}
            >
              {item.text || gt("Attachment · View on your computer")}
            </Text>
          </View>
          {item.interrupted || item.deliveryProblem ? (
            <Text style={{ color: colors.muted, fontSize: 13 }}>
              {item.interrupted ? gt("Interrupted") : gt("Delivery to some members is unconfirmed")}
            </Text>
          ) : null}
        </View>
      )}
    />
  );
}
