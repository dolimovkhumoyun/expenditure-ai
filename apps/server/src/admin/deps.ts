/**
 * Dependencies injected into the admin API at registration (index.ts wires the real ones; tests pass
 * fakes). Keeping Telegram behind an interface lets route tests assert "a message was sent to the chat"
 * without a live bot.
 */
export interface AdminTelegram {
  /** Deliver a message into a chat (suspend notices, service messages, support replies). */
  sendMessage(chatId: bigint, text: string): Promise<void>;
}

export interface AdminDeps {
  telegram: AdminTelegram;
}
