import { useQuery } from '@tanstack/react-query';
import type { UsageRow, OperationBreakdownRow, DlqJob } from '@budget/shared/admin';
import { usePaged } from '../api/usePaged';
import { api } from '../api/client';
import { PageHeader, Num, Spinner, EmptyState } from '../components/ui';
import { ListTable, type Column } from '../components/Table';

const usd = (n: number): string => `$${n.toFixed(4)}`;

export function Usage(): JSX.Element {
  const usage = usePaged<UsageRow>('/usage', {});
  const breakdown = useQuery({
    queryKey: ['usage-breakdown'],
    queryFn: () => api.get<OperationBreakdownRow[]>('/usage/breakdown'),
  });
  const dlq = useQuery({ queryKey: ['dlq'], queryFn: () => api.get<{ items: DlqJob[] }>('/usage/dlq') });

  const usageColumns: Column<UsageRow>[] = [
    { key: 'chat', header: 'Chat', render: (u) => <span className="font-medium">{u.chatTitle}</span> },
    { key: 'id', header: 'ID', render: (u) => <Num className="text-faint text-xs">{u.chatId}</Num> },
    { key: 'tx', header: 'Tx', align: 'right', render: (u) => <Num>{u.transactions}</Num> },
    { key: 'voice', header: 'Voice m', align: 'right', render: (u) => <Num>{u.voiceMinutes.toFixed(1)}</Num> },
    { key: 'rcpt', header: 'Receipts', align: 'right', render: (u) => <Num>{u.receipts}</Num> },
    { key: 'qa', header: 'Q&A', align: 'right', render: (u) => <Num>{u.qaRequests}</Num> },
    {
      key: 'cost',
      header: 'Cost',
      align: 'right',
      render: (u) => <Num className="text-accent-dim">{usd(u.costUsd)}</Num>,
    },
  ];

  const retry = async (id: string): Promise<void> => {
    await api.post(`/usage/dlq/${id}/retry`);
    void dlq.refetch();
  };
  const discard = async (id: string): Promise<void> => {
    await api.post(`/usage/dlq/${id}/discard`);
    void dlq.refetch();
  };

  return (
    <div>
      <PageHeader eyebrow="cost & reliability" title="Usage · DLQ" />

      {/* Operation breakdown */}
      <div className="panel mb-3 p-5 animate-rise">
        <div className="label-eyebrow mb-4">Cost by operation · this month</div>
        {breakdown.isLoading && <Spinner />}
        {breakdown.data && breakdown.data.length === 0 && <EmptyState label="no llm usage yet" />}
        {breakdown.data && breakdown.data.length > 0 && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
            {breakdown.data.map((b) => (
              <div key={`${b.operation}-${b.provider}`} className="rounded-md border border-line bg-surface-2/40 p-3">
                <div className="font-mono text-xs uppercase tracking-wide text-ink">{b.operation}</div>
                <div className="label-eyebrow text-faint">{b.provider}</div>
                <div className="mt-2 font-display text-lg font-800 tabular text-accent-dim">
                  {usd(b.costUsd)}
                </div>
                <div className="mt-1 font-mono text-2xs text-faint">
                  {(b.inputTokens + b.outputTokens).toLocaleString()} tok
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Dead-letter queue */}
      <div className="panel mb-3 p-5 animate-rise">
        <div className="label-eyebrow mb-4">Dead-letter queue</div>
        {dlq.isLoading && <Spinner />}
        {dlq.data && dlq.data.items.length === 0 && <EmptyState label="queue is clean" />}
        <div className="space-y-2">
          {dlq.data?.items.map((job) => (
            <div key={job.id} className="rounded-md border border-line bg-surface-2/40 p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="font-mono text-xs text-ink">
                    #{job.id} · {job.name}
                  </span>
                  <div className="truncate font-mono text-2xs text-danger">
                    {job.failedReason ?? 'unknown error'}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button onClick={() => retry(job.id)} className="btn-ghost">
                    retry
                  </button>
                  <button onClick={() => discard(job.id)} className="btn-danger">
                    discard
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Per-chat monthly usage */}
      <div className="mb-2 label-eyebrow">Per-chat usage · this month (top cost first)</div>
      <ListTable
        columns={usageColumns}
        rows={usage.items}
        rowKey={(u) => u.chatId}
        loading={usage.loading}
        error={usage.error}
        hasMore={usage.hasMore}
        onLoadMore={usage.loadMore}
        empty="no usage this month"
      />
    </div>
  );
}
