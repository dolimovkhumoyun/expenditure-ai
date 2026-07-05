/**
 * DeepSeek-V3 adapter (OpenAI-compatible chat completions). No DB access (module boundary).
 * Temperature 0 for determinism; JSON response format; classification is capped tight
 * (docs/llm-pipeline.md §2). A missing key throws at call time so the worker still boots without one.
 */
import { config } from '@budget/shared';
import type {
  ChatTurn,
  ClassifyInput,
  ExtractInput,
  LlmResult,
  PromptMessage,
  TextLlmProvider,
  ToolDef,
  ToolTurnResult,
} from './provider.js';
import { classifyPrompt } from './prompts/classify.js';
import { extractPrompt } from './prompts/extract.js';

interface DeepSeekToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
interface DeepSeekResponse {
  choices?: Array<{ message?: { content?: string; tool_calls?: DeepSeekToolCall[] } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

async function complete(messages: PromptMessage[], maxTokens: number): Promise<LlmResult> {
  if (!config.DEEPSEEK_API_KEY) {
    throw new Error('DEEPSEEK_API_KEY is not configured — cannot run the text pipeline');
  }

  const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: config.DEEPSEEK_MODEL,
      messages,
      temperature: 0,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
    }),
  });

  if (!res.ok) {
    throw new Error(`DeepSeek request failed: ${res.status} ${res.statusText}`);
  }

  const body = (await res.json()) as DeepSeekResponse;
  return {
    content: body.choices?.[0]?.message?.content ?? '',
    usage: {
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
    },
  };
}

/** Translate provider-neutral turns to DeepSeek's OpenAI-compatible message shape. */
function toWireMessages(messages: ChatTurn[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'assistant') {
      return {
        role: 'assistant',
        content: m.content,
        ...(m.toolCalls && m.toolCalls.length > 0
          ? {
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: tc.arguments },
              })),
            }
          : {}),
      };
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    }
    return { role: m.role, content: m.content };
  });
}

/**
 * One Q&A turn with function calling (docs/llm-pipeline.md §6). OpenAI-compatible `tools` +
 * `tool_choice: 'auto'`; no `response_format` (the model returns either tool calls or prose). Parses
 * `message.tool_calls` into the neutral {@link ToolTurnResult}.
 */
async function chatWithTools(
  messages: ChatTurn[],
  tools: ToolDef[],
  maxTokens: number,
): Promise<ToolTurnResult> {
  if (!config.DEEPSEEK_API_KEY) {
    throw new Error('DEEPSEEK_API_KEY is not configured — cannot run Q&A');
  }

  const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: config.DEEPSEEK_MODEL,
      messages: toWireMessages(messages),
      temperature: 0,
      max_tokens: maxTokens,
      tools,
      tool_choice: 'auto',
    }),
  });

  if (!res.ok) {
    throw new Error(`DeepSeek request failed: ${res.status} ${res.statusText}`);
  }

  const body = (await res.json()) as DeepSeekResponse;
  const message = body.choices?.[0]?.message;
  return {
    content: message?.content ?? null,
    toolCalls: (message?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: tc.function.arguments,
    })),
    usage: {
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
    },
  };
}

export function createDeepSeekProvider(): TextLlmProvider {
  return {
    classify: (input: ClassifyInput) => complete(classifyPrompt(input), 20),
    extract: (input: ExtractInput) => complete(extractPrompt(input), 400),
    chatWithTools,
  };
}
