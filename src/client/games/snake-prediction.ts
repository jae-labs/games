import {
  ArenaReplay, copyMotion, emptyTombstones, foodKey, pickupKey, type LocalPull,
} from './snake-interactions.ts';
import { applyPower } from '../../shared/snake-collection.ts';
import { advanceMotion, type Motion } from '../../shared/snake-motion.ts';
import {
  delta, DROP_VALUE, MAX_BODY_LENGTH, orbColour, POWERS, radius, TICK_MS, wrap,
  type GameState, type Point, type Position, type Power, type Snake, type Timers,
} from '../../shared/snake.ts';

type Intent = { angle: number; boost: boolean };
type Sent = Intent & { number: number; at: number };
type Actor = Motion & { score: number };
type HistoryEntry = { tick: number; inputSeq: number; head: Point; angle: number };
export type LiveItemCallbacks = { onEat?: () => void; onPowerup?: (kind: Power) => void };

const MAX_LEAD_MS = 1500;
const MAX_GAP_MS = 350;
const CORRECTION_MS = 180;
const MAX_PENDING_INPUTS = 64;
const MAX_HISTORY = 64;
const SOFT_ERROR_MIN_PX = 20;
const HARD_ERROR_PX = 350;
const SOFT_STEP_GAIN = 0.15;
const SOFT_STEP_MAX_PX = 12;
const MAX_ITEM_DT_MS = 100;
const clampLead = (ms: number) => Math.max(0, Math.min(MAX_LEAD_MS, ms));
const arc = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const within = (a: Position, bx: number, by: number, range: number) =>
  delta(a[0] - bx) ** 2 + delta(a[1] - by) ** 2 <= range ** 2;

// Runs a continuous fixed-timestep local snake simulation with history-based soft
// reconciliation, 60 fps orb suction, and tombstones to avoid rubber-banding at high RTT.
export class LocalPrediction {
  private sim?: Actor;
  private prevBody: Point[] = [];
  private prevAngle = 0;
  private simTick = 0;
  private simTime = 0;
  private lastClampedNow = 0;
  private lastItemStepAt = 0;
  private history: HistoryEntry[] = [];
  private correction = { dx: 0, dy: 0, dAngle: 0 };
  private localPulls = new Map<string, LocalPull>();
  private tombstones = emptyTombstones();
  private confirmed?: Snake;
  private received = 0;
  private lead = 0;
  private sent = 0;
  private pending: Sent[] = [];
  private held: Intent = { angle: 0, boost: false };

  private tombstoneExpiry(now: number) {
    return now + Math.max(1200, this.lead + 800);
  }

  private recordHistory() {
    if (!this.sim?.body.length) return;
    const head = this.sim.body[0];
    this.history.push({
      tick: this.simTick,
      inputSeq: this.sent,
      head: { x: head.x, y: head.y },
      angle: this.sim.angle,
    });
    if (this.history.length > MAX_HISTORY) this.history.shift();
  }

  private stepSim(target: Intent, replay?: ArenaReplay) {
    const sim = this.sim!;
    this.prevBody = sim.body.map(({ x, y }) => ({ x, y }));
    this.prevAngle = sim.angle;
    sim.target = target.angle;
    sim.boostHeld = target.boost;
    advanceMotion(sim);
    if (replay) replay.step(sim);
    this.simTick++;
    this.recordHistory();
  }

