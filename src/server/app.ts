import { detectRegionFromHost } from '../shared/regions.ts';
import type { SnakeLeaderboardEntry } from './games/snake-scores.ts';

export interface StaticAssetResult {
  body: BodyInit | null;
  contentType: string;
  cacheControl: string;
}
export interface AppOptions {
  serveStatic?: (pathname: string, method: string) => Promise<StaticAssetResult | null>;
  getSnakeStatus?: () => { players: number; bots: number; capacity: number; occupancy?: (number | null)[] };
  getSnakeLeaderboard?: (limit: number) => Promise<SnakeLeaderboardEntry[]>;
  now?: () => number;
}

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export function createApp(options: AppOptions = {}) {
  let cachedStatus: { body: string; until: number; region: string } | undefined;
  return {
    async fetch(request: Request, _socketAddress?: unknown): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/api/snake/status' || url.pathname === '/api/snake/leaderboard') {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, OPTIONS' } });
        const region = detectRegionFromHost(request.headers.get('host'));
        const now = (options.now ?? Date.now)();
        if (url.pathname.endsWith('/status')) {
          if (!cachedStatus || now >= cachedStatus.until || region !== cachedStatus.region) {
            cachedStatus = { region, until: now + 1000, body: JSON.stringify({ region, ...(options.getSnakeStatus?.() ?? { players: 0, bots: 0, capacity: 128 }), ts: now }) };
          }
          return new Response(cachedStatus.body, { headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
        }
        const raw = Number(url.searchParams.get('limit') ?? '10');
        const limit = Number.isFinite(raw) ? Math.max(1, Math.min(25, Math.floor(raw))) : 10;
        try {
          return Response.json({ region, entries: await options.getSnakeLeaderboard?.(limit) ?? [], ts: now }, { headers });
        } catch (error) {
          console.error('Failed to read Snakey leaderboard', error);
          return Response.json({ region, entries: [], unavailable: true, ts: now }, { status: 503, headers });
        }
      }
      if ((request.method === 'GET' || request.method === 'HEAD') && !url.pathname.startsWith('/api/')) {
        const asset = await options.serveStatic?.(url.pathname, request.method);
        if (asset) return new Response(asset.body, { headers: { ...headers, 'Content-Type': asset.contentType, 'Cache-Control': asset.cacheControl } });
      }
      return new Response('Not found', { status: 404, headers });
    },
  };
}
