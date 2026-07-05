/**
 * Provider-agnostic text-LLM interface (CLAUDE.md module boundary: `llm/` = adapters + prompts, no
 * DB access). The worker depends only on {@link TextLlmProvider}; the concrete DeepSeek adapter is
 * swapped for a mock in tests (docs/testing.md §1). Prompts build the provider-neutral message array.
 */
import type { TokenUsage } from '@budget/shared';
import { createDeepSeekProvider } from './deepseek.js';

/** A single chat message in the neutral prompt format. */
export interface PromptMessage {
  role: 'system' | 'user';
  content: string;
}

/** Raw model output plus token accounting. Callers validate `content` with a zod schema. */
export interface LlmResult {
  content: string;
  usage: TokenUsage;
}

export interface ClassifyInput {
  text: string;
  senderName?: string;
}

export interface ExtractInput {
  text: string;
  senderName?: string;
  /** Current datetime in the chat's timezone (docs/llm-pipeline.md §3 — resolves "kecha"/"вчера"). */
  nowLocal: string;
  timezone: string;
  /** The chat's active category codes; the model must pick one of these. */
  categoryCodes: string[];
  memberNames: string[];
  defaultCurrency: string;
  language: string;
  /** On the single retry, the zod error from the first attempt (docs/llm-pipeline.md §3). */
  retryError?: string;
}

/** One tool the model may call in the Q&A loop (OpenAI-style function schema, docs/llm-pipeline.md §6). */
export interface ToolDef {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** A tool invocation the model requested — `arguments` is a JSON string, validated by the runtime. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** Provider-neutral conversation turn for the Q&A tool-calling loop. */
export type ChatTurn =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

/** One round-trip of the tool-calling loop: either tool calls to run, or the final answer in `content`. */
export interface ToolTurnResult {
  content: string | null;
  toolCalls: ToolCall[];
  usage: TokenUsage;
}

export interface TextLlmProvider {
  classify(input: ClassifyInput): Promise<LlmResult>;
  extract(input: ExtractInput): Promise<LlmResult>;
  /**
   * One Q&A turn: send the conversation + tool schemas, get back either tool calls to execute or a
   * final answer. The processor drives the loop (executing tools against the DB) since `llm/` has no DB
   * access (module boundary).
   */
  chatWithTools(messages: ChatTurn[], tools: ToolDef[], maxTokens: number): Promise<ToolTurnResult>;
}

/** The production provider. Boot-safe: constructing never throws; a missing key fails at call time. */
export function createTextProvider(): TextLlmProvider {
  return createDeepSeekProvider();
}
