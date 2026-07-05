/**
 * Redis-backed abuse controls shared by the server (gates, before enqueue) and the worker (daily-spend
 * accounting): a token-bucket rate limiter, the global daily-budget counter, and the once-per-day
 * quota-notice throttle (docs/tenancy.md §2–3). Lives in `packages/shared` because both apps need it and
 * this package already owns `config` + the Redis connection factory.
 *
 * The client is created lazily on first use so importing this module (e.g. in unit tests that never call
 * these functions) never opens a socket.
 */
import type { Redis } from 'ioredis';
import { config } from './config.js';
import { createRedisConnection } from './queue.js';

let client: Redis | undefined;

/**
 * The abuse-control Redis client (separate from the BullMQ connection), created lazily on first use.
 * Returns null under `NODE_ENV=test` unless a fake was injected via {@link setRateLimitRedis} — so unit
 * tests never open a socket and each function falls back to its fail-open default.
 */
function redis(): Redis | null {
  if (client) return client;
  if (config.NODE_ENV === 'test') return null;
  client = createRedisConnection();
  return client;
}

/** Testing seam — inject a fake client (e.g. ioredis-mock) and reset (pass undefined) between tests. */
export function setRateLimitRedis(fake: Redis | undefined): void {
  client = fake;
}

/**
 * Atomic token bucket. `capacity` is the burst size, `refillPerMin` the sustained rate. Returns true if
 * a token was available (request allowed), false if the bucket was empty (drop). State is a hash
 * `{tokens, ts}` with a TTL so idle buckets self-expire.
 */
const TOKEN_BUCKET_LUA = `
local data = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
local capacity = tonumber(ARGV[1])
local refillPerSec = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
if tokens == nil then
  tokens = capacity
  ts = now
end
local elapsed = math.max(0, now - ts) / 1000.0
tokens = math.min(capacity, tokens + elapsed * refillPerSec)
local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4]))
return allowed
`;

export async function takeToken(
  key: string,
  capacity: number,
  refillPerMin: number,
  now: number = Date.now(),
): Promise<boolean> {
  const r = redis();
  if (!r) return true; // fail open — never block the pipeline when the limiter is unavailable.
  const refillPerSec = refillPerMin / 60;
  // TTL long enough to fully refill an idle bucket; then the next call starts fresh anyway.
  const ttl = Math.ceil((capacity / refillPerSec) * 2) + 1;
  const res = await r.eval(
    TOKEN_BUCKET_LUA,
    1,
    key,
    String(capacity),
    String(refillPerSec),
    String(now),
    String(ttl),
  );
  return res === 1;
}

/** UTC calendar-day key ("2026-07-05") and the seconds remaining until the next UTC midnight. */
function utcDay(now: Date): { key: string; secondsToMidnight: number } {
  const key = now.toISOString().slice(0, 10);
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return { key, secondsToMidnight: Math.ceil((nextMidnight - now.getTime()) / 1000) };
}

/**
 * True at most once per UTC day per chat — the caller sends the quota notice only on a true result, then
 * stays silent (docs/tenancy.md §2). Backed by `SET ... NX EX`.
 */
export async function shouldSendQuotaNotice(
  chatId: bigint,
  now: Date = new Date(),
): Promise<boolean> {
  const r = redis();
  if (!r) return true; // fail open — better to over-notify than never, when the throttle is unavailable.
  const { key, secondsToMidnight } = utcDay(now);
  const res = await r.set(`notice:${chatId}:${key}`, '1', 'EX', secondsToMidnight, 'NX');
  return res === 'OK';
}

/** Add to today's global LLM spend counter (docs/tenancy.md §3). Called from the worker accounting path. */
export async function addDailySpend(usd: number, now: Date = new Date()): Promise<void> {
  const r = redis();
  if (!r || !usd) return;
  const { key, secondsToMidnight } = utcDay(now);
  await r.incrbyfloat(`spend:${key}`, usd);
  // Keep it a little past midnight so a late-running gate still sees the day's total.
  await r.expire(`spend:${key}`, secondsToMidnight + 3600);
}

/** Today's global LLM spend in USD (0 if none). Read by the budget circuit breaker before enqueue. */
export async function getDailySpend(now: Date = new Date()): Promise<number> {
  const r = redis();
  if (!r) return 0; // fail open — an unavailable breaker never blocks essential work.
  const { key } = utcDay(now);
  const raw = await r.get(`spend:${key}`);
  return raw ? Number(raw) : 0;
}

// ── Admin login lockout (docs/security.md §3) ──────────────────────────────
// Brute-force protection for the admin panel: a rolling per-email failure counter. The server's auth
// route applies the threshold (ADMIN_LOGIN_MAX_FAILURES). Fail-open like the rest of this module — an
// unavailable Redis never bricks operator login; tests inject a fake via setRateLimitRedis.

/** Failure window: counters reset this many seconds after the last failed attempt. */
const LOGIN_FAIL_WINDOW_SECONDS = 15 * 60;

const loginKey = (email: string): string => `login:fail:${email.toLowerCase()}`;

/** Increment an email's failed-login counter (sliding TTL) and return the new total. 0 if Redis down. */
export async function incrLoginFailures(email: string): Promise<number> {
  const r = redis();
  if (!r) return 0;
  const key = loginKey(email);
  const count = await r.incr(key);
  await r.expire(key, LOGIN_FAIL_WINDOW_SECONDS);
  return count;
}

/** Current failed-login count for an email (0 if none / Redis down). */
export async function getLoginFailures(email: string): Promise<number> {
  const r = redis();
  if (!r) return 0;
  const raw = await r.get(loginKey(email));
  return raw ? Number(raw) : 0;
}

/** Clear an email's failed-login counter — called after a successful login. */
export async function clearLoginFailures(email: string): Promise<void> {
  const r = redis();
  if (!r) return;
  await r.del(loginKey(email));
}
