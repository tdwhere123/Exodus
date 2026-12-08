export interface RoomMemberOpticalCenter {
  readonly x: number;
  readonly y: number;
}

export interface RoomMember {
  readonly botId: string;
  readonly name: string;
  readonly portraitSrc?: string | undefined;
  readonly opticalCenter?: RoomMemberOpticalCenter | undefined;
}

export interface RoomDelivery extends RoomMember {
  readonly status:
    | "accepted"
    | "dispatching"
    | "queued"
    | "awaiting_approval"
    | "running"
    | "using_tool"
    | "replying"
    | "waiting"
    | "completed"
    | "stopped"
    | "failed"
    | "unknown"
    | "cancelled";
}
