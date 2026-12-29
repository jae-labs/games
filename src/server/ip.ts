import { isIP } from 'node:net';

export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim().replace(/^["']|["']$/g, '');
  if (!value || value.toLowerCase() === 'unknown') return null;

  if (value.startsWith('[')) {
    const closeIdx = value.indexOf(']');
    if (closeIdx === -1) return null;
    value = value.slice(1, closeIdx);
  } else {
    const lastColon = value.lastIndexOf(':');
    if (lastColon > -1 && value.indexOf(':') === lastColon && value.includes('.')) {
      value = value.slice(0, lastColon);
    }
  }

  const zoneIdx = value.indexOf('%');
  if (zoneIdx !== -1) {
    value = value.slice(0, zoneIdx);
  }

  if (value.toLowerCase().startsWith('::ffff:')) {
    const mapped = value.slice(7);
    if (isIP(mapped) === 4) {
      value = mapped;
    }
  }

  return isIP(value) !== 0 ? value : null;
}

function parseXForwardedFor(headerValue: string | null): string[] {
  if (!headerValue) return [];
  return headerValue
    .split(',')
    .map((item) => normalizeIp(item))
    .filter((item): item is string => item !== null);
}

/**
 * Extracts a rate-limit client IP, trusting Cloudflare headers only on the
 * proxied Games custom domain and avoiding client-spoofable headers on direct
 * `*.prisma.build` or other hosts.
 */
export function extractTrustedClientIp(
  headers: Headers,
  socketAddress?: { address?: string | null; port?: number | null } | null,
): string {
  const host = (headers.get('host') ?? '').toLowerCase().split(':')[0];
  if (host === 'games.justanother.engineer' && headers.has('cf-ray')) {
    const cfIp = normalizeIp(headers.get('cf-connecting-ip'));
    if (cfIp) return cfIp;
  }

  const prismaIp = normalizeIp(headers.get('prisma-connecting-ip'));
  if (prismaIp) return prismaIp;

  const xff = parseXForwardedFor(headers.get('x-forwarded-for'));
  if (xff.length > 0) return xff[xff.length - 1];

  const socketIp = normalizeIp(socketAddress?.address);
  if (socketIp) return socketIp;

  return 'unknown';
}
