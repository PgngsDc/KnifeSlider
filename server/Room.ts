/**
 * Dedicated-server adapter: wires RoomCore's transport interfaces to socket.io
 * and to the on-disk profile store. The simulation itself lives in
 * shared/RoomCore.ts and is identical to the one a peer-to-peer host runs.
 */
import type { Server, Socket } from 'socket.io';
import { RoomCore } from '../shared/RoomCore.js';
import type { PeerHandle, StatsSink } from '../shared/transport.js';
import type { GameMode, KnifeId } from '../shared/protocol.js';
import * as Profiles from './Profiles.js';

const statsSink: StatsSink = {
  addStats: (token, d) => Profiles.addStats(token, d),
  get: (token) => Profiles.get(token) as never,
};

export const socketPeer = (socket: Socket): PeerHandle => ({
  key: socket.id,
  send: (ev, data) => socket.emit(ev, data),
  kick: () => socket.disconnect(true),
});

export class Room extends RoomCore {
  constructor(
    io: Server,
    code: string,
    mode: GameMode,
    mapId: string,
    isPrivate: boolean,
    onEmpty: (code: string) => void,
  ) {
    super(
      { broadcast: (ev, data) => io.to(code).emit(ev, data) },
      statsSink,
      code, mode, mapId, isPrivate, onEmpty,
    );
  }

  addSocket(socket: Socket, id: string, token: string, name: string, knife: KnifeId) {
    return this.add(socketPeer(socket), id, token, name, knife);
  }
}

export { RoomPlayer } from '../shared/RoomCore.js';
