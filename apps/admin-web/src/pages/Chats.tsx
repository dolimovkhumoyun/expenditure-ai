import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ChatListItem } from '@budget/shared/admin';
import { usePaged } from '../api/usePaged';
import { PageHeader, Badge, Num } from '../components/ui';
import { ListTable, type Column } from '../components/Table';

const usd = (n: number): string => `$${n.toFixed(2)}`;

export function Chats(): JSX.Element {
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  const [plan, setPlan] = useState('');
  const [sort, setSort] = useState('createdAt');
  const [search, setSearch] = useState('');

  const { items, loading, error, hasMore, loadMore } = usePaged<ChatListItem>('/chats', {
    status: status || undefined,
    plan: plan || undefined,
    sort,
    search: search || undefined,
  });

  const columns: Column<ChatListItem>[] = [
    { key: 'title', header: 'Chat', render: (c) => <span className="font-medium">{c.title}</span> },
    { key: 'id', header: 'ID', render: (c) => <Num className="text-faint text-xs">{c.id}</Num> },
    { key: 'plan', header: 'Plan', render: (c) => <Badge>{c.plan}</Badge> },
    { key: 'status', header: 'Status', render: (c) => <Badge>{c.status}</Badge> },
    { key: 'members', header: 'Members', align: 'right', render: (c) => <Num>{c.members}</Num> },
    { key: 'tx', header: 'Tx / mo', align: 'right', render: (c) => <Num>{c.txThisMonth}</Num> },
    {
      key: 'cost',
      header: 'Cost / mo',
      align: 'right',
      render: (c) => <Num className="text-accent-dim">{usd(c.costThisMonthUsd)}</Num>,
    },
  ];

  return (
    <div>
      <PageHeader eyebrow="tenants" title="Chats" />

      <div className="mb-3 flex flex-wrap items-center gap-2 animate-rise">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="search title or id…"
          className="field max-w-xs"
        />
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="field w-auto">
          <option value="">all status</option>
          <option value="ACTIVE">active</option>
          <option value="SUSPENDED">suspended</option>
          <option value="LEFT">left</option>
        </select>
        <select value={plan} onChange={(e) => setPlan(e.target.value)} className="field w-auto">
          <option value="">all plans</option>
          <option value="FREE">free</option>
          <option value="PRO">pro</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} className="field w-auto">
          <option value="createdAt">newest</option>
          <option value="activity">recent activity</option>
          <option value="cost">cost</option>
        </select>
      </div>

      <ListTable
        columns={columns}
        rows={items}
        rowKey={(c) => c.id}
        onRowClick={(c) => navigate(`/chats/${c.id}`)}
        loading={loading}
        error={error}
        hasMore={hasMore}
        onLoadMore={loadMore}
        empty="no chats match"
      />
    </div>
  );
}
