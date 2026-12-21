import type { ScheduleDeadline } from 'dougong';

export function afterMilliseconds(delay: number): ScheduleDeadline {
  // Native timers can expire almost immediately on overflow.
  if (!Number.isFinite(delay) || delay <= 0 || delay > 2 ** 31 - 1)
    throw new RangeError('Invalid timer delay');
  return (expire) => {
    const timer = setTimeout(expire, delay);
    return { [Symbol.dispose]: () => clearTimeout(timer) };
  };
}
