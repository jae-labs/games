import { describe, expect, it } from 'vitest';
import { contactPoint } from '../src/client/games/snake-interactions.ts';
import { LocalPrediction } from '../src/client/games/snake-prediction.ts';
import { projectArena } from '../src/client/games/snake-projection.ts';
import { SnakeGame } from '../src/shared/snake-engine.ts';
import { delta, emptyTimers, SIZE, TICK_MS, wrap, type Power } from '../src/shared/snake.ts';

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
  it.each([500, 750])('matches pickup timing and turbo travel with %i ms of outstanding input', delay => {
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

  it('gives an orb and capsule to a closer rival and leaves authoritative scores untouched', () => {
    const { game, prediction } = scenario();
    const state = game.snapshot();
    const me = state.players[0];
    const [x, y] = me.body[0];
    state.players.push({ ...me, id: 'b', body: [[wrap(x + 92), y]] });
    const view = prediction.observe(me, 0, state)!;
    expect(view.players[0].score).toBe(0);
    expect(view.players[0].powers.turbo).toBe(0);
    expect(view.players[1].powers.turbo).toBeGreaterThan(0);
    expect(state.players.map(p => p.score)).toEqual([0, 0]);
  });

  it('aligns approaching rivals with the local timeline and previews contact without killing either player', () => {
    const { game, prediction } = scenario();
    const state = game.snapshot();
    state.food = [];
    state.pickups = [];
    const me = state.players[0];
    const [x, y] = me.body[0];
    const other = { ...me, id: 'b', body: [[wrap(x + 176), y] as [number, number]], angle: Math.PI };
    state.players.push(other);
    expect(contactPoint(me, other)).toBeUndefined();
    const next = prediction.observe(me, 0, state)!;
    const { players: [a,b] } = projectArena(next, undefined, 'a', TICK_MS, prediction.sample(TICK_MS))!;
    expect(Math.abs(delta(a.body[0][0] - b.body[0][0]))).toBeLessThan(.01);
    expect(contactPoint(a, b)).toEqual(a.body[0]);
    expect(contactPoint(a, { ...b, spawning: 1 })).toBeUndefined();
    const powers = { ...a.powers, shield: 1 };
    expect(contactPoint({ ...a, powers }, { ...b, powers })).toBeUndefined();
    expect(a.alive && b.alive).toBe(true);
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
