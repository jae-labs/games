import {
  delta, DROP_VALUE, MAX_BODY_LENGTH, orbColour, POWER_SECONDS, radius, TICK_MS, wrap,
  type Pickup, type Point, type Position, type Power,
} from './snake.ts';
import type { Motion } from './snake-motion.ts';

type Collector = Motion & { score: number };
type Orb = Point & { id: number; colour: string };
export type Items = {
  pickups: Pickup[];
  drops: (Orb & { remaining: number })[];
  movingFood: (Orb & { from: Position })[];
  food: Point[];
};
const MAGNET_RADIUS = 88;
const near = (a: Point, b: Point, range: number) =>
  delta(a.x - b.x) ** 2 + delta(a.y - b.y) ** 2 <= range ** 2;
const pack = ({ x, y }: Point): Position => [Math.round(x), Math.round(y)];

function feed(player: Collector, points: number) {
  player.score += points;
  player.length = Math.min(MAX_BODY_LENGTH, player.length + 2 * points);
}

function nearest(point: Point, players: Collector[], range: number) {
  let target: Collector | undefined;
  let closest = Infinity;
  for (const p of players) {
    const head = p.body[0];
    const distance = delta(head.x - point.x) ** 2 + delta(head.y - point.y) ** 2;
    if (distance < closest && distance <= (p.powers.magnet ? 205 : range) ** 2) {
      target = p;
      closest = distance;
    }
  }
  return target;
}

function pull(orb: Point, target: Collector, points: number) {
  const head = target.body[0];
  const x = delta(head.x - orb.x), y = delta(head.y - orb.y);
  const distance = Math.hypot(x, y);
  if (distance <= radius(target) + 8) {
    feed(target, points);
    return false;
  }
  const fraction = Math.min(1, (target.powers.magnet ? 30 : 20) / distance);
  orb.x = wrap(orb.x + x * fraction);
  orb.y = wrap(orb.y + y * fraction);
  return true;
}

export function applyPower(player: Collector, kind: Power) {
  const { powers } = player;
  const ticks = (seconds: number) => seconds * 1000 / TICK_MS;
  switch (kind) {
    case 'vision': powers.vision = ticks(POWER_SECONDS.vision); return;
    case 'shield': powers.shield = ticks(POWER_SECONDS.shield); return;
    case 'giant': powers.mini = 0; powers.giant = ticks(POWER_SECONDS.giant); return;
    case 'magnet': powers.magnet = ticks(POWER_SECONDS.magnet); return;
    case 'turbo': powers.slow = 0; player.boosting = false; powers.turbo = ticks(POWER_SECONDS.turbo); return;
    case 'mini': powers.giant = 0; powers.mini = ticks(POWER_SECONDS.mini); return;
    case 'slow': powers.turbo = 0; player.boosting = false; powers.slow = ticks(POWER_SECONDS.slow); return;
  }
}

export function collectItems(items: Items, survivors: Collector[], nextId: (x: number, y: number) => number) {
  items.pickups = items.pickups.filter(item => {
    const player = survivors.find(p => near(item, p.body[0], radius(p) + 22));
    if (!player) return true;
    applyPower(player, item.kind);
    return false;
  });
  items.drops = items.drops.filter(drop => {
    if (--drop.remaining <= 0) return false;
    const target = nearest(drop, survivors, MAGNET_RADIUS);
    return !target || pull(drop, target, DROP_VALUE);
  });
  items.movingFood = items.movingFood.filter(orb => {
    const target = nearest(orb, survivors, 80);
    orb.from = pack(orb);
    if (target) return pull(orb, target, 1);
    items.food.push({ x: orb.x, y: orb.y });
    return false;
  });
  items.food = items.food.filter(f => {
    const target = nearest(f, survivors, 60);
    if (!target) return true;
    const orb = { ...f, from: pack(f), colour: orbColour(f.x, f.y), id: nextId(f.x, f.y) };
    if (pull(orb, target, 1)) items.movingFood.push(orb);
    return false;
  });
}
