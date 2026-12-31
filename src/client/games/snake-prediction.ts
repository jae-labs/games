import { ArenaReplay, copyMotion, emptyTombstones, foodKey, pickupKey } from './snake-interactions.ts';
import { advanceMotion } from '../../shared/snake-motion.ts';
import { delta, radius, type GameState, TICK_MS, type Position, type Power, type Snake } from '../../shared/snake.ts';

type Intent = { angle: number; boost: boolean };
type Sent = Intent & { number: number; at: number };
const MAX_LEAD_MS = 1500;
const MAX_GAP_MS = 350;
const CORRECTION_MS = 120;
const MAX_PENDING_INPUTS = 64;
const clampLead = (ms: number) => Math.max(0, Math.min(MAX_LEAD_MS, ms));
const arc = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const within = (a: Position, bx: number, by: number, range: number) =>
  delta(a[0] - bx) ** 2 + delta(a[1] - by) ** 2 <= range ** 2;

// Replay only our own controls from a copy of the latest confirmed state.
// The snapshot returned to the game, HUD and offline handoff is never modified.
export class LocalPrediction {
  private effects: Pick<Snake, 'powers' | 'score' | 'length' | 'boosting'>[] = [];
  private tombstones = emptyTombstones();
  private confirmed?: Snake;
  private received = 0;
  private lead = 0;
  private sent = 0;
  private pending: Sent[] = [];
  private held: Intent = { angle: 0, boost: false };
  private correction?: { angle: number; body: Position[] };

  private tombstoneExpiry(now: number) {
    return now + Math.max(400, this.lead + 300);
  }

  private pruneTombstones(now: number, state: GameState) {
    const stateFood = new Set(state.food.map(([x, y]) => foodKey(x, y)));
    for (const [key, expiresAt] of this.tombstones.food) {
      if (expiresAt <= now || !stateFood.has(key)) this.tombstones.food.delete(key);
    }
    const stateDrops = new Set(state.drops.map(([id]) => id));
    for (const [id, expiresAt] of this.tombstones.drops) {
      if (expiresAt <= now || !stateDrops.has(id)) this.tombstones.drops.delete(id);
    }
    const statePickups = new Set(state.pickups.map(p => pickupKey(p.x, p.y, p.kind)));
    for (const [key, entry] of this.tombstones.pickups) {
      if (entry.expiresAt <= now || !statePickups.has(key)) this.tombstones.pickups.delete(key);
    }
  }

  reset(roundTripMs = this.lead) {
    this.effects = [];
    this.tombstones = emptyTombstones();
    this.confirmed = undefined;
    this.correction = undefined;
    this.pending = [];
    this.sent = 0;
    this.lead = clampLead(roundTripMs);
  }

  sentTurn(angle: number, boost: boolean, at: number) {
    this.pending.push({ angle, boost, at, number: ++this.sent });
    if (this.pending.length > MAX_PENDING_INPUTS) this.pending.shift();
  }

  consumeLive(me: Snake, now: number, state: GameState) {
    if (!me.alive || !me.body.length) return;
    const head = me.body[0];
    const headRadius = radius(me);
    const expiresAt = this.tombstoneExpiry(now);
    const orbRange = headRadius + 10;
    const pickupRange = headRadius + 22;
    for (const [x, y] of state.food) {
      if (within(head, x, y, orbRange)) this.tombstones.food.set(foodKey(x, y), expiresAt);
    }
    for (const [id, x, y] of state.drops) {
      if (within(head, x, y, orbRange)) this.tombstones.drops.set(id, expiresAt);
    }
    for (const item of state.pickups) {
      if (within(head, item.x, item.y, pickupRange)) {
        this.tombstones.pickups.set(pickupKey(item.x, item.y, item.kind), { expiresAt, kind: item.kind });
      }
    }
  }

