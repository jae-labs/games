import { POWERS, emptyTimers, restoreTrail, type GameState, type Position, type Snake } from './snake.ts';

// Indexed fields avoid repeating object keys in every 20 Hz packet.
// Timers follow POWERS order on both peers. Full frames carry named fields.
type MovingSnake = [
  id: string, score: number, alive: boolean, timers: number[], spawning: number,
  angle: number, length: number, boosting: boolean, trailLength: number, body: Position[],
  inputAck?: number, boostTicks?: number,
];

function packPlayer(p: Snake): MovingSnake {
  const packet: MovingSnake = [p.id, p.score, p.alive, POWERS.map(kind => p.powers[kind]), p.spawning ?? 0,
    p.angle, p.length, p.boosting, p.trailLength ?? 0, p.body];
  if (p.inputAck !== undefined) packet.push(p.inputAck, p.boostTicks ?? 0);
  return packet;
}

function unpackPlayer(packet: MovingSnake, before: Snake): Snake {
  const [id, score, alive, timers, spawning, angle, length, boosting, trailLength, body, inputAck, boostTicks] = packet;
  const powers = emptyTimers();
  POWERS.forEach((kind, i) => { powers[kind] = timers[i]; });
  return restoreTrail({ ...before, id, score, alive, powers, inputAck, boostTicks, spawning: spawning || undefined,
    angle, length, boosting, trailLength: trailLength || undefined, body }, before);
}

type DeltaFrame = Omit<GameState, 'food' | 'players' | 'pickups'> & {
  expired: number[];
  removed: number[];
  added: Position[];
  players: MovingSnake[];
  pickups?: GameState['pickups'];
};

// Food order is stable: collected points disappear and replacements append.
// Use indices so even coincident rounded positions round-trip exactly.
export class ArenaFrames {
  private previous?: GameState;
  private age = 0;

  reset() {
    this.previous = undefined;
  }

  encode(snapshot: (partial: boolean) => GameState): GameState | DeltaFrame {
    const before = this.previous;
    const partial = !!before && ++this.age < 40;
    const next = snapshot(partial);
    this.previous = next;
    if (!partial || !before) {
      this.age = 0;
      return next;
    }

    const removed: number[] = [];
    let kept = 0;
    before.food.forEach(([x, y], index) => {
      const point = next.food[kept];
      if (point && x === point[0] && y === point[1]) kept++;
      else removed.push(index);
    });
    const { food, players, pickups, drops, ...rest } = next;
    const oldDrops = new Map(before.drops.map(drop => [drop[0], drop]));
    const changed = drops.filter(([id, x, y]) => {
      const old = oldDrops.get(id);
      oldDrops.delete(id);
      return !old || old[1] !== x || old[2] !== y;
    });
    return {
      ...rest, removed, added: food.slice(kept), drops: changed, expired: [...oldDrops.keys()],
      pickups: JSON.stringify(pickups) === JSON.stringify(before.pickups) ? undefined : pickups,
      players: players.map(packPlayer),
    };
  }
}

type LegacyFrame = Omit<GameState, 'food'> & { food?: Position[] };

export function restoreFrame(frame: LegacyFrame | DeltaFrame, previous?: GameState): GameState {
  const old = new Map(previous?.players.map(p => [p.id, p]));
  if (!('removed' in frame)) {
    return {
      ...frame, food: frame.food ?? previous?.food ?? [],
      players: frame.players.map(p => restoreTrail(p, old.get(p.id))),
    };
  }
  if (!previous) throw new Error('Arena delta requires a full frame');
  const { removed, added, players, pickups, expired, drops, ...rest } = frame;
  const liveDrops = new Map(previous.drops.map(drop => [drop[0], drop]));
  for (const id of expired) liveDrops.delete(id);
  for (const drop of drops) liveDrops.set(drop[0], drop);
  const gone = new Set(removed);
  return {
    ...rest,
    pickups: pickups ?? previous.pickups,
    food: previous.food.filter((_, i) => !gone.has(i)).concat(added),
    drops: [...liveDrops.values()],
    players: players.map(packet => unpackPlayer(packet, old.get(packet[0])!)),
  };
}
