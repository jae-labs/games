import { describe, expect, it } from 'vitest';
import { emptyTimers } from '../src/shared/snake.ts';
import { BOT_LEVELS, steerBotDecision, type BotLevel, type BotSnake } from '../src/shared/snake-bot.ts';
import { SnakeGame } from '../src/shared/snake-engine.ts';

function makeSnake(overrides: Partial<BotSnake> = {}): BotSnake {
  return {
    id: 'bot-test',
    bot: true,
    angle: 0,
    boosting: false,
    length: 40,
    score: 10,
    spawning: 0,
    powers: emptyTimers(),
    body: [{ x: 1000, y: 1000 }, { x: 992, y: 1000 }, { x: 984, y: 1000 }],
    ...overrides,
  };
}

describe('snake bot AI', () => {
  it('prioritizes 5x drops over plain food and boosts on hard and insane', () => {
    for (const difficulty of ['hard', 'insane'] as const) {
      const bot = makeSnake();
      const decision = steerBotDecision(bot, {
        difficulty,
        live: [bot],
        food: [{ x: 1120, y: 1000 }], // closer straight ahead
        drops: [{ x: 1200, y: 1090 }], // farther 5x drop off to the side
        pickups: [],
        random: () => 0.1,
      });
      expect(decision.angle).toBeGreaterThan(0.2);
      expect(decision.boost).toBe(true);
    }
  });

  it('chases high-value pickups and avoids slow turtle pickups on hard and insane', () => {
    for (const difficulty of ['hard', 'insane'] as const) {
      const bot = makeSnake();
      const chase = steerBotDecision(bot, {
        difficulty,
        live: [bot],
        food: [{ x: 1090, y: 1000 }],
        drops: [],
        pickups: [{ x: 1200, y: 1070, kind: 'shield' }],
        random: () => 0.1,
      });
      expect(chase.angle).toBeGreaterThan(0.15);
      expect(chase.boost).toBe(true);

      const dodge = steerBotDecision(bot, {
        difficulty,
        live: [bot],
        food: [{ x: 1320, y: 1000 }],
        drops: [],
        pickups: [{ x: 1110, y: 1000, kind: 'slow' }],
        random: () => 0.1,
      });
      expect(Math.abs(dodge.angle)).toBeGreaterThan(0.25);
    }
  });

  it('intercepts a nearby rival moving ahead and engages boost on insane', () => {
    const bot = makeSnake({ id: 'bot-hunter', score: 30, length: 60 });
    const rival = makeSnake({
      id: 'human',
      bot: false,
      angle: Math.PI / 2,
      score: 25,
      length: 50,
      body: [{ x: 1200, y: 920 }, { x: 1200, y: 912 }, { x: 1200, y: 904 }],
    });
    const decision = steerBotDecision(bot, {
      difficulty: 'insane',
      live: [bot, rival],
      food: [{ x: 1100, y: 1250 }],
      drops: [],
      pickups: [],
      random: () => 0.5,
    });
    expect(decision.angle).toBeGreaterThan(0.2);
    expect(decision.angle).toBeLessThan(1.1);
    expect(decision.boost).toBe(true);
  });

  it('picks the open corridor with multi-ray avoidance when one flank is blocked', () => {
    const bot = makeSnake({ id: 'bot-smart', body: [{ x: 1000, y: 1000 }] });
    const wallAhead = makeSnake({
      id: 'wall-a',
      body: [
        { x: 1120, y: 1000 },
        { x: 1120, y: 960 },
        { x: 1120, y: 920 },
        { x: 1120, y: 880 },
        { x: 1080, y: 890 },
        { x: 1040, y: 900 },
      ],
    });
    const decision = steerBotDecision(bot, {
      difficulty: 'insane',
      live: [bot, wallAhead],
      food: [{ x: 1260, y: 1000 }],
      drops: [],
      pickups: [],
      random: () => 0.1,
    });
    // Negative y (up) is blocked by wallAhead; bot should steer toward positive y (down).
    expect(decision.angle).toBeGreaterThan(0.3);
  });

  it('charges straight through rival trails when shielded on hard and insane', () => {
    for (const difficulty of ['hard', 'insane'] as const) {
      const powers = emptyTimers();
      powers.shield = 40;
      const bot = makeSnake({ powers });
      const rival = makeSnake({
        id: 'rival',
        body: [{ x: 1100, y: 1000 }, { x: 1100, y: 980 }, { x: 1100, y: 1020 }],
      });
      const decision = steerBotDecision(bot, {
        difficulty,
        live: [bot, rival],
        food: [{ x: 1280, y: 1000 }],
        drops: [],
        pickups: [],
        random: () => 0.1,
      });
      expect(Math.abs(decision.angle)).toBeLessThan(0.15);
    }
  });

  it('scales bot respawn cooldown by difficulty level', () => {
    const levels: [BotLevel, number][] = [
      ['easy', BOT_LEVELS.easy.respawnTicks],
      ['medium', BOT_LEVELS.medium.respawnTicks],
      ['hard', BOT_LEVELS.hard.respawnTicks],
      ['insane', BOT_LEVELS.insane.respawnTicks],
    ];
    expect(levels.map(([, ticks]) => ticks)).toEqual([60, 50, 30, 15]);
    for (const [level, expectedTicks] of levels) {
      const game = new SnakeGame(() => 0.25, 0, level);
      game.join('a', 'Alice');
      game.join('b', 'Bob');
      const a = game.players.get('a')!;
      const b = game.players.get('b')!;
      a.bot = true;
      a.body = [{ x: 500, y: 500 }];
      b.body = [{ x: 500, y: 500 }];
      game.tick();
      expect(a.alive).toBe(false);
      expect(a.cooldown).toBe(expectedTicks);
    }
  });
});
