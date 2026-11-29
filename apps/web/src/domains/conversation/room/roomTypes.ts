export interface RoomMember {
  readonly botId: string;
  readonly name: string;
  readonly portraitSrc?: string | undefined;
}

export interface RoomDelivery extends RoomMember {
  readonly status:
    | "accepted"
    | "dispatching"
    | "running"
    | "completed"
    | "stopped"
    | "failed"
    | "unknown"
    | "cancelled";
}
