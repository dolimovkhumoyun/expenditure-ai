import { describe, it, expect } from 'vitest';
import { loadConfig } from './config.js';

const validEnv = {
  BOT_TOKEN: 'abc123',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadConfig', () => {
  it('parses a valid environment and applies defaults', () => {
    const cfg = loadConfig(validEnv as NodeJS.ProcessEnv);
    expect(cfg.BOT_TOKEN).toBe('abc123');
    expect(cfg.DEFAULT_TIMEZONE).toBe('Asia/Tashkent');
    expect(cfg.DEFAULT_CURRENCY).toBe('UZS');
    expect(cfg.CONFIDENCE_THRESHOLD).toBe(0.7);
    expect(cfg.GLOBAL_DAILY_BUDGET_USD).toBe(10);
    expect(cfg.NODE_ENV).toBe('development');
    expect(cfg.LOG_LEVEL).toBe('info');
    expect(cfg.SHOW_TYPING_INDICATOR).toBe(true);
  });

  it('parses SHOW_TYPING_INDICATOR as a boolean and can be disabled', () => {
    expect(loadConfig({ ...validEnv, SHOW_TYPING_INDICATOR: 'false' } as NodeJS.ProcessEnv).SHOW_TYPING_INDICATOR).toBe(false);
    expect(loadConfig({ ...validEnv, SHOW_TYPING_INDICATOR: '1' } as NodeJS.ProcessEnv).SHOW_TYPING_INDICATOR).toBe(true);
  });

  it('coerces numeric env vars from strings', () => {
    const cfg = loadConfig({ ...validEnv, CONFIDENCE_THRESHOLD: '0.5' } as NodeJS.ProcessEnv);
    expect(cfg.CONFIDENCE_THRESHOLD).toBe(0.5);
  });

  it('throws with a readable message when DATABASE_URL is missing', () => {
    const { DATABASE_URL: _omit, ...rest } = validEnv;
    void _omit;
    expect(() => loadConfig(rest as NodeJS.ProcessEnv)).toThrowError(/DATABASE_URL/);
  });

  it('rejects a confidence threshold outside 0..1', () => {
    expect(() =>
      loadConfig({ ...validEnv, CONFIDENCE_THRESHOLD: '2' } as NodeJS.ProcessEnv),
    ).toThrowError(/CONFIDENCE_THRESHOLD/);
  });

  it('applies admin auth defaults', () => {
    const cfg = loadConfig(validEnv as NodeJS.ProcessEnv);
    expect(cfg.ADMIN_ACCESS_TTL).toBe('15m');
    expect(cfg.ADMIN_REFRESH_TTL_DAYS).toBe(30);
    expect(cfg.ADMIN_LOGIN_MAX_FAILURES).toBe(10);
  });

  it('requires admin secrets in production', () => {
    expect(() =>
      loadConfig({ ...validEnv, NODE_ENV: 'production' } as NodeJS.ProcessEnv),
    ).toThrowError(/ADMIN_JWT_SECRET/);
  });

  it('accepts production when admin secrets are present', () => {
    const cfg = loadConfig({
      ...validEnv,
      NODE_ENV: 'production',
      ADMIN_JWT_SECRET: 'jwt-secret',
      ADMIN_REFRESH_SECRET: 'refresh-secret',
      ADMIN_WEB_ORIGIN: 'https://admin.example.com',
    } as NodeJS.ProcessEnv);
    expect(cfg.NODE_ENV).toBe('production');
    expect(cfg.ADMIN_WEB_ORIGIN).toBe('https://admin.example.com');
  });
});
