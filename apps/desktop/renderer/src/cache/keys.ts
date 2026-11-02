/** Query key factory — single server-projection namespace. */
export const queryKeys = {
  snapshot: ["server", "snapshot"] as const,
  roomMessages: (roomId: string) => ["server", "messages", roomId] as const,
};
