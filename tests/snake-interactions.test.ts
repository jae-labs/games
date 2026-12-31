import { describe, expect, it } from 'vitest';
import { projectArena, SnapshotBuffer } from '../src/client/games/snake-projection.ts';
import { collectItems } from '../src/shared/snake-collection.ts';
import { SnakeGame } from '../src/shared/snake-engine.ts';
import { emptyTimers, SIZE, TICK_MS, type GameState, type Power } from '../src/shared/snake.ts';

function baseState() {
  const game = new SnakeGame(() => .5);
  game.join('a', 'Alice');
  const me = game.snapshot().players[0];
  const rival = { ...me, id: 'b', body: [[0, 100] as [number, number]] };
  const state: GameState = {
    ...game.snapshot(),
    players: [me, rival],
    food: [[120, 0]],
    drops: [[1, 200, 0, '#ffffff']],
    movingFood: [[2, 160, 0, '#ffffff', 170, 0]],
    pickups: [{ x: 240, y: 0, kind: 'turbo' }],
  };
  return state;
}

describe('unified server-clock timeline', () => {
  it('interpolates both the local snake and opponents smoothly across a stall and five-packet burst', () => {
    const base = baseState();
    const frameAt = (x: number): GameState => ({
      ...base,
      players: [
        { ...base.players[0], body: [[x, 0]] },
        { ...base.players[1], body: [[x + 50, 100]] },
      ],
      food: [[x + 120, 0]],
    });
    const buffer = new SnapshotBuffer();
    buffer.push(frameAt(0), 0);
    // Simulate a 250 ms TCP stall followed by a 5-packet burst in 4 ms.
    for (let i = 1; i <= 5; i++) buffer.push(frameAt(i * 10), 250 + i);

    const localPositions: number[] = [];
    const rivalPositions: number[] = [];
    for (let t = 250; t <= 450; t += 16) {
      const sample = buffer.sample(t, true)!;
      const arena = projectArena(sample.state, sample.previous, 'a', sample.elapsed, sample.span)!;
      localPositions.push(arena.me.body[0][0]);
      rivalPositions.push(arena.players[1].body[0][0]);
      // Unified timeline: items stay aligned with the exact same buffered snapshot as snakes.
      expect(sample.state.food[0][0]).toBe(sample.state.players[0].body[0][0] + 120);
    }
    for (let i = 1; i < localPositions.length; i++) {
      expect(localPositions[i]).toBeGreaterThanOrEqual(localPositions[i - 1]);
      expect(localPositions[i] - localPositions[i - 1]).toBeLessThan(10);
      expect(rivalPositions[i]).toBeGreaterThanOrEqual(rivalPositions[i - 1]);
      expect(rivalPositions[i] - rivalPositions[i - 1]).toBeLessThan(10);
    }
    expect(localPositions.at(-1)).toBeGreaterThan(20);
    expect(localPositions.at(-1)).toBeLessThanOrEqual(50);

    // Extreme stall clamps at latest snapshot instead of extrapolating forward.
    for (let t = 500; t <= 2000; t += 100) buffer.sample(t, true);
    const stalled = buffer.sample(2100, true)!;
    const stalledArena = projectArena(stalled.state, stalled.previous, 'a', stalled.elapsed, stalled.span)!;
    expect(stalledArena.me.body[0][0]).toBe(50);
    expect(stalledArena.players[1].body[0][0]).toBe(100);
  });

  it('interpolates immediately with zero buffer delay in offline mode', () => {
    const base = baseState();
    const first: GameState = { ...base, players: [{ ...base.players[0], body: [[0, 0]] }, base.players[1]] };
    const second: GameState = { ...base, players: [{ ...base.players[0], body: [[20, 0]] }, base.players[1]] };
    const buffer = new SnapshotBuffer();
    buffer.push(first, 0);
    buffer.push(second, TICK_MS);

    const sample = buffer.sample(TICK_MS * 1.5, false)!;
    const arena = projectArena(sample.state, sample.previous, 'a', sample.elapsed, sample.span)!;
    expect(arena.me.body[0][0]).toBe(10);
  });

  it('interpolates across the arena seam on the shortest path', () => {
    const base = baseState();
    const before: GameState = { ...base, players: [{ ...base.players[0], body: [[SIZE - 4, 0]] }, base.players[1]] };
    const after: GameState = { ...base, players: [{ ...base.players[0], body: [[4, 0]] }, base.players[1]] };
    const arena = projectArena(after, before, 'a', TICK_MS / 2)!;
    expect(arena.me.body[0][0]).toBe(SIZE);
  });

  it('ignores malformed pickup kinds without modifying powers or Object.prototype', () => {
    const protoKeysBefore = Object.getOwnPropertyNames(Object.prototype);
    const player = {
      angle: 0,
      target: 0,
      boostHeld: false,
      boosting: false,
      boostTicks: 0,
      steps: 0,
      score: 0,
      length: 18,
      powers: emptyTimers(),
      body: [{ x: 100, y: 100 }],
    };
    const items = {
      pickups: [
        { x: 100, y: 100, kind: '__proto__' as Power },
        { x: 100, y: 100, kind: 'constructor' as Power },
      ],
      drops: [],
      movingFood: [],
      food: [],
    };
    collectItems(items, [player], () => -1);
    expect(player.powers).toEqual(emptyTimers());
    expect(Object.hasOwn(player.powers, 'constructor')).toBe(false);
    expect(Object.getPrototypeOf(player.powers)).toBe(Object.prototype);
    expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(protoKeysBefore);
  });
});
