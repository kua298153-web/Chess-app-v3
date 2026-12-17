import type { ClockDelayType, Side, TimeControlConfig } from '../types/chess.ts';

export const PRESET_TIME_CONTROLS: TimeControlConfig[] = [
  {
    id: 'unlimited',
    label: 'Unlimited',
    category: 'unlimited',
    baseSeconds: 0,
    incrementSeconds: 0,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'bullet_1_0',
    label: '1+0 Bullet',
    category: 'bullet',
    baseSeconds: 60,
    incrementSeconds: 0,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'bullet_2_1',
    label: '2+1 Bullet',
    category: 'bullet',
    baseSeconds: 120,
    incrementSeconds: 1,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'blitz_3_0',
    label: '3+0 Blitz',
    category: 'blitz',
    baseSeconds: 180,
    incrementSeconds: 0,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'blitz_3_2',
    label: '3+2 Blitz',
    category: 'blitz',
    baseSeconds: 180,
    incrementSeconds: 2,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'blitz_5_3',
    label: '5+3 Blitz',
    category: 'blitz',
    baseSeconds: 300,
    incrementSeconds: 3,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'rapid_10_0',
    label: '10+0 Rapid',
    category: 'rapid',
    baseSeconds: 600,
    incrementSeconds: 0,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'rapid_15_10',
    label: '15+10 Rapid',
    category: 'rapid',
    baseSeconds: 900,
    incrementSeconds: 10,
    delaySeconds: 0,
    delayType: 'increment',
  },
  {
    id: 'classical_30_20',
    label: '30+20 Classical',
    category: 'classical',
    baseSeconds: 1800,
    incrementSeconds: 20,
    delaySeconds: 0,
    delayType: 'increment',
  },
];

export function createCustomTimeControl(
  baseMinutes: number,
  incrementSeconds: number,
  delaySeconds = 0,
  delayType: ClockDelayType = 'increment'
): TimeControlConfig {
  const safeBaseMin = Math.max(0.5, Math.min(180, baseMinutes));
  const safeInc = Math.max(0, Math.min(120, Math.round(incrementSeconds)));
  const safeDelay = Math.max(0, Math.min(60, Math.round(delaySeconds)));
  const baseSeconds = Math.round(safeBaseMin * 60);
  const suffix =
    delayType === 'increment'
      ? `+${safeInc}`
      : delayType === 'bronstein'
        ? `+B${safeDelay}`
        : `+D${safeDelay}`;
  return {
    id: `custom_${baseSeconds}_${safeInc}_${safeDelay}_${delayType}`,
    label: `${safeBaseMin >= 1 ? Math.round(safeBaseMin) : safeBaseMin}${suffix} Custom`,
    category: 'custom',
    baseSeconds,
    incrementSeconds: delayType === 'increment' ? safeInc : 0,
    delaySeconds: delayType === 'increment' ? 0 : safeDelay,
    delayType,
  };
}

export function formatClockMs(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSec = Math.floor(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (clamped < 20_000 && clamped > 0) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function applyClockMoveCompletion(params: {
  remainingMs: number;
  elapsedOnMoveMs: number;
  tc: TimeControlConfig;
}): number {
  const { remainingMs, elapsedOnMoveMs, tc } = params;
  if (tc.category === 'unlimited' || tc.baseSeconds <= 0) return 0;

  if (tc.delayType === 'simple') {
    const billable = Math.max(0, elapsedOnMoveMs - tc.delaySeconds * 1000);
    return Math.max(0, remainingMs - billable);
  }
  if (tc.delayType === 'bronstein') {
    const afterSpend = Math.max(0, remainingMs - elapsedOnMoveMs);
    if (afterSpend <= 0) return 0;
    const refund = Math.min(elapsedOnMoveMs, tc.delaySeconds * 1000);
    return afterSpend + refund;
  }
  const afterSpend = Math.max(0, remainingMs - elapsedOnMoveMs);
  if (afterSpend <= 0) return 0;
  return afterSpend + tc.incrementSeconds * 1000;
}

export function getTurnStartDelayRemainingMs(tc: TimeControlConfig): number {
  if (tc.delayType === 'simple' && tc.delaySeconds > 0) {
    return tc.delaySeconds * 1000;
  }
  return 0;
}

export function initialClocksForTimeControl(tc: TimeControlConfig): Record<Side, number> {
  const baseMs = tc.category === 'unlimited' ? 0 : tc.baseSeconds * 1000;
  return { white: baseMs, black: baseMs };
}
