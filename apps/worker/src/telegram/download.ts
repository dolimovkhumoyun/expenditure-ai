/**
 * Downloads a Telegram file (voice OGG) to a Buffer, in the worker (Hard Rule #4: the webhook does no
 * heavy work — the server only forwards the `file_id`). Two hops: `getFile` resolves a `file_path`,
 * then the file is fetched from the Bot API file endpoint. The bot token never leaves this process.
 */
import { Api } from 'grammy';
import { config } from '@budget/shared';

/** Resolve a `file_id` to its bytes via the Bot API. Throws on any HTTP/API failure. */
export async function downloadTelegramFile(fileId: string, api?: Api): Promise<Buffer> {
  const client = api ?? new Api(config.BOT_TOKEN);
  const file = await client.getFile(fileId);
  if (!file.file_path) {
    throw new Error(`getFile returned no file_path for ${fileId}`);
  }

  const url = `https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Telegram file download failed: ${res.status} ${res.statusText}`);
  }
  return Buffer.from(await res.arrayBuffer());
}
