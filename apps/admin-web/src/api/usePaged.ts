/**
 * Cursor-pagination hook backing every list page. Accumulates pages ("load more"), re-fetches from the
 * top when the filter query changes, and surfaces loading/error/hasMore for the table shell.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Page } from '@budget/shared/admin';
import { api, ApiError } from './client';

type Query = Record<string, string | number | undefined>;

export function usePaged<T>(path: string, query: Query) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const queryKey = JSON.stringify(query);

  const fetchPage = useCallback(
    async (from: string | undefined, reset: boolean): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const page = await api.get<Page<T>>(path, { ...query, cursor: from });
        setItems((prev) => (reset ? page.items : [...prev, ...page.items]));
        setCursor(page.nextCursor);
      } catch (e) {
        setError(e instanceof ApiError ? e.title : 'Failed to load');
      } finally {
        setLoading(false);
      }
    },
    // `query` is intentionally captured via its serialized `queryKey` (stable across identical filters).
    [path, queryKey],
  );

  useEffect(() => {
    void fetchPage(undefined, true);
  }, [fetchPage]);

  const loadMore = (): void => {
    if (cursor) void fetchPage(cursor, false);
  };

  const reload = (): void => {
    void fetchPage(undefined, true);
  };

  return { items, loading, error, hasMore: cursor != null, loadMore, reload };
}
