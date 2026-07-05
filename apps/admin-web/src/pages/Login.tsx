import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../api/client';

export function Login(): JSX.Element {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password, totp);
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.title : 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative z-10 grid h-full place-items-center px-4">
      <div className="w-full max-w-sm animate-rise">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-lg bg-accent font-display text-lg font-900 text-[#0b0c0f]">
            B
          </div>
          <h1 className="font-display text-2xl font-800 tracking-tight text-ink">Ops Console</h1>
          <p className="label-eyebrow mt-1">operator access only</p>
        </div>

        <form onSubmit={onSubmit} className="panel space-y-4 p-6">
          <label className="block">
            <span className="label-eyebrow">Email</span>
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="field mt-1.5"
              placeholder="ops@example.com"
            />
          </label>
          <label className="block">
            <span className="label-eyebrow">Password</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="field mt-1.5"
              placeholder="••••••••••••"
            />
          </label>
          <label className="block">
            <span className="label-eyebrow">TOTP code</span>
            <input
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              required
              value={totp}
              onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
              className="field mt-1.5 tracking-[0.5em]"
              placeholder="000000"
            />
          </label>

          {error && (
            <div className="rounded-md border border-[#4a2b2b] bg-[#1a1010] px-3 py-2 font-mono text-xs text-danger">
              {error}
            </div>
          )}

          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? 'authenticating…' : 'sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
