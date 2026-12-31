import { delta, TICK_MS, type GameState, type Position, type Snake } from '../../shared/snake.ts';

const MAX_SNAPSHOTS = 20;
const MIN_INTERP_MS = 100;
const MAX_INTERP_MS = 250;
const DEFAULT_INTERP_MS = 120;
const MAX_DT_MS = 100;
const SNAP_EXCESS_MS = 350;
const MIN_RATE = 0.85;
const MAX_RATE = 1.2;

export type BufferedSample = {
  state: GameState;
  previous?: GameState;
  elapsed: number;
  span: number;
};

// Tracks incoming WebSocket snapshots on the server's fixed 50 ms tick clock
// instead of arrival timestamps, eliminating slow-mo/burst teleports on TCP jitter.
export class SnapshotBuffer {
  private entries: { serverTime: number; state: GameState }[] = [];
  private seq = 0;
  private lastPushAt: number | undefined;
  private lastSampleAt: number | undefined;
  private playTime = 0;
  private jitter = 0;
  private targetDelay = DEFAULT_INTERP_MS;

  push(state: GameState, now: number) {
    if (this.lastPushAt !== undefined) {
      const interval = now - this.lastPushAt;
      if (interval > 0 && interval < 1000) {
        const deviation = Math.abs(interval - TICK_MS);
        this.jitter += (deviation - this.jitter) * 0.2;
        this.targetDelay = Math.max(
          MIN_INTERP_MS,
          Math.min(MAX_INTERP_MS, TICK_MS * 2 + this.jitter * 1.5),
        );
      }
    }
    this.lastPushAt = now;
    const serverTime = this.seq++ * TICK_MS;
    if (!this.entries.length) {
      this.playTime = serverTime;
      this.lastSampleAt = now;
    }
    this.entries.push({ serverTime, state });
    if (this.entries.length > MAX_SNAPSHOTS) this.entries.shift();
  }

  sample(now: number, buffered: boolean): BufferedSample | undefined {
    const count = this.entries.length;
    if (!count) return;
    const latest = this.entries[count - 1];
    if (!buffered) {
      return {
        state: latest.state,
        previous: count > 1 ? this.entries[count - 2].state : undefined,
        elapsed: now - (this.lastPushAt ?? now),
        span: TICK_MS,
      };
    }
    if (count === 1) {
      this.lastSampleAt = now;
      return { state: latest.state, previous: undefined, elapsed: 0, span: TICK_MS };
    }
    const oldest = this.entries[0];
    const dt = this.lastSampleAt === undefined ? 0 : Math.max(0, Math.min(MAX_DT_MS, now - this.lastSampleAt));
    this.lastSampleAt = now;

    const lead = latest.serverTime - this.playTime;
    if (lead > this.targetDelay + SNAP_EXCESS_MS) {
      this.playTime = latest.serverTime - this.targetDelay;
    } else if (dt > 0) {
      const error = lead - this.targetDelay;
      const rate = Math.max(MIN_RATE, Math.min(MAX_RATE, 1 + error / 600));
      this.playTime += dt * rate;
    }
    this.playTime = Math.max(oldest.serverTime, Math.min(latest.serverTime, this.playTime));

    if (this.playTime <= oldest.serverTime) {
      return { state: oldest.state, previous: undefined, elapsed: 0, span: TICK_MS };
    }
    if (this.playTime >= latest.serverTime) {
      return { state: latest.state, previous: this.entries[count - 2].state, elapsed: TICK_MS, span: TICK_MS };
    }
    let prevIndex = 0;
    for (let i = 1; i < count; i++) {
      if (this.entries[i].serverTime <= this.playTime) prevIndex = i;
      else break;
    }
    const nextIndex = Math.min(count - 1, prevIndex + 1);
    const prev = this.entries[prevIndex];
    const next = this.entries[nextIndex];
    return {
      state: next.state,
      previous: prev.state,
      elapsed: this.playTime - prev.serverTime,
      span: Math.max(1, next.serverTime - prev.serverTime),
    };
  }

  reset() {
    this.entries.length = 0;
    this.seq = 0;
    this.lastPushAt = undefined;
    this.lastSampleAt = undefined;
    this.playTime = 0;
    this.jitter = 0;
    this.targetDelay = DEFAULT_INTERP_MS;
  }
}

export function projectArena(
  state: GameState, previous: GameState | undefined, playerId: string,
  elapsed: number, predicted?: Snake, span = TICK_MS,
) {
  const t = Math.min(1, Math.max(0, elapsed / span));
  const old = new Map(previous?.players.map(p => [p.id, p]));
  const players = state.players.map(p => {
    if (p.id === playerId && p.alive && predicted?.id === p.id && (p.inputAck !== undefined || old.get(p.id)?.alive)) return predicted;
    const before = old.get(p.id);
    if (!before?.alive || !p.alive) return p;
    // Interpolate on the shortest arc, including turns across the ±π seam.
    const turn = p.angle - before.angle;
    const angle = before.angle + Math.atan2(Math.sin(turn), Math.cos(turn)) * t;
    return { ...p, angle, body: p.body.map(([x, y], i): Position => {
      const [a, b] = before.body[Math.min(i, before.body.length - 1)];
      return [a + delta(x - a) * t, b + delta(y - b) * t];
    }) };
  });
  const me = players.find(p => p.id === playerId);
  if (!me) return;
  return { players, old, me, t };
}
