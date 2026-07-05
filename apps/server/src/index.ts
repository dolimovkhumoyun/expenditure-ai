import Fastify, { type FastifyInstance } from 'fastify';
import { logger } from '@budget/shared';
import { bot } from './bot/index.js';
import { messagesQueue } from './queue.js';
import { registerAdminApi } from './admin/index.js';
import type { AdminTelegram } from './admin/deps.js';

/**
 * apps/server boot: Fastify HTTP server (health endpoint now; admin API + webhook later) plus the
 * grammY bot in polling mode for dev (webhook mode arrives in Phase 9).
 */
const HTTP_PORT = Number(process.env.PORT ?? 3000);

async function main(): Promise<void> {
  const app = Fastify({ loggerInstance: logger });

  app.get('/health', async () => ({ status: 'ok' }));

  // Admin API (Phase 7). The bot delivers operator-triggered messages (suspend notices, service
  // messages, support replies) into chats.
  const telegram: AdminTelegram = {
    sendMessage: async (chatId, text) => {
      await bot.api.sendMessage(Number(chatId), text);
    },
  };
  // The instance carries a custom pino logger generic; the admin plugin only needs the default surface.
  await registerAdminApi(app as unknown as FastifyInstance, { telegram });

  await app.listen({ host: '0.0.0.0', port: HTTP_PORT });
  logger.info({ port: HTTP_PORT }, 'server listening');

  // Dev: long-polling. Prod (Phase 9) switches to webhook mode with a secret token. A polling failure
  // (e.g. an invalid token in a local/e2e run) must not take down the HTTP admin API.
  bot
    .start({
      onStart: (info) => logger.info({ username: info.username }, 'bot polling started'),
    })
    .catch((err) => logger.error({ err: (err as Error).message }, 'bot polling failed; admin API still served'));

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'shutting down server');
    await bot.stop();
    await app.close();
    await messagesQueue.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'server failed to start');
  process.exit(1);
});
