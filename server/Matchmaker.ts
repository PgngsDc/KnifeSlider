import type { Server } from 'socket.io';
import { Room } from './Room.js';
import { MODE_INFO, type GameMode, type LobbyInfo } from '../shared/protocol.js';
import { MAP_LIST } from '../shared/maps.js';

const ALPHABET = 'ACDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode = () => Array.from({ length: 5 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');

export class Matchmaker {
  rooms = new Map<string, Room>();
  constructor(private io: Server) {}

  private defaultMap(mode: GameMode) {
    if (mode === '1v1') return 'vault';
    if (mode === '2v2') return 'foundry';
    return MAP_LIST[Math.floor(Math.random() * MAP_LIST.length)].id;
  }

  create(mode: GameMode, mapId: string | undefined, isPrivate: boolean): Room {
    let code = makeCode();
    while (this.rooms.has(code)) code = makeCode();
    const room = new Room(this.io, code, mode, mapId ?? this.defaultMap(mode), isPrivate, (c) => {
      this.rooms.delete(c);
      console.log(`[room] ${c} closed (${this.rooms.size} open)`);
    });
    this.rooms.set(code, room);
    console.log(`[room] ${code} created mode=${mode} map=${room.mapId} private=${isPrivate}`);
    return room;
  }

  /** Public matchmaking: fill the fullest joinable room first, else open a new one. */
  findOrCreate(mode: GameMode): Room {
    const open = [...this.rooms.values()]
      .filter((r) => !r.isPrivate && r.mode === mode && !r.isFull && r.phase !== 'ended')
      .sort((a, b) => b.count - a.count);
    return open[0] ?? this.create(mode, undefined, false);
  }

  get(code: string) { return this.rooms.get(code.toUpperCase()); }

  lobbies(): LobbyInfo[] {
    return [...this.rooms.values()]
      .filter((r) => !r.isPrivate)
      .map((r) => ({ code: r.code, mode: r.mode, mapId: r.mapId, players: r.humanCount, max: MODE_INFO[r.mode].players }))
      .sort((a, b) => b.players - a.players);
  }

  stats() {
    const rooms = [...this.rooms.values()];
    return { rooms: rooms.length, players: rooms.reduce((n, r) => n + r.humanCount, 0) };
  }
}
