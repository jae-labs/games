import { restoreTrail, type GameState, type Position, type Snake } from './snake.ts';

type MovingSnake = Omit<Snake, 'name' | 'colour' | 'look' | 'bot'>;
type DeltaFrame = Omit<GameState, 'food' | 'players' | 'pickups'> & {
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
    const { food, players, pickups, ...rest } = next;
    return {
      ...rest, removed, added: food.slice(kept),
      pickups: JSON.stringify(pickups) === JSON.stringify(before.pickups) ? undefined : pickups,
      players: players.map(({ id, score, alive, powers, spawning, angle, length, boosting, trailLength, body }) =>
        ({ id, score, alive, powers, spawning, angle, length, boosting, trailLength, body })),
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
  const { removed, added, players, pickups, ...rest } = frame;
  const gone = new Set(removed);
  return {
    ...rest,
    pickups: pickups ?? previous.pickups,
    food: previous.food.filter((_, i) => !gone.has(i)).concat(added),
    players: players.map(p => {
      const before = old.get(p.id)!;
      return restoreTrail({ ...before, trailLength: undefined, spawning: undefined, ...p }, before);
    }),
  };
}