  private pruneTombstones(now: number, state: GameState, me: Snake): Power[] {
    const disputedPowers: Power[] = [];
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
      if (entry.expiresAt <= now || !statePickups.has(key)) {
        if (!statePickups.has(key) && !(me.powers?.[entry.kind] > 0)) {
          disputedPowers.push(entry.kind);
        }
        this.tombstones.pickups.delete(key);
      }
    }
    for (const [key, pull] of this.localPulls) {
      if (pull.kind === 'food') {
        if (!stateFood.has(pull.key)) this.localPulls.delete(key);
      } else if (pull.dropId !== undefined && !stateDrops.has(pull.dropId)) {
        this.localPulls.delete(key);
      }
    }
    return disputedPowers;
  }

  private findHistoryForAck(): HistoryEntry | undefined {
    if (!this.history.length) return;
    const targetTick = this.simTick - Math.round(this.lead / TICK_MS);
    let best = this.history[0];
    let bestDiff = Math.abs(best.tick - targetTick);
    for (const entry of this.history) {
      const diff = Math.abs(entry.tick - targetTick);
      if (diff <= bestDiff) { best = entry; bestDiff = diff; }
    }
    return best;
  }

  private hardReseed(me: Snake, now: number) {
    const sim = copyMotion(me);
    this.sim = sim;
    this.prevBody = sim.body.map(({ x, y }) => ({ x, y }));
    this.prevAngle = sim.angle;
    this.simTime = now;
    this.lastClampedNow = now;
    this.history = [];
    this.correction = { dx: 0, dy: 0, dAngle: 0 };
    const steps = Math.floor(this.lead / TICK_MS);
    let cursor = 0;
    let target: Intent = this.held;
    for (let step = 1; step <= steps; step++) {
      const end = now - this.lead + step * TICK_MS;
      while (cursor < this.pending.length && this.pending[cursor].at < end) {
        const input = this.pending[cursor++];
        target = { angle: input.angle, boost: input.boost };
      }
      this.stepSim(target);
    }
    this.prevBody = sim.body.map(({ x, y }) => ({ x, y }));
    this.prevAngle = sim.angle;
  }

  private maxGap() {
    return Math.min(MAX_GAP_MS, 2 * TICK_MS + this.lead);
  }

  private buildSnake(me: Snake, now: number): Snake {
    const sim = this.sim!;
    const clampedNow = Math.min(now, this.received + this.maxGap());
    const fraction = Math.max(0, Math.min(1, 1 - (this.simTime - clampedNow) / TICK_MS));
    const { dx, dy, dAngle } = this.correction;
    const body = sim.body.map(({ x, y }, i): Position => {
      if (fraction === 1 && !dx && !dy) return [x, y];
      const prev = this.prevBody[Math.min(i, Math.max(0, this.prevBody.length - 1))] ?? { x, y };
      return [
        prev.x + delta(x - prev.x) * fraction + dx,
        prev.y + delta(y - prev.y) * fraction + dy,
      ];
    });
    const angle = (fraction === 1 && !dAngle)
      ? sim.angle
      : this.prevAngle + arc(sim.angle - this.prevAngle) * fraction + dAngle;
    const ticksAhead = Math.round(this.lead / TICK_MS);
    const spawning = Math.max(0, (me.spawning ?? 0) - ticksAhead);
    return {
      ...me,
      body,
      angle,
      score: sim.score,
      length: sim.length,
      powers: { ...sim.powers },
      spawning,
      boosting: sim.boosting,
    };
  }

  private buildFilteredView(state: GameState, local: Snake): GameState {
    const food = state.food.filter(([x, y]) => !this.tombstones.food.has(foodKey(x, y)));
    const drops = state.drops.filter(([id]) => !this.tombstones.drops.has(id));
    const pickups = state.pickups.filter(p => !this.tombstones.pickups.has(pickupKey(p.x, p.y, p.kind)));
    const players = state.players.map(p => p.id === local.id ? local : p);
    return { ...state, players, food, drops, pickups };
  }

  reset(roundTripMs = this.lead) {
    this.sim = undefined;
    this.prevBody = [];
    this.prevAngle = 0;
    this.simTick = 0;
    this.simTime = 0;
    this.lastClampedNow = 0;
    this.lastItemStepAt = 0;
    this.history = [];
    this.correction = { dx: 0, dy: 0, dAngle: 0 };
    this.localPulls.clear();
    this.tombstones = emptyTombstones();
    this.confirmed = undefined;
    this.received = 0;
    this.sent = 0;
    this.pending = [];
    this.held = { angle: 0, boost: false };
    this.lead = clampLead(roundTripMs);
  }

  sentTurn(angle: number, boost: boolean, at: number) {
    this.pending.push({ angle, boost, at, number: ++this.sent });
    if (this.pending.length > MAX_PENDING_INPUTS) this.pending.shift();
  }

  getLocalPulls(): Iterable<LocalPull> {
    return this.localPulls.values();
  }

  liveHud(): { score: number; length: number; powers: Timers } | undefined {
    if (!this.sim) return;
    return {
      score: this.sim.score,
      length: this.sim.length,
      powers: { ...this.sim.powers },
    };
  }

  stepLiveItems(me: Snake, now: number, state: GameState, callbacks?: LiveItemCallbacks) {
    if (!me.alive || !me.body.length) return;
    const dt = this.lastItemStepAt ? Math.max(0, Math.min(MAX_ITEM_DT_MS, now - this.lastItemStepAt)) : TICK_MS;
    this.lastItemStepAt = now;
    const head = me.body[0];
    const magnetActive = Boolean(me.powers?.magnet || this.sim?.powers.magnet);
    const pullSpeed = (magnetActive ? 30 : 20) * (dt / TICK_MS);
    const foodRange = magnetActive ? 205 : 60;
    const dropRange = magnetActive ? 205 : 88;
    const headRadius = radius(me);
    const eatDist = headRadius + 8;
    const pickupDist = headRadius + 22;
    const expiresAt = this.tombstoneExpiry(now);

    for (const item of state.pickups) {
      const key = pickupKey(item.x, item.y, item.kind);
      if (this.tombstones.pickups.has(key)) continue;
      if (within(head, item.x, item.y, pickupDist)) {
        this.tombstones.pickups.set(key, { kind: item.kind, expiresAt });
        if (this.sim) applyPower(this.sim, item.kind);
        callbacks?.onPowerup?.(item.kind);
      }
    }

    for (const [x, y] of state.food) {
      const key = foodKey(x, y);
      if (this.tombstones.food.has(key) || this.localPulls.has(key)) continue;
      if (within(head, x, y, foodRange)) {
        this.localPulls.set(key, {
          key, kind: 'food', x, y, fromX: x, fromY: y, colour: orbColour(x, y), points: 1,
        });
      }
    }

    for (const [id, x, y, colour] of state.drops) {
      const key = `drop:${id}`;
      if (this.tombstones.drops.has(id) || this.localPulls.has(key)) continue;
      if (within(head, x, y, dropRange)) {
        this.localPulls.set(key, {
          key, kind: 'drop', dropId: id, x, y, fromX: x, fromY: y, colour, points: DROP_VALUE,
        });
      }
    }

    for (const [key, pull] of this.localPulls) {
      const dx = delta(head[0] - pull.x);
      const dy = delta(head[1] - pull.y);
      const dist = Math.hypot(dx, dy);
      if (dist <= eatDist) {
        this.localPulls.delete(key);
        if (pull.kind === 'food') {
          this.tombstones.food.set(pull.key, expiresAt);
        } else if (pull.dropId !== undefined) {
          this.tombstones.drops.set(pull.dropId, expiresAt);
        }
        if (this.sim) {
          this.sim.score += pull.points;
          this.sim.length = Math.min(MAX_BODY_LENGTH, this.sim.length + pull.points * 2);
        }
        callbacks?.onEat?.();
      } else {
        pull.fromX = pull.x;
        pull.fromY = pull.y;
        const frac = Math.min(1, pullSpeed / dist);
        pull.x = wrap(pull.x + dx * frac);
        pull.y = wrap(pull.y + dy * frac);
      }
    }
  }

  isHiddenFood(x: number, y: number, now: number) {
    const key = foodKey(x, y);
    if (this.localPulls.has(key)) return true;
    const expiresAt = this.tombstones.food.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now) { this.tombstones.food.delete(key); return false; }
    return true;
  }

  isHiddenDrop(id: number, now: number) {
    if (this.localPulls.has(`drop:${id}`)) return true;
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
    const isNewLife = !this.sim || this.confirmed?.id !== me.id;
    if (isNewLife) {
      this.reset();
      const sim = copyMotion(me);
      this.sim = sim;
      this.prevBody = sim.body.map(({ x, y }) => ({ x, y }));
      this.prevAngle = sim.angle;
      this.simTime = now;
      this.lastClampedNow = now;
      this.received = now;
      this.confirmed = me;
      this.held = { angle: me.angle, boost: me.boosting };
      const initialSteps = Math.floor(this.lead / TICK_MS);
      const replay = state && me.inputAck !== undefined && initialSteps > 0
        ? new ArenaReplay(state, me, initialSteps, this.tombstones)
        : undefined;
      for (let step = 1; step <= initialSteps; step++) {
        this.stepSim(this.held, replay);
      }
      this.prevBody = sim.body.map(({ x, y }) => ({ x, y }));
      this.prevAngle = sim.angle;
      if (replay) {
        const expiresAt = this.tombstoneExpiry(now);
        const eaten = replay.consumed();
        for (const key of eaten.food) this.tombstones.food.set(key, expiresAt);
        for (const id of eaten.drops) this.tombstones.drops.set(id, expiresAt);
        for (const { key, kind } of eaten.pickups) this.tombstones.pickups.set(key, { expiresAt, kind });
      }
      return replay?.view(this.buildSnake(me, now));
    }

    // Consume newly acknowledged inputs and update the smoothed RTT estimate.
    let applied: Sent | undefined;
    while (this.pending.length) {
      const first = this.pending[0];
      if (me.inputAck === undefined ? first.at > now - this.lead : first.number > me.inputAck) break;
      applied = this.pending.shift();
    }
    if (applied) {
      this.held = applied;
      if (me.inputAck === applied.number) {
        const rttSample = clampLead(now - applied.at - TICK_MS / 2);
        this.lead += (rttSample - this.lead) * 0.15;
      }
    }

    this.received = now;
    this.confirmed = me;
    const latestIntent = this.pending.at(-1) ?? this.held;
    while (this.simTime < now && this.simTime - now <= this.maxGap()) {
      this.simTime += TICK_MS;
      this.stepSim(latestIntent);
    }
    this.lastClampedNow = Math.max(this.lastClampedNow, Math.min(now, this.received + this.maxGap()));

    // Reconcile smoothly against historical predicted head position.
    const hist = this.findHistoryForAck();
    const sim = this.sim!;
    if (hist && me.body.length && sim.body.length) {
      const errX = delta(me.body[0][0] - hist.head.x);
      const errY = delta(me.body[0][1] - hist.head.y);
      const errDist = Math.hypot(errX, errY);
      if (errDist > HARD_ERROR_PX) {
        this.hardReseed(me, now);
      } else if (errDist > SOFT_ERROR_MIN_PX) {
        const step = Math.min(SOFT_STEP_MAX_PX, errDist * SOFT_STEP_GAIN);
        const shiftX = (errX / errDist) * step;
        const shiftY = (errY / errDist) * step;
        for (const point of sim.body) {
          point.x = wrap(point.x + shiftX);
          point.y = wrap(point.y + shiftY);
        }
        for (const point of this.prevBody) {
          point.x = wrap(point.x + shiftX);
          point.y = wrap(point.y + shiftY);
        }
        for (const entry of this.history) {
          entry.head.x = wrap(entry.head.x + shiftX);
          entry.head.y = wrap(entry.head.y + shiftY);
        }
        this.correction.dx -= shiftX;
        this.correction.dy -= shiftY;
      }
    }

    if (!state) return;

    const disputedPowers = me.inputAck !== undefined ? this.pruneTombstones(now, state, me) : [];
    const activeSim = this.sim!;
    const provisionalScore = this.tombstones.food.size + this.tombstones.drops.size * DROP_VALUE;
    activeSim.score = me.score + provisionalScore;
    activeSim.length = Math.min(MAX_BODY_LENGTH, (me.length ?? me.body.length) + provisionalScore * 2);

    const activeBuried = new Set<Power>();
    for (const entry of this.tombstones.pickups.values()) activeBuried.add(entry.kind);
    for (const kind of disputedPowers) {
      if (!activeBuried.has(kind)) clearPower(activeSim.powers, kind);
    }
    for (const kind of POWERS) {
      const serverTicks = me.powers?.[kind] ?? 0;
      if (serverTicks > getPower(activeSim.powers, kind)) setPower(activeSim.powers, kind, serverTicks);
    }
    return this.buildFilteredView(state, this.buildSnake(me, now));
  }

  sample(now: number, live?: Intent): Snake | undefined {
    const me = this.confirmed;
    const sim = this.sim;
    if (!me || !sim) return;
    const clampedNow = Math.max(this.lastClampedNow, Math.min(now, this.received + this.maxGap()));
    const dt = clampedNow - this.lastClampedNow;
    this.lastClampedNow = clampedNow;
    if (dt > 0) {
      const decay = Math.exp(-dt / CORRECTION_MS);
      this.correction.dx *= decay;
      this.correction.dy *= decay;
      this.correction.dAngle *= decay;
    }
    const intent = live ?? this.pending.at(-1) ?? this.held;
    while (this.simTime < clampedNow) {
      this.simTime += TICK_MS;
      this.stepSim(intent);
    }
    return this.buildSnake(me, clampedNow);
  }
}

function getPower(powers: Timers, kind: Power): number {
  switch (kind) {
    case 'vision': return powers.vision;
    case 'shield': return powers.shield;
    case 'giant': return powers.giant;
    case 'magnet': return powers.magnet;
    case 'turbo': return powers.turbo;
    case 'mini': return powers.mini;
    case 'slow': return powers.slow;
  }
}

function setPower(powers: Timers, kind: Power, value: number) {
  switch (kind) {
    case 'vision': powers.vision = value; return;
    case 'shield': powers.shield = value; return;
    case 'giant': powers.giant = value; return;
    case 'magnet': powers.magnet = value; return;
    case 'turbo': powers.turbo = value; return;
    case 'mini': powers.mini = value; return;
    case 'slow': powers.slow = value; return;
  }
}

function clearPower(powers: Timers, kind: Power) {
  setPower(powers, kind, 0);
}
