import { describe, expect, it } from 'vitest';
import { extractTrustedClientIp } from '../src/server/ip.ts';

describe('Games client IP extraction', () => {
  it('uses cf-connecting-ip when proxied through Cloudflare on games.justanother.engineer', () => {
    const headers = new Headers({
      host: 'games.justanother.engineer',
      'cf-ray': 'abc123-DUB',
      'cf-connecting-ip': '203.0.113.42',
      'prisma-connecting-ip': '198.51.100.7',
    });
    expect(extractTrustedClientIp(headers)).toBe('203.0.113.42');
  });

  it('ignores cf-connecting-ip on games.justanother.engineer without cf-ray', () => {
    const headers = new Headers({
      host: 'games.justanother.engineer',
      'cf-connecting-ip': '192.0.2.1',
      'prisma-connecting-ip': '198.51.100.7',
    });
    expect(extractTrustedClientIp(headers)).toBe('198.51.100.7');
  });

  it('ignores spoofed Cloudflare headers on direct Prisma and unrelated hosts', () => {
    for (const host of ['tools.justanother.engineer', 'okrkgnp968nn305e1y4uu64b.fra.prisma.build']) {
      const headers = new Headers({
        host,
        'cf-ray': 'spoofed',
        'cf-connecting-ip': '192.0.2.1',
        'prisma-connecting-ip': '198.51.100.7',
      });
      expect(extractTrustedClientIp(headers)).toBe('198.51.100.7');
    }
  });
});
