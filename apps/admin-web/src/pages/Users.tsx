import { useState } from 'react';
import type { UserListItem } from '@budget/shared/admin';
import { usePaged } from '../api/usePaged';
import { api, ApiError } from '../api/client';
import { PageHeader, Badge, Num } from '../components/ui';
import { ListTable, type Column } from '../components/Table';
import { Modal } from '../components/Modal';

export function Users(): JSX.Element {
  const [search, setSearch] = useState('');
  const { items, loading, error, hasMore, loadMore, reload } = usePaged<UserListItem>('/users', {
    search: search || undefined,
  });

  const [target, setTarget] = useState<UserListItem | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    if (!target) return;
    setBusy(true);
    setActionError(null);
    try {
      const action = target.isBanned ? 'unban' : 'ban';
      await api.post(`/users/${target.id}/${action}`, { reason: reason.trim() });
      setTarget(null);
      setReason('');
      reload();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.title : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<UserListItem>[] = [
    { key: 'name', header: 'Name', render: (u) => <span className="font-medium">{u.firstName}</span> },
    {
      key: 'username',
      header: 'Username',
      render: (u) => <span className="text-dim">{u.username ? `@${u.username}` : '—'}</span>,
    },
    { key: 'id', header: 'ID', render: (u) => <Num className="text-faint text-xs">{u.id}</Num> },
    { key: 'chats', header: 'Chats', align: 'right', render: (u) => <Num>{u.chatsCount}</Num> },
    { key: 'tx', header: 'Tx', align: 'right', render: (u) => <Num>{u.txCount}</Num> },
    { key: 'status', header: 'Status', render: (u) => <Badge>{u.isBanned ? 'BANNED' : 'OK'}</Badge> },
    {
      key: 'action',
      header: '',
      align: 'right',
      render: (u) => (
        <button
          onClick={() => setTarget(u)}
          className={u.isBanned ? 'btn-ghost' : 'btn-danger'}
        >
          {u.isBanned ? 'unban' : 'ban'}
        </button>
      ),
    },
  ];

  return (
    <div>
      <PageHeader eyebrow="people" title="Users" />
      <div className="mb-3 animate-rise">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="search username or id…"
          className="field max-w-xs"
        />
      </div>

      <ListTable
        columns={columns}
        rows={items}
        rowKey={(u) => u.id}
        loading={loading}
        error={error}
        hasMore={hasMore}
        onLoadMore={loadMore}
        empty="no users match"
      />

      <Modal
        open={target != null}
        onClose={() => setTarget(null)}
        title={target?.isBanned ? 'Unban user' : 'Ban user'}
      >
        <p className="mb-3 text-xs text-dim">{target?.firstName}</p>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="reason (required)"
          rows={3}
          className="field mb-3"
        />
        {actionError && <div className="font-mono text-2xs text-danger">{actionError}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={() => setTarget(null)} className="btn-ghost">
            cancel
          </button>
          <button
            disabled={busy || !reason.trim()}
            onClick={submit}
            className={target?.isBanned ? 'btn-primary' : 'btn-danger'}
          >
            {target?.isBanned ? 'unban' : 'ban'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
