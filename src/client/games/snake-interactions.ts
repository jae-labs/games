import { collectItems, type Items } from '../../shared/snake-collection.ts';
import { advanceMotion, type Motion } from '../../shared/snake-motion.ts';
import {
  delta, emptyTimers, radius, STEP, type GameState, type Position, type Snake,
} from '../../shared/snake.ts';

type Actor = Motion & { score: number };
export function copyMotion(p: Snake): Actor {
  return {
    angle: p.angle, target: p.angle, boostHeld: p.boosting, boosting: p.boosting,
    boostTicks: p.boostTicks ?? 0, steps: 0, score: p.score,
    length: p.length ?? p.body.length, powers: { ...emptyTimers(), ...p.powers },
    body: p.body.map(([x, y]) => ({ x, y })),
  };
}

// Rebuild from every broadcast. Unknown opponent inputs are held at the last
// heading. Predict only nearby food to keep work bounded in full rooms.
export class ArenaReplay {
  private actors = new Map<string, Actor>();
  private items: Items;
  private distant: Position[] = [];
  private nextId = 0;
  private ticks = 0;

  constructor(private state: GameState, private me: Snake, steps: number) {
    for (const p of state.players) if (p.alive) this.actors.set(p.id, copyMotion(p));
    this.items = {
      pickups: [...state.pickups],
      drops: state.drops.map(([id, x, y, colour]) => ({ id, x, y, colour, remaining: Infinity })),
      movingFood: (state.movingFood ?? []).map(([id, x, y, colour, a, b]) => ({ id, x, y, colour, from: [a, b] })),
      food: [],
    };
    const [cx, cy] = me.body[0];
    const range = steps * STEP * 3 + 205;
    for (const pos of state.food) {
      const [x, y] = pos;
      if (Math.abs(delta(x - cx)) <= range && Math.abs(delta(y - cy)) <= range) {
        this.items.food.push({ x, y });
      } else this.distant.push(pos);
    }
  }

  step(local: Actor) {
    this.ticks++;
    this.actors.set(this.me.id, local);
    for (const actor of this.actors.values()) if (actor !== local) advanceMotion(actor);
    collectItems(this.items, [...this.actors.values()], () => --this.nextId);
  }

  view(local: Snake): GameState {
    const { pickups, food, movingFood, drops } = this.items;
    const players = this.state.players.map(p => {
      if (p.id === local.id) return local;
      const actor = this.actors.get(p.id);
      if (!actor) return p;
      // Remote trails interpolate from the preceding broadcast, one tick behind.
      advanceMotion(actor);
      return {
        ...p, spawning: Math.max(0, (p.spawning ?? 0) - this.ticks),
        powers: actor.powers, boosting: actor.boosting, length: actor.length,
        body: actor.body.map(({ x, y }): Position => [x, y]),
      };
    });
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
