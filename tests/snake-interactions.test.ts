import { describe, expect, it } from 'vitest';
import { contactPoint, syntheticOrbId } from '../src/client/games/snake-interactions.ts';
import { LocalPrediction } from '../src/client/games/snake-prediction.ts';
import { projectArena, SnapshotBuffer } from '../src/client/games/snake-projection.ts';
import { SnakeGame } from '../src/shared/snake-engine.ts';
import { emptyTimers, SIZE, TICK_MS, wrap, type Power } from '../src/shared/snake.ts';

function scenario() {
  const game = new SnakeGame(() => .5);
  game.join('a', 'Alice');
  const player = game.players.get('a')!;
  player.spawning = 0;
  const { x, y } = player.body[0];
  game.food = [{ x: wrap(x + 100), y }];
  game.pickups = [{ x: wrap(x + 96), y, kind: 'turbo' }];
  const prediction = new LocalPrediction();
  prediction.reset(500);
  return { game, prediction };
}

describe('online interaction replay', () => {
  it.each([500, 750, 1000, 1200])('matches pickup timing and turbo travel with %i ms of outstanding input', delay => {
    const { game, prediction } = scenario();
    prediction.reset(delay);
    const state = structuredClone(game.snapshot());
    const original = structuredClone(state);
    const view = prediction.observe(state.players[0], 0, state)!;
    const local = view.players[0];
    expect(state).toEqual(original);
    expect(local.score).toBe(1);
    expect(view.pickups).toHaveLength(0);
    expect(view.movingFood).toHaveLength(0);
    expect(view.food).toHaveLength(0);
    for (let i = 0; i < delay / TICK_MS; i++) game.tick();
    const confirmed = game.snapshot().players[0];
    expect(local.powers.turbo).toBeGreaterThan(0);
    expect(local.powers).toEqual(confirmed.powers);
    expect(local.length).toBe(confirmed.length);
    expect(local.body).toEqual(confirmed.body);
    expect(prediction.sample(0)).toEqual(local);
  });

  it('consumes drops and moving orbs across the seam, then corrects a disputed collection', () => {
    const { game, prediction } = scenario();
    const state = game.snapshot();
    const me = state.players[0];
    me.body = [[SIZE - 18, 0]];
    state.food = [];
    state.pickups = [{ x: 0, y: 0, kind: 'magnet' }];
    state.movingFood = [[1, 80, 0, '#ffffff', 100, 0]];
    state.drops = [[2, 120, 0, '#ffffff']];
    const view = prediction.observe(me, 0, state)!;
    expect(view.players[0].score).toBe(6);
    expect(view.drops).toHaveLength(0);
    expect(view.movingFood).toHaveLength(0);
    expect(state.drops).toHaveLength(1);
    const corrected = prediction.observe(me, 50, { ...state, pickups: [], movingFood: [], drops: [] })!;
    expect(corrected.players[0].score).toBe(0);
    expect(prediction.sample(55)!.powers.magnet).toBe(0);
  });

  it('keeps opponents at authoritative positions without extrapolating them forward', () => {
    const { game, prediction } = scenario();
    const state = game.snapshot();
    const me = state.players[0];
    const [x, y] = me.body[0];
    const rivalBody: [number, number][] = [[wrap(x + 92), y]];
    state.players.push({ ...me, id: 'b', body: rivalBody, score: 0 });
    const view = prediction.observe(me, 0, state)!;
    expect(view.players[1].body).toEqual(rivalBody);
    expect(view.players[1].score).toBe(0);
    expect(view.players[1].powers.turbo).toBe(0);
    expect(state.players.map(p => p.score)).toEqual([0, 0]);
  });

  it('previews contact against overlapping rivals without killing either player', () => {
    const { game, prediction } = scenario();
    const state = game.snapshot();
    state.food = [];
    state.pickups = [];
    const me = state.players[0];
    const [x, y] = me.body[0];
    const far = { ...me, id: 'b', body: [[wrap(x + 176), y] as [number, number]], angle: Math.PI };
    expect(contactPoint(me, far)).toBeUndefined();
    const nearRival = { ...me, id: 'b', body: [[wrap(x + 16), y] as [number, number]], angle: Math.PI };
    state.players.push(nearRival);
    const next = prediction.observe(me, 0, state)!;
    const { players: [a, b] } = projectArena(next, undefined, 'a', TICK_MS, me)!;
    expect(b.body).toEqual(nearRival.body);
    expect(contactPoint(a, b)).toEqual(a.body[0]);
    expect(contactPoint(a, { ...b, spawning: 1 })).toBeUndefined();
    const powers = { ...a.powers, shield: 1 };
    expect(contactPoint({ ...a, powers }, { ...b, powers })).toBeUndefined();
    expect(a.alive && b.alive).toBe(true);
  });

  it('smoothly interpolates opponents across jittery bursty snapshots without extrapolating', () => {
    const { game } = scenario();
    const base = game.snapshot();
    const me = base.players[0];
    const frameAt = (x: number) => ({
      ...base,
      players: [me, { ...me, id: 'b', body: [[x, 0] as [number, number]] }],
    });
    const buffer = new SnapshotBuffer();
    buffer.push(frameAt(0), 0);
    buffer.push(frameAt(100), 150);
    buffer.push(frameAt(110), 151);
    buffer.push(frameAt(120), 152);

    const mid = buffer.sample(225, true)!;
    const midArena = projectArena(mid.state, mid.previous, 'a', mid.elapsed, me, mid.span)!;
    expect(midArena.players[1].body[0][0]).toBeGreaterThan(0);
    expect(midArena.players[1].body[0][0]).toBeLessThan(120);

    const stalled = buffer.sample(1000, true)!;
    const stalledArena = projectArena(stalled.state, stalled.previous, 'a', stalled.elapsed, me, stalled.span)!;
    expect(stalledArena.players[1].body[0][0]).toBe(120);
  });

  it('keeps locally eaten items tombstoned on stale frames and rolls back when disputed', () => {
    const { game, prediction } = scenario();
    prediction.reset(500);
    const state = game.snapshot();
    const me = state.players[0];
    const [x, y] = me.body[0];
    const staleFood: [number, number] = [wrap(x + 80), y];
    const stalePickup = { x: wrap(x + 96), y, kind: 'turbo' as Power };
    state.food = [staleFood];
    state.pickups = [stalePickup];
    const first = prediction.observe(me, 0, state)!;
    expect(first.players[0].score).toBe(1);
    expect(first.players[0].powers.turbo).toBeGreaterThan(0);
    expect(first.food).toHaveLength(0);
    expect(first.pickups).toHaveLength(0);
    expect(prediction.isHiddenFood(staleFood[0], staleFood[1], 100)).toBe(true);
    expect(prediction.isHiddenPickup(stalePickup.x, stalePickup.y, stalePickup.kind, 100)).toBe(true);

    // Same stale snapshot arrives after a live frame: tombstones keep items hidden and effects intact.
    const stale = prediction.observe(me, 50, state)!;
    expect(stale.food).toHaveLength(0);
    expect(stale.pickups).toHaveLength(0);
    expect(stale.players[0].score).toBe(1);
    expect(stale.players[0].powers.turbo).toBeGreaterThan(0);

    // Server removed both without awarding score/power: tombstones clear and HUD rolls back.
    const disputed = prediction.observe(me, 100, { ...state, food: [], pickups: [] })!;
    expect(disputed.players[0].score).toBe(0);
    expect(disputed.players[0].powers.turbo).toBe(0);
    expect(prediction.isHiddenFood(staleFood[0], staleFood[1], 100)).toBe(false);
    expect(prediction.isHiddenPickup(stalePickup.x, stalePickup.y, stalePickup.kind, 100)).toBe(false);
  });

  it('uses deterministic negative IDs for synthetic moving orbs', () => {
    const idA = syntheticOrbId(100, 200);
    const idB = syntheticOrbId(100 + SIZE, 200);
    const idC = syntheticOrbId(101, 200);
    expect(idA).toBeLessThan(0);
    expect(idA).toBe(idB);
    expect(idA).not.toBe(idC);
  });

  it('ignores malformed pickup kinds without modifying powers or Object.prototype', () => {
    const { game, prediction } = scenario();
    const state = game.snapshot();
    const me = state.players[0];
    const [x, y] = me.body[0];
    state.food = [];
    state.pickups = [
      { x, y, kind: '__proto__' as Power },
      { x, y, kind: 'constructor' as Power },
    ];
    const protoKeysBefore = Object.getOwnPropertyNames(Object.prototype);
    const view = prediction.observe(me, 0, state)!;
    const { powers } = view.players[0];
    expect(powers).toEqual(emptyTimers());
    expect(Object.hasOwn(powers, 'constructor')).toBe(false);
    expect(Object.getPrototypeOf(powers)).toBe(Object.prototype);
    expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(protoKeysBefore);
  });
});
