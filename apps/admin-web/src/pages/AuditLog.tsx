import { useState } from 'react';
import type { AuditRow } from '@budget/shared/admin';
import { usePaged } from '../api/usePaged';
import { PageHeader, Num } from '../components/ui';
import { ListTable, type Column } from '../components/Table';

export function AuditLog(): JSX.Element {
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const { items, loading, error, hasMore, loadMore } = usePaged<AuditRow>('/audit', {
    action: action || undefined,
    targetType: targetType || undefined,
  });

  const columns: Column<AuditRow>[] = [
    {
      key: 'ts',
      header: 'When',
      render: (r) => <span className="font-mono text-xs text-dim">{r.createdAt.replace('T', ' ').slice(0, 19)}</span>,
    },
    { key: 'who', header: 'Operator', render: (r) => <span className="text-xs">{r.adminEmail}</span> },
    {
      key: 'action',
      header: 'Action',
      render: (r) => <span className="font-mono text-xs text-accent-dim">{r.action}</span>,
    },
    {
      key: 'target',
      header: 'Target',
      render: (r) => (
        <span className="font-mono text-xs text-dim">
          {r.targetType}:{r.targetId}
        </span>
      ),
    },
    {
      key: 'payload',
      header: 'Payload',
      render: (r) =>
        r.payload ? (
          <code className="block max-w-[320px] truncate font-mono text-2xs text-faint">
            {JSON.stringify(r.payload)}
          </code>
        ) : (
          <span className="text-faint">—</span>
        ),
    },
    { key: 'id', header: '#', align: 'right', render: (r) => <Num className="text-faint text-xs">{r.id}</Num> },
  ];

  return (
    <div>
      <PageHeader eyebrow="immutable trail" title="Audit Log" />
      <div className="mb-3 flex flex-wrap items-center gap-2 animate-rise">
        <input
          value={action}
          onChange={(e) => setAction(e.target.value)}
          placeholder="action (e.g. chat.suspend)…"
          className="field max-w-xs"
        />
        <select value={targetType} onChange={(e) => setTargetType(e.target.value)} className="field w-auto">
          <option value="">all targets</option>
          <option value="chat">chat</option>
          <option value="user">user</option>
          <option value="transaction">transaction</option>
          <option value="ticket">ticket</option>
          <option value="job">job</option>
        </select>
      </div>

      <ListTable
        columns={columns}
        rows={items}
        rowKey={(r) => String(r.id)}
        loading={loading}
        error={error}
        hasMore={hasMore}
        onLoadMore={loadMore}
        empty="no audit entries"
      />
    </div>
  );
}
