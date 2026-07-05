# LLM Pipeline — Detailed Requirements

The pipeline runs inside workers, after tenancy/quota gates have passed (see tenancy.md).

## 1. Pre-Filters (code, zero cost)

Skip before any LLM call:
- Bot's own messages, service messages, stickers, non-receipt media without caption.
- Text < 4 chars.
- Optional digit heuristic: messages with no digits AND no spelled-number keywords (`ming`, `тысяч`, `сто`, `млн`, `k`, `к`...) can skip classification. Keep keyword list in `packages/shared`; measure false-negative rate on fixtures before enabling.

## 2. Classification (every surviving text/voice message)

- Input: message text (or transcript) + sender name.
- Output (zod-validated): `{ is_transaction: boolean }`
- Model: DeepSeek-V3, temperature 0, max_tokens 20.
- **Silence rule:** if `false`, the bot does absolutely nothing — no reply, no reaction.

## 3. Extraction

- Input: text/transcript, sender name, current datetime in the **chat's timezone**, the **chat's category codes**, chat member names, chat default currency.
- Output schema (zod):

```ts
{
  amount: number,            // positive
  currency: "UZS"|"USD"|"EUR"|"PLN",
  type: "EXPENSE"|"INCOME",
  category: string,          // one of the chat's category codes
  merchant: string | null,
  date: string,              // ISO; resolve "kecha"/"вчера" from chat-local now
  description: string,       // short, in the message's original language
  confidence: number         // 0..1
}
```

- Colloquial amounts must work: `120 ming` = 120,000; `50к` = 50,000; `1.5 млн` = 1,500,000; `$20` = 20 USD. Deterministic parsing helpers in `utils/currency.ts` back up the LLM.
- Invalid JSON → retry once with the validation error appended; second failure → log, reply "couldn't parse, please rephrase" (in chat language).
- `confidence < CONFIDENCE_THRESHOLD` (default 0.7) → save as `PENDING`, reply with a clarifying question + inline buttons (confirm / edit / discard).

## 4. Receipts (photos)

- Quota gate: `receipts` counter (see tenancy.md).
- Largest-resolution photo → Gemini 2.5 Flash with receipt-specific extraction prompt.
- Receipts may be in Uzbek or Russian; totals usually UZS. Extract the **grand total** as one transaction; line items optionally summarized into `description`.
- Not a receipt → treat as non-transaction, stay silent.

## 5. Voice

- Quota gate: `voiceMinutes`.
- Download OGG → Whisper API (auto language detect) → transcript → normal classify/extract path. Store transcript in `rawText`.
- Reject audio > 2 minutes with a polite reply (cost control).

## 6. Q&A / Reports

- Trigger: bot @mention, reply to the bot, or `/ask`. Never on ordinary messages. Quota gate: `qaRequests`.
- Tool-calling with **whitelisted, read-only, chat-scoped** functions only — the LLM never writes SQL:
  - `getTotal({from, to, category?, userId?, currency?})`
  - `getBreakdownByCategory({from, to})`
  - `getBreakdownByUser({from, to})`
  - `getRecentTransactions({limit})`
- All tools receive `chatId` injected by the runtime — never from the LLM.
- Reply in the language of the question.
- Static commands (no LLM): `/month`, `/week`, `/undo` (soft-deletes caller's last transaction).

## 7. Confirmation UX

- Saved transaction → short group reply: `✅ 120 000 UZS · 🍖 food · Aziz · 03.07` + inline `[✏️ Fix] [🗑 Delete]`.
- `Fix` → bot asks what to change; the user's reply-to message is parsed as a correction.
- Only the original payer or a chat admin/owner can fix/delete.

## 8. Usage & Cost Tracking

Every LLM/Whisper call records input/output tokens (or audio seconds) and estimated USD cost into the chat's monthly `Usage` row. This powers quotas, the admin usage dashboard, and the global budget alarm.

## 9. Prompt Management

- Prompts live in `apps/worker/src/llm/prompts/` as exported template functions.
- Any prompt change requires re-running fixture tests and the live eval (`pnpm eval`).
