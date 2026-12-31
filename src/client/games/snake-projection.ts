import { turnTowards, STEP, movement, delta, TICK_MS, type GameState, type Position } from '../../shared/snake.ts';

export function projectArena(
  state: GameState, previous: GameState | undefined, playerId: string,
  elapsed: number, target?: number,
) {
  const t = Math.min(1, Math.max(0, elapsed / TICK_MS));
  const old = new Map(previous?.players.map(p => [p.id, p]));
  const players = state.players.map(p => {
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
  // Lead the local head by one simulation step, then bridge at most
  // one missed frame. Never feed projected positions back to the game.

  if (target !== undefined && me.alive && old.get(playerId)?.alive && me.powers) {
    const lead = Math.min(2, Math.max(1, elapsed / TICK_MS));
    me.angle = turnTowards(me.angle, target);
    const distance = STEP * movement(me) * lead;
    const dx = Math.cos(me.angle) * distance, dy = Math.sin(me.angle) * distance;
    for (let i = 0; i < Math.min(8, me.body.length); i++) {
      me.body[i][0] += dx * (1 - i / 8);
      me.body[i][1] += dy * (1 - i / 8);
    }
  }
  return { players, old, me, t };
}
