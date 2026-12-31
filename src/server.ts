import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, SQL, type ServerWebSocket } from 'bun';
import service from '../service.ts';
import { createApp, type StaticAssetResult } from './server/app.ts';
import { parseSnakeCommand } from './server/games/snake-command.ts';
import { ArenaDirectory, type ArenaRoom, ownedRooms } from './server/games/snake-rooms.ts';
import { roomSelection, type RoomId } from './shared/snake-rooms.ts';
import { type Pickup, TICK_MS } from './shared/snake.ts';
import { validateSnakeName } from './shared/snake-name.ts';
import { isAllowedSnakeOrigin } from './server/games/snake-origin.ts';
import {
  SocketBudget, SnakeGuard,
  UNJOINED_TIMEOUT_MS,
  MAX_INVALID_MESSAGES,
} from './server/games/snake-guard.ts';
import {
  createPgSnakeScoreStore,
  MemorySnakeScoreStore,
  MIN_PERSIST_SCORE,
  type SnakeScoreStore,
  type SqlExecutor,
} from './server/games/snake-scores.ts';
import { SnakeMetrics } from './server/games/snake-metrics.ts';
import { extractTrustedClientIp } from './server/ip.ts';

const CLIENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'client');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

async function serveStatic(pathname: string, method: string): Promise<StaticAssetResult | null> {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (!relative || relative.includes('..') || relative.includes('\0')) {
    return null;
  }

  const resolved = path.resolve(CLIENT_DIR, relative);
  if (!resolved.startsWith(`${CLIENT_DIR}${path.sep}`)) {
    return null;
  }

  const file = Bun.file(resolved);
  if (!(await file.exists())) {
    return null;
  }

  const ext = path.extname(resolved).toLowerCase();
  const isImmutable = pathname.startsWith('/assets/');

  return {
    body: method === 'HEAD' ? null : file,
    contentType: MIME_TYPES[ext] ?? 'application/octet-stream',
    cacheControl: isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
}

process.on('uncaughtException', (error) => {
  console.error('uncaughtException', error);
});
process.on('unhandledRejection', (reason) => {
  console.error('unhandledRejection', reason);
});

let scoreStore: SnakeScoreStore = new MemorySnakeScoreStore();
try {
  const { db } = service.load();
  if (db?.url) {
    const sql = new SQL({ url: db.url, max: 1, idleTimeout: 10, prepare: false });
    const exec: SqlExecutor = async (strings, ...values) => {
      const rows = await sql(strings, ...values);
      return rows as Record<string, unknown>[];
    };
    scoreStore = createPgSnakeScoreStore(exec);
  }
} catch (error) {
  console.warn('Snakey Postgres binding unavailable; using in-memory leaderboard fallback.', error);
}

const arenas = new ArenaDirectory(ownedRooms(process.env.SNAKE_ROOM_IDS));
const legacyPickup = (item: Pickup) => !['turbo', 'slow', 'mini'].includes(item.kind);
const snakeGuard = new SnakeGuard();
const snakeMetrics = new SnakeMetrics();
let snakeTimer: ReturnType<typeof setInterval> | null = null;
let tickCount = 0;
const app = createApp({
  serveStatic,
  getSnakeStatus: () => arenas.status(),
  getSnakeLeaderboard: async (limit) => {
    try {
      return await scoreStore.getTopScores(limit);
    } catch (error) {
      snakeMetrics.recordDbReadFailed();
      throw error;
    }
  },
});

type SnakeSocket = {
  id: string;
  ip: string;
  requested: RoomId | null;
  room: ArenaRoom | null;
  budget: SocketBudget;
  compact: boolean;
  lastRespawn: number;
  lastActiveAt: number;
  lastAngle: number | null;
  lastBoost: boolean | null;
  diedAt: number | null;
  invalidMessages: number;
  runPersisted: boolean;
  joinTimer: ReturnType<typeof setTimeout> | null;
};

const resuming = new Set<ServerWebSocket<SnakeSocket>>();
const activeSockets = new Map<string, ServerWebSocket<SnakeSocket>>();

function persistOnlineScore(name: string, score: number, length: number) {
  if (score < MIN_PERSIST_SCORE) return;
  void scoreStore
    .recordRun({ name, score, length, bot: false })
    .then(() => {
      snakeMetrics.recordDbWriteOk();
    })
    .catch((error) => {
      snakeMetrics.recordDbWriteFailed();
      console.error('Failed to persist Snakey score', error);
    });
}

function subscribeToArena(socket: ServerWebSocket<SnakeSocket>, room: ArenaRoom) {
  socket.subscribe(room.topic(socket.data.compact));
  // A legacy join also introduces a new identity to compact subscribers.
  room.frames.reset();
  if (!socket.data.compact) {
    const first = room.game.snapshot();
    first.pickups = first.pickups.filter(legacyPickup);
    socket.send(JSON.stringify(first));
  }
}

const server = serve<SnakeSocket>({
  hostname: '0.0.0.0',
  port: service.port(),
  idleTimeout: 30,
  fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === '/ws/snake') {
      const room = roomSelection(url.searchParams);
      if (room === 'invalid') return new Response('Invalid room', { status: 400 });
      if (room !== null && !arenas.owned.includes(room)) return new Response('Wrong room host', { status: 409 });
      if (!isAllowedSnakeOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        snakeMetrics.recordWsRejectedOrigin();
        return new Response('Forbidden', { status: 403 });
      }
      const clientIp = extractTrustedClientIp(request.headers, server.requestIP(request));
      const admission = snakeGuard.reserveUpgrade(clientIp);
      if (!admission.ok) {
        if (admission.status === 503) snakeMetrics.recordWsRejectedCapacity();
        else snakeMetrics.recordWsRejectedRateLimit();
        return new Response(admission.message, { status: admission.status });
      }
      if (server.upgrade(request, {
        data: {
          id: crypto.randomUUID(),
          ip: clientIp,
          requested: room,
          room: null,
          budget: new SocketBudget(),
          compact: false,
          lastRespawn: 0,
          lastActiveAt: 0,
          lastAngle: null,
          lastBoost: null,
          diedAt: null,
          invalidMessages: 0,
          runPersisted: false,
          joinTimer: null,
        },
      })) return;
      snakeGuard.releaseConnection(clientIp);
      return new Response('WebSocket required', { status: 400 });
    }
    const { pathname } = url;
    if (pathname.startsWith('/api/') && !['/api/snake/status', '/api/snake/leaderboard'].includes(pathname)) {
      return new Response('Not found', { status: 404 });
    }
    const socketAddress = server.requestIP(request);
    return app.fetch(request, socketAddress);
  },
  websocket: {
    idleTimeout: 30,
    sendPings: true,
    maxPayloadLength: 1024,
    backpressureLimit: 524288,
    closeOnBackpressureLimit: true,
    open(socket) {
      socket.data.joinTimer = setTimeout(() => {
        if (!socket.data.room) socket.close(1008, 'Join timeout');
      }, UNJOINED_TIMEOUT_MS);
    },
    message(socket, message) {
      const recordInvalid = () => {
        if (++socket.data.invalidMessages >= MAX_INVALID_MESSAGES) {
          socket.close(1008, 'Too many invalid messages');
        }
      };
      if (!socket.data.budget.accept(performance.now())) {
        snakeMetrics.recordWsRejectedRateLimit();
        socket.close(1008, 'Too many messages');
        return;
      }
      if (typeof message !== 'string') { recordInvalid(); return; }
      const input = parseSnakeCommand(message);
      if (!input) { recordInvalid(); return; }
      if (input.type === 'join' && !socket.data.room) {
        const validated = validateSnakeName(input.name);
        if (!validated.ok) {
          socket.send(JSON.stringify({ type: 'error', message: validated.message }));
          return;
        }
        const result = arenas.join(socket.data.id, validated.name, socket.data.requested, input.look);
        if (!result.ok) {
          socket.send(JSON.stringify({ type: 'error', message: result.message }));
          socket.close(1008, 'Join rejected');
          return;
        }
        socket.data.room = result.room;
        if (socket.data.joinTimer) { clearTimeout(socket.data.joinTimer); socket.data.joinTimer = null; }
        socket.data.invalidMessages = 0;
        socket.data.lastActiveAt = Date.now();
        socket.data.diedAt = null;
        socket.data.lastAngle = null;
        socket.data.lastBoost = null;
        socket.data.runPersisted = false;
        activeSockets.set(socket.data.id, socket);
        socket.data.compact = input.compact === true;
        socket.send(JSON.stringify({ type: 'joined', id: socket.data.id, room: result.room.id }));
        subscribeToArena(socket, socket.data.room);
        snakeTimer ??= setInterval(tickArenas, TICK_MS);
      } else if (input.type === 'turn') {
        if (!socket.data.room) { recordInvalid(); return; }
        if (!socket.data.room.game.players.get(socket.data.id)?.alive) return;
        if (
          socket.data.lastAngle === null
          || Math.abs(input.angle - socket.data.lastAngle) > 1e-4
          || input.boost !== socket.data.lastBoost
        ) {
          socket.data.lastActiveAt = Date.now();
          socket.data.lastAngle = input.angle;
          socket.data.lastBoost = input.boost;
        }
        socket.data.room.game.turn(socket.data.id, input.angle, input.boost);
      } else if (input.type === 'respawn') {
        if (!socket.data.room) { recordInvalid(); return; }
        if (socket.data.room.game.players.get(socket.data.id)?.alive) return;
        if (!snakeGuard.canRespawn(socket.data.lastRespawn)) return;
        const now = Date.now();
        socket.data.lastRespawn = now;
        if (!socket.data.room.game.respawn(socket.data.id)) {
          socket.send(JSON.stringify({ type: 'error', message: 'Arena is full right now. Try again shortly.' }));
          return;
        }
        socket.data.diedAt = null;
        socket.data.lastActiveAt = now;
        // Sync only this player after the next broadcast, on its exact baseline.
        if (socket.data.compact) resuming.add(socket);
        else subscribeToArena(socket, socket.data.room);
        socket.data.runPersisted = false;
      } else if (input.type === 'leave') {
        if (!socket.data.room) { recordInvalid(); return; }
        // Only the close handler may finalize a still-live run.
        socket.close(1000, 'Left arena');
      } else {
        recordInvalid();
      }
    },
    close(socket) {
      if (socket.data.joinTimer) { clearTimeout(socket.data.joinTimer); socket.data.joinTimer = null; }
      resuming.delete(socket);
      activeSockets.delete(socket.data.id);
      const leaving = socket.data.room?.game.players.get(socket.data.id);
      if (leaving && !leaving.bot && !socket.data.runPersisted && leaving.score >= MIN_PERSIST_SCORE) {
        socket.data.runPersisted = true;
        persistOnlineScore(leaving.name, leaving.score, leaving.length);
      }
      snakeGuard.releaseConnection(socket.data.ip);
      if (!socket.data.room) return;
      arenas.leave(socket.data.id, socket.data.room);
      if (!activeSockets.size && snakeTimer) {
        clearInterval(snakeTimer);
        snakeTimer = null;
        tickCount = 0;
      }
    },
  },
});

