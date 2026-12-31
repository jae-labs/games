import { applyPower, collectItems, type Items } from '../../shared/snake-collection.ts';
import type { Motion } from '../../shared/snake-motion.ts';
import {
  delta, DROP_VALUE, emptyTimers, MAX_BODY_LENGTH, radius, STEP, wrap,
  type GameState, type Position, type Power, type Snake,
} from '../../shared/snake.ts';

type Actor = Motion & { score: number };
export type LocalPull = {
  key: string;
  kind: 'food' | 'drop';
  dropId?: number;
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  colour: string;
  points: number;
};
export type Tombstones = {
  food: Map<string, number>;
  drops: Map<number, number>;
  pickups: Map<string, { expiresAt: number; kind: Power }>;
};
export const emptyTombstones = (): Tombstones => ({
  food: new Map(),
  drops: new Map(),
  pickups: new Map(),
});
export const foodKey = (x: number, y: number) => `${Math.round(wrap(x))},${Math.round(wrap(y))}`;
export const pickupKey = (x: number, y: number, kind: string) => `${Math.round(wrap(x))},${Math.round(wrap(y))}:${kind}`;
// SIZE (2880) < 4096, so rounded wrapped coordinates map uniquely to negative IDs.
export const syntheticOrbId = (x: number, y: number) => -(Math.round(wrap(x)) * 4096 + Math.round(wrap(y)) + 1);

export function copyMotion(p: Snake): Actor {
  return {
    angle: p.angle, target: p.angle, boostHeld: p.boosting, boosting: p.boosting,
    boostTicks: p.boostTicks ?? 0, steps: 0, score: p.score,
    length: p.length ?? p.body.length, powers: { ...emptyTimers(), ...p.powers },
    body: p.body.map(([x, y]) => ({ x, y })),
  };
}

// Replay only the local player's item collection from each broadcast.
// Opponents stay at authoritative positions and are smoothed by SnapshotBuffer.
export class ArenaReplay {
  private items: Items;
  private distant: Position[] = [];
  private initialFoodKeys = new Set<string>();
  private initialDropIds = new Set<number>();
  private initialPickups = new Map<string, Power>();
  private foodOrigins = new Map<number, string>();
  private buriedFood = 0;
  private buriedDrops = 0;
  private buriedPickups: Power[] = [];
  private appliedTombstones = false;

  constructor(private state: GameState, me: Snake, steps: number, tombstones?: Tombstones) {
    this.items = {
      pickups: [],
      drops: [],
      movingFood: (state.movingFood ?? []).map(([id, x, y, colour, a, b]) => ({ id, x, y, colour, from: [a, b] })),
      food: [],
    };
    for (const item of state.pickups) {
      const key = pickupKey(item.x, item.y, item.kind);
      if (tombstones?.pickups.has(key)) {
        this.buriedPickups.push(item.kind);
        continue;
      }
      this.initialPickups.set(key, item.kind);
      this.items.pickups.push(item);
    }
    for (const [id, x, y, colour] of state.drops) {
      if (tombstones?.drops.has(id)) {
        this.buriedDrops++;
        continue;
      }
      this.initialDropIds.add(id);
      this.items.drops.push({ id, x, y, colour, remaining: Infinity });
    }
    const [cx, cy] = me.body[0];
    const range = steps * STEP * 3 + 205;
    for (const pos of state.food) {
      const [x, y] = pos;
      const key = foodKey(x, y);
      if (tombstones?.food.has(key)) {
        this.buriedFood++;
        continue;
      }
      if (Math.abs(delta(x - cx)) <= range && Math.abs(delta(y - cy)) <= range) {
        this.initialFoodKeys.add(key);
        this.items.food.push({ x, y });
      } else this.distant.push(pos);
    }
  }

  step(local: Actor) {
    if (!this.appliedTombstones) {
      this.appliedTombstones = true;
      const bonus = this.buriedFood + this.buriedDrops * DROP_VALUE;
      if (bonus > 0) {
        local.score += bonus;
        local.length = Math.min(MAX_BODY_LENGTH, local.length + 2 * bonus);
      }
      for (const kind of this.buriedPickups) applyPower(local, kind);
    }
    collectItems(this.items, [local], (x, y) => {
      const id = syntheticOrbId(x, y);
      if (!this.foodOrigins.has(id)) this.foodOrigins.set(id, foodKey(x, y));
      return id;
    });
  }

  consumed(): { food: string[]; drops: number[]; pickups: { key: string; kind: Power }[] } {
    const remainingFood = new Set(this.items.food.map(f => foodKey(f.x, f.y)));
    for (const orb of this.items.movingFood) {
      const origin = this.foodOrigins.get(orb.id);
      if (origin) remainingFood.add(origin);
    }
    const remainingDrops = new Set(this.items.drops.map(d => d.id));
    const remainingPickups = new Set(this.items.pickups.map(p => pickupKey(p.x, p.y, p.kind)));
    const food: string[] = [];
    for (const key of this.initialFoodKeys) if (!remainingFood.has(key)) food.push(key);
    const drops: number[] = [];
    for (const id of this.initialDropIds) if (!remainingDrops.has(id)) drops.push(id);
    const pickups: { key: string; kind: Power }[] = [];
    for (const [key, kind] of this.initialPickups) if (!remainingPickups.has(key)) pickups.push({ key, kind });
    return { food, drops, pickups };
  }

  view(local: Snake): GameState {
    const { pickups, food, movingFood, drops } = this.items;
    const players = this.state.players.map(p => p.id === local.id ? local : p);
    return {
      ...this.state, players, pickups,
      food: this.distant.concat(food.map(({ x, y }): Position => [x, y])),
      movingFood: movingFood.map(({ id, x, y, colour, from }) => [id, x, y, colour, ...from]),
      drops: drops.map(({ id, x, y, colour }) => [id, x, y, colour]),
    };
  }
}

// Contact is a reversible visual cue. Only a server death ends a run.
export function contactPoint(me: Snake, other: Snake): Position | undefined {
  if (!me.alive || !other.alive || me.spawning || other.spawning || me.id === other.id) return;
  const limit = (radius(me) + radius(other)) ** 2;
  function hits(a: Snake, b: Snake) {
    if (a.powers?.shield) return false;
    const [x, y] = a.body[0];
    return b.body.some(([u, v]) => delta(x - u) ** 2 + delta(y - v) ** 2 <= limit);
  }
  if (hits(me, other)) return me.body[0];
  if (hits(other, me)) return other.body[0];
}
