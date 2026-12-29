import { describe, expect, it } from 'vitest';
import { detectRegionFromHost, resolveRegionNodes } from '../src/shared/regions.ts';

describe('regional deployment configuration', () => {
  it('uses the Games app and a Prisma origin for each region', () => {
    const nodes = resolveRegionNodes();
    expect(nodes).toHaveLength(6);
    for (const node of nodes) {
      expect(node.appName).toBe(node.id === 'eu-central-1' ? 'jae-games' : `jae-games-${node.id}`);
      expect(node.url).toMatch(/^https:\/\/[a-z0-9]+\.[a-z]+\.prisma\.build$/);
      expect(detectRegionFromHost(new URL(node.url!).host)).toBe(node.id);
    }
  });

  it('maps the Games custom domain to eu-central-1', () => {
    expect(detectRegionFromHost('games.justanother.engineer')).toBe('eu-central-1');
    expect(detectRegionFromHost('games.justanother.engineer:443')).toBe('eu-central-1');
  });
});
