import { useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ChatDetail as ChatDetailDto } from '@budget/shared/admin';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { PageHeader, Badge, Stat, Meter, Spinner, ErrorNote, Num } from '../components/ui';
import { Modal } from '../components/Modal';

const usd = (n: number): string => `$${n.toFixed(2)}`;

export function ChatDetail(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { admin } = useAuth();
  const isSuper = admin?.role === 'SUPERADMIN';

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['chat', id],
    queryFn: () => api.get<ChatDetailDto>(`/chats/${id}`),
  });

  const [modal, setModal] = useState<'suspend' | 'quota' | 'plan' | 'message' | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      setModal(null);
      await refetch();
    } catch (e) {
      setActionError(e instanceof ApiError ? (e.detail ?? e.title) : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) return <Spinner />;
  if (error || !data)
    return <ErrorNote message={error instanceof ApiError ? error.title : 'Chat not found'} />;

  return (
    <div>
      <PageHeader
        eyebrow={`chat ${data.id}`}
        title={data.title}
        actions={
          <>
            <Link to="/chats" className="btn-ghost">
              ← chats
            </Link>
            <button
              onClick={() => api.downloadCsv(`/chats/${id}/export`, `chat-${id}.csv`)}
              className="btn-ghost"
            >
              export csv
            </button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {/* Profile + actions */}
        <div className="panel p-5 animate-rise lg:col-span-1">
          <div className="mb-4 flex items-center gap-2" data-testid="chat-status">
            <Badge>{data.status}</Badge>
            <Badge>{data.plan}</Badge>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Stat label="Language" value={data.language} />
            <Stat label="Currency" value={data.defaultCurrency} />
            <Stat label="Timezone" value={data.timezone} />
            <Stat label="Type" value={data.type} />
            <Stat
              label="Onboarded"
              value={data.onboardedAt ? data.onboardedAt.slice(0, 10) : '—'}
            />
            <Stat label="Created" value={data.createdAt.slice(0, 10)} />
          </div>
          {data.suspendReason && (
            <div className="mt-4 rounded-md border border-[#4a2b2b] bg-[#1a1010] px-3 py-2 font-mono text-2xs text-danger">
              suspended: {data.suspendReason}
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
            {data.status === 'ACTIVE' ? (
              <button data-testid="suspend-btn" onClick={() => setModal('suspend')} className="btn-danger">
                suspend
              </button>
            ) : (
              <button
                data-testid="activate-btn"
                onClick={() => run(() => api.post(`/chats/${id}/activate`))}
                className="btn-primary"
                disabled={busy}
              >
                activate
              </button>
            )}
            <button onClick={() => setModal('message')} className="btn-ghost">
              message
            </button>
            {isSuper && (
              <>
                <button data-testid="quota-btn" onClick={() => setModal('quota')} className="btn-ghost">
                  quota override
                </button>
                <button onClick={() => setModal('plan')} className="btn-ghost">
                  change plan
                </button>
              </>
            )}
          </div>
        </div>

        {/* Usage vs quota + history + members + subs */}
        <div className="space-y-3 lg:col-span-2">
          <div className="panel p-5 animate-rise">
            <div className="label-eyebrow mb-4">This month vs quota</div>
            <div className="grid grid-cols-2 gap-5 md:grid-cols-4">
              {data.quota.map((q) => (
                <div key={q.key}>
                  <div className="mb-2 font-mono text-2xs uppercase tracking-wide text-dim">{q.key}</div>
                  <Meter used={q.used} limit={q.limit} />
                </div>
              ))}
            </div>
            {data.quotaOverride && (
              <div className="mt-4 font-mono text-2xs text-accent-dim">
                override active · {data.quotaOverride.reason}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="panel p-5 animate-rise">
              <div className="label-eyebrow mb-3">Members</div>
              <div className="space-y-2">
                {data.members.length === 0 && <div className="text-xs text-faint">no members</div>}
                {data.members.map((m) => (
                  <div key={m.userId} className="flex items-center justify-between text-sm">
                    <span className="text-ink">{m.firstName}</span>
                    <Badge>{m.role}</Badge>
                  </div>
                ))}
              </div>
            </div>

            <div className="panel p-5 animate-rise">
              <div className="label-eyebrow mb-3">Subscriptions</div>
              <div className="space-y-2">
                {data.subscriptions.length === 0 && (
                  <div className="text-xs text-faint">no subscriptions</div>
                )}
                {data.subscriptions.map((s) => (
                  <div key={s.id} className="flex items-center justify-between text-sm">
                    <span>
                      <Badge>{s.plan}</Badge>{' '}
                      <Num className="text-faint text-xs">★{s.starsAmount}</Num>
                    </span>
                    <span className="font-mono text-2xs text-faint">
                      → {s.expiresAt.slice(0, 10)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {data.usageHistory.length > 0 && (
            <div className="panel p-5 animate-rise">
              <div className="label-eyebrow mb-3">Usage history</div>
              <div className="flex items-end gap-3">
                {data.usageHistory.map((h) => {
                  const max = Math.max(...data.usageHistory.map((x) => x.costUsd), 0.01);
                  return (
                    <div key={h.period} className="flex flex-1 flex-col items-center gap-2">
                      <div
                        className="w-full rounded-sm bg-accent-dim"
                        style={{ height: `${Math.max(4, (h.costUsd / max) * 80)}px` }}
                        title={usd(h.costUsd)}
                      />
                      <div className="font-mono text-2xs text-faint">{h.period.slice(5)}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      <SuspendModal
        open={modal === 'suspend'}
        onClose={() => setModal(null)}
        busy={busy}
        error={actionError}
        onSubmit={(reason) => run(() => api.post(`/chats/${id}/suspend`, { reason }))}
      />
      <QuotaModal
        open={modal === 'quota'}
        onClose={() => setModal(null)}
        busy={busy}
        error={actionError}
        onSubmit={(body) => run(() => api.post(`/chats/${id}/quota-override`, body))}
      />
      <PlanModal
        open={modal === 'plan'}
        onClose={() => setModal(null)}
        busy={busy}
        error={actionError}
        current={data.plan}
        onSubmit={(body) => run(() => api.post(`/chats/${id}/plan`, body))}
      />
      <MessageModal
        open={modal === 'message'}
        onClose={() => setModal(null)}
        busy={busy}
        error={actionError}
        onSubmit={(text) => run(() => api.post(`/chats/${id}/service-message`, { text }))}
      />
    </div>
  );
}

function ModalError({ error }: { error: string | null }): JSX.Element | null {
  if (!error) return null;
  return <div className="font-mono text-2xs text-danger">{error}</div>;
}

function SuspendModal({
  open,
  onClose,
  busy,
  error,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  busy: boolean;
  error: string | null;
  onSubmit: (reason: string) => void;
}): JSX.Element {
  const [reason, setReason] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Suspend chat">
      <p className="mb-3 text-xs text-dim">The bot will go silent in this chat and post a notice.</p>
      <textarea
        data-testid="suspend-reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="reason (required)"
        rows={3}
        className="field mb-3"
      />
      <ModalError error={error} />
      <div className="mt-4 flex justify-end gap-2">
        <button onClick={onClose} className="btn-ghost">
          cancel
        </button>
        <button
          data-testid="suspend-confirm"
          disabled={busy || !reason.trim()}
          onClick={() => onSubmit(reason.trim())}
          className="btn-danger"
        >
          suspend
        </button>
      </div>
    </Modal>
  );
}

function QuotaModal({
  open,
  onClose,
  busy,
  error,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  busy: boolean;
  error: string | null;
  onSubmit: (body: Record<string, unknown>) => void;
}): JSX.Element {
  const [fields, setFields] = useState({ transactions: '', voiceMinutes: '', receipts: '', qaRequests: '' });
  const [reason, setReason] = useState('');
  const num = (v: string): number | null => (v.trim() === '' ? null : Number(v));
  return (
    <Modal open={open} onClose={onClose} title="Quota override">
      <div className="grid grid-cols-2 gap-3">
        {(['transactions', 'voiceMinutes', 'receipts', 'qaRequests'] as const).map((k) => (
          <label key={k} className="block">
            <span className="label-eyebrow">{k}</span>
            <input
              data-testid={`quota-${k}`}
              value={fields[k]}
              onChange={(e) => setFields({ ...fields, [k]: e.target.value })}
              placeholder="default"
              inputMode="numeric"
              className="field mt-1"
            />
          </label>
        ))}
      </div>
      <textarea
        data-testid="quota-reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="reason (required)"
        rows={2}
        className="field mt-3"
      />
      <ModalError error={error} />
      <div className="mt-4 flex justify-end gap-2">
        <button onClick={onClose} className="btn-ghost">
          cancel
        </button>
        <button
          data-testid="quota-confirm"
          disabled={busy || !reason.trim()}
          onClick={() =>
            onSubmit({
              transactions: num(fields.transactions),
              voiceMinutes: num(fields.voiceMinutes),
              receipts: num(fields.receipts),
              qaRequests: num(fields.qaRequests),
              reason: reason.trim(),
            })
          }
          className="btn-primary"
        >
          apply
        </button>
      </div>
    </Modal>
  );
}

function PlanModal({
  open,
  onClose,
  busy,
  error,
  current,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  busy: boolean;
  error: string | null;
  current: string;
  onSubmit: (body: Record<string, unknown>) => void;
}): JSX.Element {
  const [plan, setPlan] = useState(current);
  const [reason, setReason] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Change plan (comp)">
      <select value={plan} onChange={(e) => setPlan(e.target.value)} className="field mb-3">
        <option value="FREE">FREE</option>
        <option value="PRO">PRO</option>
      </select>
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="reason (required)"
        rows={2}
        className="field mb-3"
      />
      <ModalError error={error} />
      <div className="mt-4 flex justify-end gap-2">
        <button onClick={onClose} className="btn-ghost">
          cancel
        </button>
        <button
          disabled={busy || !reason.trim()}
          onClick={() => onSubmit({ plan, reason: reason.trim() })}
          className="btn-primary"
        >
          apply
        </button>
      </div>
    </Modal>
  );
}

function MessageModal({
  open,
  onClose,
  busy,
  error,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  busy: boolean;
  error: string | null;
  onSubmit: (text: string) => void;
}): JSX.Element {
  const [text, setText] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Service message">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="message to the chat…"
        rows={4}
        className="field mb-3"
      />
      <ModalError error={error} />
      <div className="mt-4 flex justify-end gap-2">
        <button onClick={onClose} className="btn-ghost">
          cancel
        </button>
        <button disabled={busy || !text.trim()} onClick={() => onSubmit(text.trim())} className="btn-primary">
          send
        </button>
      </div>
    </Modal>
  );
}