function tickArenas() {
  const start = performance.now();
  const now = Date.now();
  for (const room of arenas.rooms.values()) {
    const compact = room.topic(true);
    const legacy = room.topic(false);
    const compactCount = server.subscriberCount(compact);
    const legacyCount = server.subscriberCount(legacy);
    if (!compactCount) room.frames.reset();
    if (!compactCount && !legacyCount) continue;

    room.game.tick();
    if (compactCount) {
      const frame = room.frames.encode(partial => room.game.snapshot(partial, 3));
      server.publish(compact, JSON.stringify(frame));
    }
    if (legacyCount) {
      const frame = room.game.broadcastFrame();
      frame.pickups = frame.pickups.filter(legacyPickup);
      server.publish(legacy, JSON.stringify(frame));
    }
  }

  for (const ws of resuming) {
    const room = ws.data.room;
    if (!room) continue;
    ws.send(JSON.stringify(room.game.snapshot()));
    ws.subscribe(room.topic(true));
  }
  resuming.clear();

  const checkTimeouts = ++tickCount >= 20;
  if (checkTimeouts) tickCount = 0;
  for (const [id, ws] of activeSockets) {
    const { room } = ws.data;
    if (!room) continue;
    const player = room.game.players.get(id);
    if (!player) continue;
    if (!player.alive && ws.data.diedAt === null) {
      ws.data.diedAt = now;
      ws.unsubscribe(room.topic(ws.data.compact));
      ws.data.runPersisted = true;
      persistOnlineScore(player.name, player.score, player.length);
    }
    if (!checkTimeouts) continue;
    if (snakeGuard.isDeadTimedOut(ws.data.diedAt)) {
      snakeMetrics.recordWsTimeoutDead();
      ws.close(1000, 'Session timed out after game over');
    } else if (player.alive && snakeGuard.isAfkTimedOut(ws.data.lastActiveAt)) {
      snakeMetrics.recordWsTimeoutAfk();
      ws.close(1000, 'Session timed out due to inactivity');
    }
  }
  const tickMs = performance.now() - start;
  if (snakeMetrics.recordTick(tickMs)) {
    console.warn(`[snakey] slow tick: ${tickMs.toFixed(1)}ms (players=${activeSockets.size})`);
  }
}
