import {
  RADIUS,
  STEP,
  delta,
  movement,
  radius,
  type Pickup,
  type Point,
  type Power,
  type Timers,
} from './snake.ts';

export const BOT_LEVELS = {
  easy: {
    delay: 10,
    focus: 0.15,
    lookAhead: 95,
    respawnTicks: 60,
    dropPriority: 0,
    pickupPriority: 0,
    avoidSlow: false,
    aggression: 0,
    multiRay: false,
    boostAggression: 0,
    shieldCharge: false,
  },
  medium: {
    delay: 5,
    focus: 0.38,
    lookAhead: 135,
    respawnTicks: 50,
    dropPriority: 0.35,
    pickupPriority: 0.25,
    avoidSlow: false,
    aggression: 0,
    multiRay: false,
    boostAggression: 0.1,
    shieldCharge: false,
  },
  hard: {
    delay: 2,
    focus: 0.85,
    lookAhead: 210,
    respawnTicks: 30,
    dropPriority: 0.85,
    pickupPriority: 0.75,
    avoidSlow: true,
    aggression: 0.55,
    multiRay: true,
    boostAggression: 0.65,
    shieldCharge: true,
  },
  insane: {
    delay: 0,
    focus: 1.0,
    lookAhead: 270,
    respawnTicks: 15,
    dropPriority: 1.0,
    pickupPriority: 1.0,
    avoidSlow: true,
    aggression: 0.95,
    multiRay: true,
    boostAggression: 0.95,
    shieldCharge: true,
  },
} as const;

export type BotLevel = keyof typeof BOT_LEVELS;

export type BotSnake = {
  id: string;
  bot: boolean;
  angle: number;
  boosting: boolean;
  length: number;
  score: number;
  spawning: number;
  powers: Timers;
  body: Point[];
};

export type BotContext = {
  difficulty: BotLevel;
  live: BotSnake[];
  food: Point[];
  drops: Point[];
  pickups: Pickup[];
  random: () => number;
};

type Hazard = { x: number; y: number; cr: number };

const HIGH_VALUE_PICKUPS = new Set<Power>(['shield', 'magnet', 'turbo', 'giant']);
const MID_VALUE_PICKUPS = new Set<Power>(['vision', 'mini']);
const HARD_RAYS = [0, 0.45, -0.45, 0.95, -0.95, 1.55, -1.55] as const;
const INSANE_RAYS = [0, 0.35, -0.35, 0.75, -0.75, 1.2, -1.2, 1.75, -1.75] as const;

