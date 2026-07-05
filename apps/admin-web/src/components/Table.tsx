import type { ReactNode } from 'react';
import { Spinner, EmptyState, ErrorNote } from './ui';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}

/** The shared list-table shell: header row, hoverable rows, empty/loading/error states, load-more. */
export function ListTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  loading,
  error,
  hasMore,
  onLoadMore,
  empty = 'no records',
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  onLoadMore: () => void;
  empty?: string;
}): JSX.Element {
  return (
    <div className="panel overflow-hidden animate-rise">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="border-b border-line bg-surface-2/40">
              {columns.map((c) => (
                <th
                  key={c.key}
                  className={`px-4 py-2.5 label-eyebrow ${c.align === 'right' ? 'text-right' : 'text-left'}`}
                >
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={rowKey(row)}
                onClick={() => onRowClick?.(row)}
                className={`border-b border-line/40 ${onRowClick ? 'cursor-pointer row-hover' : ''}`}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={`px-4 py-3 text-sm text-ink ${
                      c.align === 'right' ? 'text-right' : 'text-left'
                    } ${c.className ?? ''}`}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {error && (
        <div className="p-4">
          <ErrorNote message={error} />
        </div>
      )}
      {loading && rows.length === 0 && <Spinner />}
      {!loading && !error && rows.length === 0 && <EmptyState label={empty} />}
      {hasMore && (
        <div className="border-t border-line p-3 text-center">
          <button onClick={onLoadMore} className="btn-ghost" disabled={loading}>
            {loading ? 'loading…' : 'load more'}
          </button>
        </div>
      )}
    </div>
  );
}