  isHiddenFood(x: number, y: number, now: number) {
    const key = foodKey(x, y);
    const expiresAt = this.tombstones.food.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now) { this.tombstones.food.delete(key); return false; }
    return true;
  }

  isHiddenDrop(id: number, now: number) {
    const expiresAt = this.tombstones.drops.get(id);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now) { this.tombstones.drops.delete(id); return false; }
    return true;
  }

  isHiddenPickup(x: number, y: number, kind: Power, now: number) {
    const key = pickupKey(x, y, kind);
    const entry = this.tombstones.pickups.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= now) { this.tombstones.pickups.delete(key); return false; }
    return true;
  }

  observe(me: Snake, now: number, state?: GameState) {
    if (!me.alive) {
      this.reset();
      return;
    }
    if (this.confirmed?.id !== me.id) {
      this.reset();
      this.held = { angle: me.angle, boost: me.boosting };
    }
    const previous = now - this.received < MAX_GAP_MS ? this.sample(now) : undefined;
    // The elapsed time until a turn appears in a broadcast includes waiting
    // for the next server tick. Remove half a tick from the latency estimate.
    let applied: Sent | undefined;
    while (this.pending.length) {
      const first = this.pending[0];
      if (me.inputAck === undefined ? first.at > now - this.lead : first.number > me.inputAck) break;
      applied = this.pending.shift();
    }
    if (applied) {
      this.held = applied;
      if (me.inputAck === applied.number) {
        const sample = clampLead(now - applied.at - TICK_MS / 2);
        this.lead += (sample - this.lead) * .15;
      }
    }
    this.received = now;
    this.confirmed = me;
    this.correction = undefined;
    this.effects = [];
    const steps = Math.floor(this.lead / TICK_MS);
    if (state && me.inputAck !== undefined) this.pruneTombstones(now, state);
    const replay = state && me.inputAck !== undefined && steps
      ? new ArenaReplay(state, me, steps, this.tombstones)
      : undefined;
    const next = this.sample(now, undefined, replay)!;
    if (replay) {
      const expiresAt = this.tombstoneExpiry(now);
      const eaten = replay.consumed();
      for (const key of eaten.food) this.tombstones.food.set(key, expiresAt);
      for (const id of eaten.drops) this.tombstones.drops.set(id, expiresAt);
      for (const { key, kind } of eaten.pickups) this.tombstones.pickups.set(key, { expiresAt, kind });
    }
    const view = replay?.view(next);
    if (!previous) return view;
    const body = next.body.map(([x, y], i): Position => {
      const point = previous.body[i];
      return point ? [delta(point[0] - x), delta(point[1] - y)] : [0, 0];
    });
    // Never glide across the map after a discontinuity.
    if (Math.hypot(...body[0]) < 200) this.correction = { body, angle: arc(previous.angle - next.angle) };
    return view;
  }

  sample(now: number, live?: Intent, replay?: ArenaReplay): Snake | undefined {
    const me = this.confirmed;
    if (!me) return;
    const age = Math.max(0, now - this.received);
    const ticks = (this.lead + Math.min(age, MAX_GAP_MS, 2 * TICK_MS + this.lead)) / TICK_MS;
    const motion = copyMotion(me);
    motion.target = this.held.angle;
    motion.boostHeld = this.held.boost;
    let cursor = 0;
    for (let step = 1; step <= ticks; step++) {
      const end = this.received - this.lead + step * TICK_MS;
      while (cursor < this.pending.length && this.pending[cursor].at < end) {
        const input = this.pending[cursor++];
        motion.target = input.angle;
        motion.boostHeld = input.boost;
      }
      advanceMotion(motion);
      // Run collection once per broadcast, then reuse its effects at paint time.
      if (replay) {
        replay.step(motion);
        const { powers, score, length, boosting } = motion;
        this.effects.push({ powers: { ...powers }, score, length, boosting });
      } else {
        const effect = this.effects[step - 1];
        if (effect) Object.assign(motion, effect, { powers: { ...effect.powers } });
      }
    }
    const { angle, score, length } = motion;
    const powers = { ...motion.powers };
    const spawning = Math.max(0, (me.spawning ?? 0) - Math.floor(ticks));
    const before = motion.body.slice();
    const fraction = ticks - Math.floor(ticks);
    // Include gestures waiting for the outbound coalescer in the current frame.
    const latest = live ?? this.pending.at(-1) ?? this.held;
    motion.target = latest.angle;
    motion.boostHeld = latest.boost;
    advanceMotion(motion);
    const weight = Math.exp(-age / CORRECTION_MS);
    const body = before.map(({ x, y }, i): Position => {
      const to = motion.body[Math.min(i, motion.body.length - 1)];
      const offset = this.correction?.body[i];
      return [
        x + delta(to.x - x) * fraction + (offset?.[0] ?? 0) * weight,
        y + delta(to.y - y) * fraction + (offset?.[1] ?? 0) * weight,
      ];
    });
    return {
      ...me, body, score, length, powers, spawning, boosting: motion.boosting,
      angle: angle + arc(motion.angle - angle) * fraction + (this.correction?.angle ?? 0) * weight,
    };
  }
}
