import { useState } from 'react';
import type { TxListItem } from '@budget/shared/admin';
import { usePaged } from '../api/usePaged';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { PageHeader, Badge, Num } from '../components/ui';
import { ListTable, type Column } from '../components/Table';

export function Transactions(): JSX.Element {
  const { admin } = useAuth();
  const isSuper = admin?.role === 'SUPERADMIN';
  const [chatId, setChatId] = useState('');
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');

  const { items, loading, error, hasMore, loadMore, reload } = usePaged<TxListItem>('/transactions', {
    chatId: chatId || undefined,
    status: status || undefined,
    source: source || undefined,
  });

  const softDelete = async (t: TxListItem): Promise<void> => {
    if (!confirm(`Soft-delete transaction #${t.id}? This is audited.`)) return;
    await api.post(`/transactions/${t.id}/delete`);
    reload();
  };

  const columns: Column<TxListItem>[] = [
    { key: 'id', header: '#', render: (t) => <Num className="text-faint text-xs">{t.id}</Num> },
    { key: 'date', header: 'Date', render: (t) => <span className="font-mono text-xs">{t.txDate.slice(0, 10)}</span> },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (t) => (
        <Num className={t.type === 'INCOME' ? 'text-ok' : 'text-ink'}>
          {t.type === 'INCOME' ? '+' : ''}
          {t.amount} {t.currency}
        </Num>
      ),
    },
    { key: 'cat', header: 'Category', render: (t) => <span className="text-dim">{t.categoryCode}</span> },
    { key: 'chat', header: 'Chat', render: (t) => <span className="text-xs">{t.chatTitle}</span> },
    { key: 'payer', header: 'Payer', render: (t) => <span className="text-xs text-dim">{t.payerName}</span> },
    { key: 'source', header: 'Src', render: (t) => <Badge>{t.source}</Badge> },
    { key: 'status', header: 'Status', render: (t) => <Badge>{t.status}</Badge> },
    {
      key: 'conf',
      header: 'Conf',
      align: 'right',
      render: (t) => (
        <Num className={t.confidence < 0.7 ? 'text-warn text-xs' : 'text-faint text-xs'}>
          {t.confidence.toFixed(2)}
        </Num>
      ),
    },
    ...(isSuper
      ? [
          {
            key: 'del',
            header: '',
            align: 'right' as const,
            render: (t: TxListItem) =>
              t.status !== 'DELETED' ? (
                <button onClick={() => softDelete(t)} className="font-mono text-2xs text-faint hover:text-danger">
                  delete
                </button>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader eyebrow="cross-tenant · read-only" title="Transactions" />
      <div className="mb-3 flex flex-wrap items-center gap-2 animate-rise">
        <input
          value={chatId}
          onChange={(e) => setChatId(e.target.value)}
          placeholder="chat id…"
          className="field max-w-[160px]"
        />
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="field w-auto">
          <option value="">all status</option>
          <option value="CONFIRMED">confirmed</option>
          <option value="PENDING">pending</option>
          <option value="DELETED">deleted</option>
        </select>
        <select value={source} onChange={(e) => setSource(e.target.value)} className="field w-auto">
          <option value="">all sources</option>
          <option value="TEXT">text</option>
          <option value="VOICE">voice</option>
          <option value="RECEIPT">receipt</option>
        </select>
      </div>

      <ListTable
        columns={columns}
        rows={items}
        rowKey={(t) => String(t.id)}
        loading={loading}
        error={error}
        hasMore={hasMore}
        onLoadMore={loadMore}
        empty="no transactions match"
      />
    </div>
  );
}