function angleDelta(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function rayClearance(hazards: Hazard[], rayAngle: number, lookAhead: number): number {
  const rx = Math.cos(rayAngle);
  const ry = Math.sin(rayAngle);
  let minClear = lookAhead;
  for (const h of hazards) {
    const ahead = h.x * rx + h.y * ry;
    if (ahead <= -h.cr * 0.5 || ahead >= minClear) continue;
    const side = Math.abs(h.y * rx - h.x * ry);
    if (side < h.cr) {
      minClear = Math.max(0, ahead);
    }
  }
  return minClear;
}

export function steerBotDecision(p: BotSnake, ctx: BotContext): { angle: number; boost: boolean } {
  const profile = BOT_LEVELS[ctx.difficulty];
  const head = p.body[0];
  const dx = Math.cos(p.angle);
  const dy = Math.sin(p.angle);
  const selfRadius = radius(p);
  const selfSpeed = STEP * movement(p);

  let bestCost = Infinity;
  let bestFoodDist = Infinity;
  let bestDropDist = Infinity;
  let target = p.angle;
  let wantBoost = false;

  for (const food of ctx.food) {
    const x = delta(food.x - head.x);
    const y = delta(food.y - head.y);
    const distance = Math.hypot(x, y);
    const forward = x * dx + y * dy;
    // Prefer reachable food ahead over tight circles around missed orbs.
    const cost = distance - 0.55 * forward + (distance < 55 && forward < 35 ? 120 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      bestFoodDist = distance;
      target = Math.atan2(y, x);
      wantBoost = false;
    }
  }

  if (profile.dropPriority > 0) {
    const dropWeight = 0.28 + (1 - profile.dropPriority) * 0.45;
    const dropBoostRange = 300 + profile.dropPriority * 140;
    for (const drop of ctx.drops) {
      const x = delta(drop.x - head.x);
      const y = delta(drop.y - head.y);
      const distance = Math.hypot(x, y);
      if (distance < bestDropDist) bestDropDist = distance;
      const forward = x * dx + y * dy;
      const cost = distance * dropWeight - 0.55 * forward;
      if (cost < bestCost) {
        bestCost = cost;
        bestFoodDist = distance;
        target = Math.atan2(y, x);
        wantBoost = profile.boostAggression >= 0.5 && distance <= dropBoostRange;
      }
    }
  }

  if (profile.pickupPriority > 0) {
    for (const item of ctx.pickups) {
      const isHighValue = HIGH_VALUE_PICKUPS.has(item.kind);
      if (!isHighValue && !MID_VALUE_PICKUPS.has(item.kind)) continue;
      const baseWeight = isHighValue ? 0.36 : 0.62;
      const x = delta(item.x - head.x);
      const y = delta(item.y - head.y);
      const distance = Math.hypot(x, y);
      const forward = x * dx + y * dy;
      const weight = baseWeight + (1 - profile.pickupPriority) * 0.35;
      const cost = distance * weight - 0.5 * forward;
      if (cost < bestCost) {
        bestCost = cost;
        bestFoodDist = distance;
        target = Math.atan2(y, x);
        wantBoost = isHighValue && profile.boostAggression >= 0.6 && distance <= 320;
      }
    }
  }

  if (
    profile.aggression > 0
    && bestDropDist >= 120
    && (p.length > 24 || p.powers.turbo > 0 || p.powers.shield > 6)
  ) {
    const huntRadius = profile.aggression >= 0.9 ? 480 : 340;
    let bestInterceptScore = Infinity;
    let interceptAngle: number | null = null;

    for (const other of ctx.live) {
      if (other === p || other.spawning > 10 || other.powers.shield > 6) continue;
      const oHead = other.body[0];
      const ox = delta(oHead.x - head.x);
      const oy = delta(oHead.y - head.y);
      const dist = Math.hypot(ox, oy);
      if (dist > huntRadius || dist < selfRadius * 2) continue;

      const rivalSpeed = STEP * movement(other);
      const lead = Math.max(4, Math.min(12, dist / Math.max(8, selfSpeed)));
      const ocx = Math.cos(other.angle);
      const ocy = Math.sin(other.angle);
      let aimX = ox + ocx * (rivalSpeed * lead + 55);
      let aimY = oy + ocy * (rivalSpeed * lead + 55);

      // Squeeze/coil slightly inward when a large insane bot flanks a smaller rival.
      if (profile.aggression >= 0.9 && p.length >= 70 && other.length < p.length) {
        const ahead = ox * dx + oy * dy;
        const side = oy * dx - ox * dy;
        if (ahead > -35 && ahead < 130 && Math.abs(side) < 165) {
          const squeezeDir = side >= 0 ? 1 : -1;
          aimX += -dy * squeezeDir * 28;
          aimY += dx * squeezeDir * 28;
        }
      }

      const aimDist = Math.hypot(aimX, aimY);
      if (aimDist >= dist * 1.15 + 75) continue;

      let priority = dist;
      if (!other.bot) priority *= 0.82;
      if (other.score >= 15) priority *= 0.88;
      if (priority < bestInterceptScore) {
        bestInterceptScore = priority;
        interceptAngle = Math.atan2(aimY, aimX);
      }
    }

    if (interceptAngle !== null) {
      target = interceptAngle;
      wantBoost = true;
    }
  }

  // Wander between feeding runs on lower levels so bots leave orbs for players.
  if (ctx.random() > profile.focus) {
    target = p.angle + (ctx.random() - 0.5) * 1.8;
    wantBoost = false;
  }

  if (!profile.multiRay) {
    let danger: number = profile.lookAhead;
    for (const other of ctx.live) {
      if (other === p) continue;
      for (const part of other.body) {
        const x = delta(part.x - head.x);
        const y = delta(part.y - head.y);
        const ahead = x * dx + y * dy;
        const side = y * dx - x * dy;
        if (ahead <= 0 || ahead >= danger || Math.abs(side) > RADIUS * 3) continue;
        danger = ahead;
        target = p.angle + (side < 0 ? 1.3 : -1.3);
      }
    }
    const boost = danger === profile.lookAhead
      && p.length > 32
      && bestFoodDist > 60
      && Math.cos(target - p.angle) > 0.95;
    return { angle: target, boost };
  }

  const hazards: Hazard[] = [];
  const cull = profile.lookAhead + 110;
  const ignoreTrails = profile.shieldCharge && p.powers.shield > 6;

  if (!ignoreTrails) {
    for (const other of ctx.live) {
      if (other === p || other.spawning > 10) continue;
      const cr = selfRadius + radius(other) + 14;
      const oHead = other.body[0];
      const hx = delta(oHead.x - head.x);
      const hy = delta(oHead.y - head.y);
      if (Math.hypot(hx, hy) <= cull + 200) {
        const rivalSpeed = STEP * movement(other);
        const ocx = Math.cos(other.angle);
        const ocy = Math.sin(other.angle);
        hazards.push({ x: hx, y: hy, cr });
        hazards.push({ x: hx + ocx * rivalSpeed * 4, y: hy + ocy * rivalSpeed * 4, cr });
        hazards.push({ x: hx + ocx * rivalSpeed * 8, y: hy + ocy * rivalSpeed * 8, cr });
      }
      const nearLimit = Math.min(other.body.length, 7);
      for (let i = 1; i < nearLimit; i++) {
        const part = other.body[i];
        const x = delta(part.x - head.x);
        const y = delta(part.y - head.y);
        if (Math.abs(x) <= cull && Math.abs(y) <= cull) {
          hazards.push({ x, y, cr });
        }
      }
      const stride = Math.max(1, Math.floor(other.body.length / 40));
      for (let i = nearLimit; i < other.body.length; i += stride) {
        const part = other.body[i];
        const x = delta(part.x - head.x);
        const y = delta(part.y - head.y);
        if (Math.abs(x) <= cull && Math.abs(y) <= cull) {
          hazards.push({ x, y, cr });
        }
      }
    }
  }

  if (profile.avoidSlow) {
    const slowCull = profile.lookAhead + 40;
    const slowCr = selfRadius + 26;
    for (const item of ctx.pickups) {
      if (item.kind !== 'slow') continue;
      const x = delta(item.x - head.x);
      const y = delta(item.y - head.y);
      if (Math.abs(x) <= slowCull && Math.abs(y) <= slowCull) {
        hazards.push({ x, y, cr: slowCr });
      }
    }
  }

  const targetClear = rayClearance(hazards, target, profile.lookAhead);
  const forwardClear = rayClearance(hazards, p.angle, profile.lookAhead);
  let chosenAngle = target;
  let chosenClearance = targetClear;
  let emergencyBoost = false;

  if (targetClear < profile.lookAhead || forwardClear < profile.lookAhead * 0.65) {
    const offsets = profile.aggression >= 0.9 ? INSANE_RAYS : HARD_RAYS;
    let bestScore = -Infinity;
    for (const offset of offsets) {
      const candidate = p.angle + offset;
      const clearance = rayClearance(hazards, candidate, profile.lookAhead);
      const score = clearance
        - (clearance < profile.lookAhead * 0.45 ? 220 : 0)
        - Math.abs(angleDelta(candidate, target)) * 22
        - Math.abs(angleDelta(candidate, p.angle)) * 10;
      if (score > bestScore) {
        bestScore = score;
        chosenAngle = candidate;
        chosenClearance = clearance;
      }
    }
    emergencyBoost = forwardClear < 95
      && chosenClearance > 130
      && p.length > 24
      && profile.boostAggression > 0.5;
  }

  const boost = emergencyBoost || (
    chosenClearance >= profile.lookAhead * 0.8
    && p.length > 24
    && (
      (wantBoost && Math.cos(chosenAngle - p.angle) > 0.72)
      || (p.length > 32 && bestFoodDist > 60 && Math.cos(chosenAngle - p.angle) > 0.95)
    )
  );
  return { angle: chosenAngle, boost };
}
