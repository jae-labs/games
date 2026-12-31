import { ArenaReplay, copyMotion } from './snake-interactions.ts';
import { advanceMotion } from '../../shared/snake-motion.ts';
import { delta, type GameState, TICK_MS, type Position, type Snake } from '../../shared/snake.ts';

type Intent = { angle: number; boost: boolean };
type Sent = Intent & { number: number; at: number };
const MAX_LEAD_MS = 850;
const MAX_GAP_MS = 200;
const CORRECTION_MS = 85;
const clampLead = (ms: number) => Math.max(0, Math.min(MAX_LEAD_MS, ms));
const arc = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

// Replay only our own controls from a copy of the latest confirmed state.
// The snapshot returned to the game, HUD and offline handoff is never modified.
export class LocalPrediction {
  private effects: Pick<Snake, 'powers' | 'score' | 'length' | 'boosting'>[] = [];
  private confirmed?: Snake;
  private received = 0;
  private lead = 0;
  private sent = 0;
  private pending: Sent[] = [];
  private held: Intent = { angle: 0, boost: false };
  private correction?: { angle: number; body: Position[] };

  reset(roundTripMs = this.lead) {
    this.effects = [];
    this.confirmed = undefined;
    this.correction = undefined;
    this.pending = [];
    this.sent = 0;
    this.lead = clampLead(roundTripMs);
  }

  sentTurn(angle: number, boost: boolean, at: number) {
    this.pending.push({ angle, boost, at, number: ++this.sent });
    if (this.pending.length > 32) this.pending.shift();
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
    const replay = state && me.inputAck !== undefined && steps ? new ArenaReplay(state, me, steps) : undefined;
    const next = this.sample(now, undefined, replay)!;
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
