/**
 * JSON-safe serialization helpers. Postgres BigInt (chat/user ids) and Prisma Decimal (money) don't
 * survive `JSON.stringify`, so admin DTOs convert them explicitly: ids → strings, money → strings,
 * cost/token aggregates → numbers (safe range for USD spend and token counts).
 */
import { Prisma } from '@budget/db';

/** BigInt (or null) → string (or null). */
export function idStr(v: bigint | null | undefined): string | null {
  return v == null ? null : v.toString();
}

/** Prisma Decimal → string, preserving exact money value. */
export function decimalStr(v: Prisma.Decimal | null | undefined): string {
  return v == null ? '0' : v.toString();
}

/** Prisma Decimal → number, for cost/spend aggregates rendered in charts. */
export function decimalNum(v: Prisma.Decimal | number | null | undefined): number {
  if (v == null) return 0;
  return typeof v === 'number' ? v : Number(v.toString());
}
