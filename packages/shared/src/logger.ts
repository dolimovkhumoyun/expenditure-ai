import { pino, type Logger } from 'pino';
import { config, isProduction } from './config.js';

/**
 * Shared pino logger. Hard Rule #10: production logs never contain message text or amounts — only
 * ids and metadata. We redact common sensitive fields defensively so a stray object never leaks.
 */
export const logger: Logger = pino({
  level: config.LOG_LEVEL,
  redact: {
    paths: ['text', 'rawText', 'message', 'amount', 'caption', '*.text', '*.rawText'],
    remove: true,
  },
  ...(isProduction() ? {} : { transport: { target: 'pino-pretty', options: { colorize: true } } }),
});

export type { Logger };
