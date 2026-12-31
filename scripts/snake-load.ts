import { performance } from 'node:perf_hooks';
import { ArenaDirectory } from '../src/server/games/snake-rooms.ts';
import { MAX_SNAKE_CONNECTIONS } from '../src/server/games/snake-guard.ts';
import { TICK_MS } from '../src/shared/snake.ts';

// Local simulation only. No upgrades, production traffic or database writes.
const arenas = new ArenaDirectory();
const joins: number[] = [];
const ticks: number[] = [];
const seconds = Number(process.argv[2] ?? 60);
if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new Error('Use 1 to 600 seconds');
const started = performance.now();
for (let i = 0; i < MAX_SNAKE_CONNECTIONS; i++) {
  const start = performance.now();
  const admission = arenas.join(String(i), 'Guest' + i, null);
  if (!admission.ok) throw new Error(admission.message);
  joins.push(performance.now() - start);
}
let bytes = 0;
let respawns = 0;
function simulate() {
  const start = performance.now();
  for (const room of arenas.rooms.values()) {
    let resumed = 0;
    for (const player of room.game.players.values()) {
      if (player.bot) continue;
      if (!player.alive) {
        if (!room.game.respawn(player.id)) throw new Error('Respawn failed');
        resumed++;
        respawns++;
      }
      const phase = Number(player.id) * 2.4 + ticks.length / 36;
      room.game.turn(player.id, phase, Math.cos(phase) > .9);
    }
    room.game.tick();
    const frame = room.frames.encode(partial => room.game.snapshot(partial, 3));
    bytes += Buffer.byteLength(JSON.stringify(frame)) * (room.humans - resumed);
    for (let i = 0; i < resumed; i++) bytes += Buffer.byteLength(JSON.stringify(room.game.snapshot()));
  }
  ticks.push(performance.now() - start);
}
const interval = setInterval(() => {
  simulate();
  if (ticks.length < seconds * 1000 / TICK_MS) return;
  clearInterval(interval);
  ticks.sort((a, b) => a - b);
  const percentile = (q: number) => ticks[Math.ceil(ticks.length * q) - 1];
  process.stdout.write(JSON.stringify({
    ...arenas.status(), rooms: arenas.rooms.size, elapsedSeconds: (performance.now() - started) / 1000,
    joinBurstMs: joins.reduce((sum, t) => sum + t, 0), maxJoinMs: Math.max(...joins),
    ticks: ticks.length, p95Ms: percentile(.95), p99Ms: percentile(.99), maxMs: percentile(1),
    overBudget: ticks.filter(t => t > TICK_MS).length, respawns,
    bytesPerPlayerSecond: bytes / seconds / MAX_SNAKE_CONNECTIONS,
  }) + '\n');
}, TICK_MS);
