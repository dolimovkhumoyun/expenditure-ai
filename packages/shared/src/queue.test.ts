import { describe, it, expect } from 'vitest';
import { MESSAGES_QUEUE, MessageJobSchema } from './queue.js';

describe('message queue contract', () => {
  it('names the queue "messages"', () => {
    expect(MESSAGES_QUEUE).toBe('messages');
  });

  it('round-trips a valid job payload through the shared schema', () => {
    const job = {
      updateId: 42,
      chatId: '-1001234567890',
      userId: '987654321',
      messageId: 7,
      source: 'TEXT' as const,
      text: 'kecha go‘shtga 120 ming ketdi',
    };
    const parsed = MessageJobSchema.parse(job);
    expect(parsed).toEqual(job);
  });

  it('defaults source to TEXT and allows missing text', () => {
    const parsed = MessageJobSchema.parse({
      updateId: 1,
      chatId: '1',
      userId: '2',
      messageId: 3,
    });
    expect(parsed.source).toBe('TEXT');
    expect(parsed.text).toBeUndefined();
  });

  it('rejects a non-numeric chatId', () => {
    expect(() =>
      MessageJobSchema.parse({ updateId: 1, chatId: 'abc', userId: '2', messageId: 3 }),
    ).toThrow();
  });
});
