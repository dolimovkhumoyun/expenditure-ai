# Database Schema (Multi-Tenant)

PostgreSQL 16, managed via Prisma migrations. **Tenant = Telegram chat.**

## 1. Schema (Prisma-style)

```prisma
// ── Tenancy ────────────────────────────────────────────────

model Chat {
  id              BigInt     @id                 // Telegram chat id
  title           String
  type            String                          // group | supergroup
  plan            Plan       @default(FREE)       // FREE | PRO
  status          ChatStatus @default(ACTIVE)     // ACTIVE | SUSPENDED | LEFT
  suspendReason   String?
  language        String     @default("ru")       // uz | ru | en (bot replies)
  defaultCurrency String     @default("UZS")
  timezone        String     @default("Asia/Tashkent")
  onboardedAt     DateTime?
  createdAt       DateTime   @default(now())
  updatedAt       DateTime   @updatedAt

  members       ChatMember[]
  categories    Category[]
  transactions  Transaction[]
  usage         Usage[]
  subscriptions Subscription[]
}

model User {
  id           BigInt   @id                       // Telegram user id
  firstName    String
  username     String?
  languageCode String?
  isBanned     Boolean  @default(false)           // global ban (abuse)
  createdAt    DateTime @default(now())
  memberships  ChatMember[]
  transactions Transaction[]
}

model ChatMember {
  chatId   BigInt
  userId   BigInt
  role     MemberRole @default(MEMBER)            // OWNER | ADMIN | MEMBER
  joinedAt DateTime   @default(now())
  chat     Chat @relation(fields: [chatId], references: [id])
  user     User @relation(fields: [userId], references: [id])
  @@id([chatId, userId])
}

// ── Domain ─────────────────────────────────────────────────

model Category {
  id     Int    @id @default(autoincrement())
  chatId BigInt                                    // per-chat categories
  code   String                                    // "food", "transport", ...
  nameUz String
  nameRu String
  nameEn String
  isArchived Boolean @default(false)
  chat   Chat @relation(fields: [chatId], references: [id])
  transactions Transaction[]
  @@unique([chatId, code])
}

model Transaction {
  id           Int      @id @default(autoincrement())
  chatId       BigInt                              // TENANT KEY — required
  amount       Decimal  @db.Decimal(14, 2)
  currency     String   @db.VarChar(3)             // UZS | USD | EUR | PLN
  type         TxType   @default(EXPENSE)          // EXPENSE | INCOME
  categoryId   Int
  userId       BigInt                              // payer
  merchant     String?
  description  String?
  txDate       DateTime
  source       Source                              // TEXT | VOICE | RECEIPT
  confidence   Float
  rawMessageId BigInt
  rawText      String?
  status       TxStatus @default(CONFIRMED)        // PENDING | CONFIRMED | DELETED
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  chat     Chat     @relation(fields: [chatId], references: [id])
  category Category @relation(fields: [categoryId], references: [id])
  user     User     @relation(fields: [userId], references: [id])

  @@index([chatId, txDate])
  @@index([chatId, categoryId, txDate])
  @@index([chatId, userId, txDate])
}

// ── Quotas, usage, billing ─────────────────────────────────

model Usage {
  id            Int      @id @default(autoincrement())
  chatId        BigInt
  period        String                             // "2026-07" (month key)
  transactions  Int      @default(0)
  voiceMinutes  Float    @default(0)
  receipts      Int      @default(0)
  qaRequests    Int      @default(0)
  inputTokens   Int      @default(0)
  outputTokens  Int      @default(0)
  costUsd       Decimal  @default(0) @db.Decimal(10, 4)
  chat Chat @relation(fields: [chatId], references: [id])
  @@unique([chatId, period])
}

model Subscription {
  id          Int       @id @default(autoincrement())
  chatId      BigInt
  plan        Plan                                  // PRO
  starsAmount Int                                   // Telegram Stars paid
  telegramChargeId String @unique
  startsAt    DateTime
  expiresAt   DateTime
  createdAt   DateTime  @default(now())
  chat Chat @relation(fields: [chatId], references: [id])
  @@index([chatId, expiresAt])
}

// ── Admin panel ────────────────────────────────────────────

model AdminUser {
  id           Int       @id @default(autoincrement())
  email        String    @unique
  passwordHash String                               // argon2
  totpSecret   String?                              // 2FA
  role         AdminRole @default(SUPPORT)          // SUPERADMIN | SUPPORT
  isActive     Boolean   @default(true)
  lastLoginAt  DateTime?
  createdAt    DateTime  @default(now())
  auditLogs    AuditLog[]
}

model AuditLog {
  id          Int      @id @default(autoincrement())
  adminUserId Int
  action      String                                // "chat.suspend", "quota.override", ...
  targetType  String                                // "chat" | "user" | "subscription"
  targetId    String
  payload     Json?                                 // before/after or params
  createdAt   DateTime @default(now())
  adminUser   AdminUser @relation(fields: [adminUserId], references: [id])
  @@index([targetType, targetId])
  @@index([createdAt])
}

model QuotaOverride {
  chatId       BigInt   @id
  transactions Int?
  voiceMinutes Float?
  receipts     Int?
  qaRequests   Int?
  reason       String
  createdAt    DateTime @default(now())
}
```

## 2. Rules

- **Soft delete only** for transactions (`status = DELETED`); never hard-delete.
- All money as `Decimal`, never float.
- Every transaction keeps `rawMessageId` / `rawText` for traceability.
- On onboarding, seed default categories for the chat: `food, transport, utilities, health, education, household, clothing, gifts, debt, entertainment, other` (uz/ru/en names). Owners can rename/archive via `/settings`.
- `Usage` rows are upserted atomically (`increment`) — one row per chat per month.

## 3. Tenancy Guard (mandatory)

Cross-tenant data leaks are the #1 risk. Do not rely on developers remembering `where: { chatId }`:

- Implement a **Prisma client extension** in `packages/db` that requires `chatId` in every query against tenant-scoped models (`Transaction`, `Category`, `Usage`, `Subscription`, `ChatMember`) and throws in dev/test if missing.
- Worker code obtains a **tenant-scoped repository** (`forChat(chatId)`) and uses only that; raw prisma access to tenant models outside `packages/db` is forbidden (lint rule).
- Admin API is the only place allowed to query across tenants, through explicit `adminPrisma` client, always writing to `AuditLog` for mutations.
- Tests must include cross-tenant isolation cases (see testing.md).
