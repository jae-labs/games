export const HIGH_LATENCY_WARN_MS = 230;
export const HIGH_LATENCY_BLOCK_MS = 350;
export const SUSTAINED_HIGH_LATENCY_MS = 3000;
export const STALL_GAP_MS = 350;
const STALL_WINDOW_MS = 6000;
const WARN_EMA_GAP_MS = 140;
const BLOCK_EMA_GAP_MS = 220;
const MAX_RECENT_STALLS = 3;

export type LatencyStatus = 'ok' | 'warn' | 'block';

export function classifyLatency(ms: number | null): LatencyStatus {
  if (ms === null || !Number.isFinite(ms) || ms < HIGH_LATENCY_WARN_MS) return 'ok';
  if (ms < HIGH_LATENCY_BLOCK_MS) return 'warn';
  return 'block';
}

// Tracks join RTT, inter-packet gaps, and stalls during an online match so sustained
// high latency warns players early and cleanly pauses online play in favor of Offline mode.
export class SessionLatencyGuard {
  private joinRtt: number | null = null;
  private lastPacketAt: number | null = null;
  private emaGap = 50;
  private degradedSince: number | null = null;
  private recentStalls: number[] = [];

  recordJoin(rttMs: number, now: number): LatencyStatus {
    this.joinRtt = Number.isFinite(rttMs) && rttMs >= 0 ? rttMs : null;
    if (this.joinRtt !== null && this.joinRtt >= HIGH_LATENCY_BLOCK_MS) {
      this.degradedSince ??= now;
      return 'warn';
    }
    if (this.joinRtt !== null && this.joinRtt >= HIGH_LATENCY_WARN_MS) {
      return 'warn';
    }
    return 'ok';
  }

  recordPacket(now: number): LatencyStatus {
    if (this.lastPacketAt !== null) {
      const gap = Math.max(0, now - this.lastPacketAt);
      this.emaGap += (gap - this.emaGap) * 0.2;
      if (gap >= STALL_GAP_MS) this.recentStalls.push(now);
    }
    this.recentStalls = this.recentStalls.filter(at => now - at <= STALL_WINDOW_MS);
    this.lastPacketAt = now;

    const severe = (this.joinRtt !== null && this.joinRtt >= HIGH_LATENCY_BLOCK_MS)
      || this.emaGap >= BLOCK_EMA_GAP_MS
      || this.recentStalls.length >= MAX_RECENT_STALLS;
    if (severe) {
      this.degradedSince ??= now;
      return now - this.degradedSince >= SUSTAINED_HIGH_LATENCY_MS ? 'block' : 'warn';
    }
    if ((this.joinRtt !== null && this.joinRtt >= HIGH_LATENCY_WARN_MS) || this.emaGap >= WARN_EMA_GAP_MS) {
      this.degradedSince = null;
      return 'warn';
    }
    this.degradedSince = null;
    return 'ok';
  }

  checkStall(now: number): LatencyStatus {
    if (this.lastPacketAt === null) return 'ok';
    const sincePacket = now - this.lastPacketAt;
    if (sincePacket >= SUSTAINED_HIGH_LATENCY_MS) return 'block';
    if (sincePacket >= STALL_GAP_MS) {
      this.degradedSince ??= now;
      return now - this.degradedSince >= SUSTAINED_HIGH_LATENCY_MS ? 'block' : 'warn';
    }
    if (this.degradedSince !== null) {
      return now - this.degradedSince >= SUSTAINED_HIGH_LATENCY_MS ? 'block' : 'warn';
    }
    return 'ok';
  }

  reset() {
    this.joinRtt = null;
    this.lastPacketAt = null;
    this.emaGap = 50;
    this.degradedSince = null;
    this.recentStalls = [];
  }
}
