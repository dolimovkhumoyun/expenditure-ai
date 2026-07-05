import { describe, it, expect } from 'vitest';
import {
  VOICE_TOO_LONG,
  VOICE_UNCLEAR,
  voiceTooLongMessage,
  voiceUnclearMessage,
  type Lang,
} from './replies.js';

const LANGS: Lang[] = ['uz', 'ru', 'en'];

/** Voice error copy must exist in every supported language (docs/llm-pipeline.md §5). */
describe('voice reply copy', () => {
  it('has a non-empty VOICE_TOO_LONG / VOICE_UNCLEAR string per language', () => {
    for (const lang of LANGS) {
      expect(VOICE_TOO_LONG[lang].length).toBeGreaterThan(0);
      expect(VOICE_UNCLEAR[lang].length).toBeGreaterThan(0);
      expect(voiceTooLongMessage(lang)).toBe(VOICE_TOO_LONG[lang]);
      expect(voiceUnclearMessage(lang)).toBe(VOICE_UNCLEAR[lang]);
    }
  });
});
