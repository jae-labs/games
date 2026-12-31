import { delta, TICK_MS, type GameState, type Position, type Snake } from '../../shared/snake.ts';

export function projectArena(
  state: GameState, previous: GameState | undefined, playerId: string,
  elapsed: number, predicted?: Snake,
) {
  const t = Math.min(1, Math.max(0, elapsed / TICK_MS));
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
