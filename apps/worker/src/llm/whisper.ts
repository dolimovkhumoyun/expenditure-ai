/**
 * OpenAI Whisper adapter (speech-to-text). No DB access (module boundary). Auto-detects the language
 * (docs/llm-pipeline.md §5) — users mix uz/ru/en. A missing key throws at call time so the worker
 * still boots without one. The transcript then flows through the normal classify → extract path.
 */
import { config } from '@budget/shared';

export interface VoiceTranscription {
  text: string;
}

export interface VoiceLlmProvider {
  transcribe(audio: Buffer, filename?: string): Promise<VoiceTranscription>;
}

interface WhisperResponse {
  text?: string;
}

async function transcribe(audio: Buffer, filename = 'audio.ogg'): Promise<VoiceTranscription> {
  if (!config.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is not configured — cannot transcribe voice');
  }

  const form = new FormData();
  // Telegram voice notes are OGG/Opus; Whisper detects the format from the blob.
  form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/ogg' }), filename);
  form.append('model', config.WHISPER_MODEL);
  // No `language` param → Whisper auto-detects (uz/ru/en are mixed freely).

  const res = await fetch(`${config.OPENAI_BASE_URL}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.OPENAI_API_KEY}` },
    body: form,
  });

  if (!res.ok) {
    throw new Error(`Whisper request failed: ${res.status} ${res.statusText}`);
  }

  const body = (await res.json()) as WhisperResponse;
  return { text: (body.text ?? '').trim() };
}

export function createVoiceProvider(): VoiceLlmProvider {
  return { transcribe };
}
