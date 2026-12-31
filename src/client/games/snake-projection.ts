import { delta, TICK_MS, type GameState, type Position, type Snake } from '../../shared/snake.ts';

const MAX_SNAPSHOTS = 12;
const MIN_INTERP_MS = 75;
const MAX_INTERP_MS = 220;
const DEFAULT_INTERP_MS = 100;

export type BufferedSample = {
  state: GameState;
  previous?: GameState;
  elapsed: number;
  span: number;
};

// Buffers recent authoritative snapshots so opponents interpolate smoothly
// slightly in the past instead of jumping or extrapolating forward on jitter.
export class SnapshotBuffer {
  private entries: { at: number; state: GameState }[] = [];
  private jitter = 0;
  private interpDelay = DEFAULT_INTERP_MS;

  push(state: GameState, now: number) {
    const last = this.entries.at(-1);
    if (last) {
      const interval = now - last.at;
      if (interval > 0 && interval < 500) {
        const deviation = Math.max(0, interval - TICK_MS);
        this.jitter += (deviation - this.jitter) * 0.2;
        this.interpDelay = Math.max(MIN_INTERP_MS, Math.min(MAX_INTERP_MS, TICK_MS * 1.5 + this.jitter * 2));
      }
    }
    this.entries.push({ at: now, state });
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
        elapsed: now - latest.at,
        span: TICK_MS,
      };
    }
    if (count === 1) {
      return { state: latest.state, previous: undefined, elapsed: 0, span: TICK_MS };
    }
    const renderTime = now - this.interpDelay;
    const oldest = this.entries[0];
    if (renderTime <= oldest.at) {
      return { state: oldest.state, previous: undefined, elapsed: 0, span: TICK_MS };
    }
    if (renderTime >= latest.at) {
      return { state: latest.state, previous: this.entries[count - 2].state, elapsed: TICK_MS, span: TICK_MS };
    }
    let prevIndex = 0;
    for (let i = 1; i < count; i++) {
      if (this.entries[i].at <= renderTime) prevIndex = i;
      else break;
    }
    let nextIndex = Math.min(count - 1, prevIndex + 1);
    while (nextIndex + 1 < count && this.entries[nextIndex + 1].at === this.entries[nextIndex].at) {
      nextIndex++;
    }
    const prev = this.entries[prevIndex];
    const next = this.entries[nextIndex];
    return {
      state: next.state,
      previous: prev.state,
      elapsed: renderTime - prev.at,
      span: Math.max(1, next.at - prev.at),
    };
  }

  reset() {
    this.entries.length = 0;
    this.jitter = 0;
    this.interpDelay = DEFAULT_INTERP_MS;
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
