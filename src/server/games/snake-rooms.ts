import { SnakeGame } from '../../shared/snake-engine.ts';
import { ArenaFrames } from '../../shared/snake-frames.ts';
import { isRoom, ROOMS, ROOM_SIZE, type RoomId } from '../../shared/snake-rooms.ts';

export class ArenaRoom {
  readonly game = new SnakeGame();
  readonly frames = new ArenaFrames();
  humans = 0;

  constructor(readonly id: RoomId) {}

  topic(compact: boolean) {
    return `snake:${this.id}:${compact ? 'compact' : 'legacy'}`;
  }
}

type Admission = { ok: true; room: ArenaRoom } | { ok: false; message: string };

// Replicas can own disjoint sets of rooms behind a router keyed by the room query parameter.
export function ownedRooms(config: string | undefined): readonly RoomId[] {
  if (config === undefined) return ROOMS;
  const ids = config.split(',').map(part => Number(part.trim()));
  if (!ids.every(isRoom) || new Set(ids).size !== ids.length) throw new Error('Invalid SNAKE_ROOM_IDS');
  return ids;
}

export class ArenaDirectory {
  constructor(readonly owned: readonly RoomId[] = ROOMS) {}

  readonly rooms = new Map<RoomId, ArenaRoom>();
  private names = new Set<string>();

  join(id: string, name: string, requested: RoomId | null, look?: number): Admission {
    const key = name.toLowerCase();
    if (this.names.has(key)) return { ok: false, message: 'Name in use on this server. Choose another name.' };
    const candidates = requested === null
      ? [...this.owned].sort((a, b) => (this.rooms.get(b)?.humans ?? 0) - (this.rooms.get(a)?.humans ?? 0))
      : [requested];
    for (const index of candidates) {
      if (!this.owned.includes(index)) continue;
      const room = this.rooms.get(index) ?? new ArenaRoom(index);
      if (room.humans >= ROOM_SIZE || !room.game.join(id, name, false, look)) continue;
      if (room.humans === 0) room.game.addBots();
      room.humans++;
      this.names.add(key);
      this.rooms.set(index, room);
      return { ok: true, room };
    }
    return { ok: false, message: 'Room full. Choose another room or server.' };
  }

  leave(id: string, room: ArenaRoom) {
    const player = room.game.players.get(id);
    if (!player || player.bot) return;
    this.names.delete(player.name.toLowerCase());
    room.game.leave(id);
    if (--room.humans === 0) this.rooms.delete(room.id);
  }

  status() {
    let bots = 0;
    for (const room of this.rooms.values()) bots += room.game.players.size - room.humans;
    const occupancy = ROOMS.map(id => this.owned.includes(id) ? this.rooms.get(id)?.humans ?? 0 : null);
    return { players: this.names.size, bots, capacity: ROOM_SIZE * this.owned.length, occupancy };
  }
}
