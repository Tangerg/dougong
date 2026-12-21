import type { HostOptions } from './host-api.js';
import type { Logger } from '../observation/logger.js';
import type { InstanceMetadata } from '../composition/plugin.js';
import type { Lifetime } from '../lifetime/lifetime.js';

export function createScopedLogger(
  log: HostOptions['log'],
  metadata: InstanceMetadata,
  owner: Lifetime,
): Logger {
  const binding = owner.bind({ log, metadata });
  const method =
    (level: keyof Logger): Logger[typeof level] =>
    (message, ...details) => {
      const { log: write, metadata: instance } = binding();
      write?.({ level, message, instance, details });
    };
  return Object.freeze({
    debug: method('debug'),
    info: method('info'),
    warn: method('warn'),
    error: method('error'),
  });
}
