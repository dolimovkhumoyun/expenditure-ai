/**
 * Default category template seeded per chat on onboarding (docs/database.md §2, docs/tenancy.md §1).
 * Single source of truth: the DB seed (Phase 0) and onboarding flow (Phase 1) both use this list,
 * so category codes and names never drift.
 */
export interface CategoryTemplate {
  code: string;
  nameUz: string;
  nameRu: string;
  nameEn: string;
}

export const DEFAULT_CATEGORIES: readonly CategoryTemplate[] = [
  { code: 'food', nameUz: 'Oziq-ovqat', nameRu: 'Еда', nameEn: 'Food' },
  { code: 'transport', nameUz: 'Transport', nameRu: 'Транспорт', nameEn: 'Transport' },
  { code: 'utilities', nameUz: 'Kommunal', nameRu: 'Коммунальные', nameEn: 'Utilities' },
  { code: 'health', nameUz: "Sog'liq", nameRu: 'Здоровье', nameEn: 'Health' },
  { code: 'education', nameUz: "Ta'lim", nameRu: 'Образование', nameEn: 'Education' },
  { code: 'household', nameUz: 'Uy-ro‘zg‘or', nameRu: 'Хозяйство', nameEn: 'Household' },
  { code: 'clothing', nameUz: 'Kiyim', nameRu: 'Одежда', nameEn: 'Clothing' },
  { code: 'gifts', nameUz: 'Sovg‘alar', nameRu: 'Подарки', nameEn: 'Gifts' },
  { code: 'debt', nameUz: 'Qarz', nameRu: 'Долг', nameEn: 'Debt' },
  { code: 'entertainment', nameUz: 'Ko‘ngilochar', nameRu: 'Развлечения', nameEn: 'Entertainment' },
  { code: 'other', nameUz: 'Boshqa', nameRu: 'Прочее', nameEn: 'Other' },
] as const;
