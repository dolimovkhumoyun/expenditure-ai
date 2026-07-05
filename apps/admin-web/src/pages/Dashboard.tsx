import { useQuery } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import type { DashboardKpis, ProviderSpendPoint } from '@budget/shared/admin';
import { api } from '../api/client';
import { PageHeader, Spinner, ErrorNote } from '../components/ui';

const usd = (n: number): string => `$${n.toFixed(2)}`;

function Kpi({
  label,
  value,
  sub,
  tone = 'ink',
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'ink' | 'accent' | 'danger';
}): JSX.Element {
  const toneClass = tone === 'accent' ? 'text-accent' : tone === 'danger' ? 'text-danger' : 'text-ink';
  return (
    <div className="panel p-4">
      <div className="label-eyebrow">{label}</div>
      <div className={`mt-2 font-display text-3xl font-800 tabular ${toneClass}`}>{value}</div>
      {sub && <div className="mt-1 font-mono text-2xs text-faint">{sub}</div>}
    </div>
  );
}

export function Dashboard(): JSX.Element {
  const kpis = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<DashboardKpis>('/dashboard') });
  const spend = useQuery({
    queryKey: ['spend-by-provider'],
    queryFn: () => api.get<ProviderSpendPoint[]>('/dashboard/spend-by-provider'),
  });

  return (
    <div>
      <PageHeader eyebrow="system / real-time" title="Overview" />

      {kpis.isError && <ErrorNote message="Failed to load KPIs" />}
      {kpis.isLoading && <Spinner />}

      {kpis.data && (
        <>
          <div className="grid grid-cols-2 gap-3 animate-rise md:grid-cols-4">
            <Kpi
              label="Active chats"
              value={String(kpis.data.chats.active)}
              sub={`${kpis.data.chats.suspended} suspended · ${kpis.data.chats.total} total`}
              tone="accent"
            />
            <Kpi
              label="New chats"
              value={String(kpis.data.newChats.last7d)}
              sub={`7d · ${kpis.data.newChats.last30d} in 30d`}
            />
            <Kpi
              label="Tx today"
              value={String(kpis.data.transactionsToday)}
              sub={`${kpis.data.dauChats} active chats`}
            />
            <Kpi
              label="DLQ"
              value={String(kpis.data.queue.deadLetter)}
              sub={`${kpis.data.queue.depth} queued`}
              tone={kpis.data.queue.deadLetter > 0 ? 'danger' : 'ink'}
            />
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 animate-rise md:grid-cols-3">
            <div className="panel p-4">
              <div className="label-eyebrow">Spend today</div>
              <div className="mt-2 font-display text-2xl font-800 tabular text-ink">
                {usd(kpis.data.spend.todayUsd)}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
                <div
                  className="h-full rounded-full bg-accent"
                  style={{
                    width: `${Math.min(100, (kpis.data.spend.todayUsd / kpis.data.spend.dailyBudgetUsd) * 100)}%`,
                  }}
                />
              </div>
              <div className="mt-1 font-mono text-2xs text-faint">
                budget {usd(kpis.data.spend.dailyBudgetUsd)}/day
              </div>
            </div>
            <div className="panel p-4">
              <div className="label-eyebrow">Spend this month</div>
              <div className="mt-2 font-display text-2xl font-800 tabular text-ink">
                {usd(kpis.data.spend.monthUsd)}
              </div>
            </div>
            <div className="panel p-4">
              <div className="label-eyebrow">Queue depth</div>
              <div className="mt-2 font-display text-2xl font-800 tabular text-ink">
                {kpis.data.queue.depth}
              </div>
            </div>
          </div>
        </>
      )}

      <div className="panel mt-3 p-5 animate-rise">
        <div className="label-eyebrow mb-4">LLM spend by provider · 30d</div>
        {spend.isLoading && <Spinner />}
        {spend.data && spend.data.length === 0 && (
          <div className="py-12 text-center font-mono text-xs text-faint">no spend recorded yet</div>
        )}
        {spend.data && spend.data.length > 0 && (
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={spend.data} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
              <defs>
                {[
                  ['deepseek', '#d4ff42'],
                  ['gemini', '#5ea8ff'],
                  ['whisper', '#c07dff'],
                ].map(([key, color]) => (
                  <linearGradient key={key} id={`g-${key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                    <stop offset="100%" stopColor={color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke="#262a32" strokeDasharray="2 4" vertical={false} />
              <XAxis
                dataKey="date"
                tick={{ fill: '#5c626e', fontSize: 10, fontFamily: 'IBM Plex Mono' }}
                tickFormatter={(d: string) => d.slice(5)}
                stroke="#262a32"
              />
              <YAxis
                tick={{ fill: '#5c626e', fontSize: 10, fontFamily: 'IBM Plex Mono' }}
                stroke="#262a32"
                tickFormatter={(v: number) => `$${v}`}
              />
              <Tooltip
                contentStyle={{
                  background: '#14161b',
                  border: '1px solid #262a32',
                  borderRadius: 8,
                  fontFamily: 'IBM Plex Mono',
                  fontSize: 12,
                }}
                labelStyle={{ color: '#969ca8' }}
              />
              <Legend
                wrapperStyle={{ fontFamily: 'IBM Plex Mono', fontSize: 11, textTransform: 'uppercase' }}
              />
              <Area type="monotone" dataKey="deepseek" stroke="#d4ff42" fill="url(#g-deepseek)" stackId="1" />
              <Area type="monotone" dataKey="gemini" stroke="#5ea8ff" fill="url(#g-gemini)" stackId="1" />
              <Area type="monotone" dataKey="whisper" stroke="#c07dff" fill="url(#g-whisper)" stackId="1" />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
