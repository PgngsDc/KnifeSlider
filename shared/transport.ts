/**
 * The room simulation does not know how its messages travel. The dedicated
 * server implements these over socket.io; the peer-to-peer host implements
 * them over WebRTC data channels. Same simulation either way.
 */
export interface PeerHandle {
  /** transport-unique key for this connection (socket id, peer id, 'local') */
  readonly key: string;
  send(ev: string, data?: unknown): void;
  kick(reason?: string): void;
}

export interface RoomHub {
  /** deliver to every connected peer in the room, including the host */
  broadcast(ev: string, data?: unknown): void;
}

export type StatDelta = {
  kills?: number; deaths?: number; win?: boolean;
  streak?: number; time?: number; match?: boolean;
};

export interface StatsSink {
  addStats(token: string, d: StatDelta): void;
  get(token: string): { kills: number; deaths: number } & Record<string, unknown> | undefined;
}

/** Stats sink that does nothing — used where profiles are not persisted. */
export const NullStats: StatsSink = { addStats() {}, get: () => undefined };
