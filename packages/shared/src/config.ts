import { z } from 'zod';

/**
 * Single boot-time config gate (docs/environment.md). Every app imports `config` from here and
 * fails fast with a readable error on missing/malformed env. Secrets never get logged.
 *
 * Phase 0 note: LLM provider keys and admin secrets are optional so the skeleton boots without
 * them; later phases tighten these to required where used.
 */
/** Treat an empty env var (`FOO=`) as unset so optional fields don't fail validation. */
const emptyToUndefined = (v: unknown): unknown => (v === '' ? undefined : v);

/** Optional URL that tolerates being present-but-blank in .env (common for dev placeholders). */
const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());

const EnvSchema = z.object({
  // Telegram
  BOT_TOKEN: z.string().min(1, 'BOT_TOKEN is required'),
  WEBHOOK_URL: optionalUrl,
  WEBHOOK_SECRET: z.string().optional(),

  // Data stores
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),

  // LLM providers (optional until their phase)
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().url().default('https://api.deepseek.com'),
  DEEPSEEK_MODEL: z.string().default('deepseek-chat'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta'),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  WHISPER_MODEL: z.string().default('whisper-1'),
  /** Reject voice notes longer than this (cost control, docs/llm-pipeline.md §5). */
  VOICE_MAX_SECONDS: z.coerce.number().int().positive().default(120),

  // Product defaults
  DEFAULT_TIMEZONE: z.string().default('Asia/Tashkent'),
  DEFAULT_CURRENCY: z.string().default('UZS'),
  CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.7),
  GLOBAL_DAILY_BUDGET_USD: z.coerce.number().positive().default(10),
  /** Show a "typing…" chat action while the worker processes a message (UX feedback). */
  SHOW_TYPING_INDICATOR: z.preprocess(
    (v) => (v === undefined || v === '' ? true : v === 'true' || v === '1'),
    z.boolean(),
  ),

  // Admin panel (Phase 7). Secrets are optional in dev/test so the skeleton boots without them, but
  // required in production — enforced by the superRefine below.
  ADMIN_JWT_SECRET: z.string().optional(),
  ADMIN_REFRESH_SECRET: z.string().optional(),
  ADMIN_WEB_ORIGIN: z.string().optional(),
  /** Access-token lifetime (jsonwebtoken `expiresIn` string, e.g. "15m"). */
  ADMIN_ACCESS_TTL: z.string().default('15m'),
  /** Refresh-token / session lifetime in days. */
  ADMIN_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** Failed-login attempts before an email is locked out (docs/security.md §3). */
  ADMIN_LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(10),

  // Ops
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
}).superRefine((env, ctx) => {
  // In production the admin API must have real secrets + a locked CORS origin — never boot without them.
  if (env.NODE_ENV === 'production') {
    for (const key of ['ADMIN_JWT_SECRET', 'ADMIN_REFRESH_SECRET', 'ADMIN_WEB_ORIGIN'] as const) {
      if (!env[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} is required in production`,
        });
      }
    }
  }
});

export type Config = z.infer<typeof EnvSchema>;

/**
 * Parse the given environment (defaults to `process.env`). Throws a formatted error listing every
 * invalid/missing variable. Exported for testability; apps use the eager `config` singleton below.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}

export const config: Config = loadConfig();

export const isProduction = (): boolean => config.NODE_ENV === 'production';
