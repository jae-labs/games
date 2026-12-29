import { describe, expect, it } from 'vitest';
import { extractTrustedClientIp } from '../src/server/ip.ts';

describe('Games client IP extraction', () => {
  it('uses the Prisma address rather than spoofable old Tools proxy headers', () => {
    const headers = new Headers({
      host: 'tools.justanother.engineer',
      'cf-ray': 'spoofed',
      'cf-connecting-ip': '192.0.2.1',
      'prisma-connecting-ip': '198.51.100.7',
    });
    expect(extractTrustedClientIp(headers)).toBe('198.51.100.7');
  });
});
