import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';

interface NavItem {
  to: string;
  label: string;
  glyph: string;
}

const NAV: NavItem[] = [
  { to: '/dashboard', label: 'Overview', glyph: '◈' },
  { to: '/chats', label: 'Chats', glyph: '⛁' },
  { to: '/users', label: 'Users', glyph: '⌾' },
  { to: '/transactions', label: 'Transactions', glyph: '≣' },
  { to: '/usage', label: 'Usage · DLQ', glyph: '⚡' },
  { to: '/audit', label: 'Audit Log', glyph: '☰' },
];

export function AppShell(): JSX.Element {
  const { admin, logout } = useAuth();
  const navigate = useNavigate();

  const onLogout = async (): Promise<void> => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="relative z-10 grid h-full grid-cols-[248px_1fr]">
      {/* Sidebar */}
      <aside className="flex flex-col border-r border-line bg-surface/60 backdrop-blur">
        <div className="flex items-center gap-2.5 border-b border-line px-5 py-5">
          <span className="grid h-7 w-7 place-items-center rounded bg-accent font-display text-sm font-900 text-[#0b0c0f]">
            B
          </span>
          <div className="leading-tight">
            <div className="font-display text-sm font-800 tracking-wide text-ink">BUDGET</div>
            <div className="label-eyebrow">ops console</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-4">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `group flex items-center gap-3 rounded-md px-3 py-2 font-mono text-xs uppercase tracking-[0.08em] transition-colors ${
                  isActive
                    ? 'bg-surface-2 text-accent'
                    : 'text-dim hover:bg-surface-2 hover:text-ink'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span className={isActive ? 'text-accent' : 'text-faint'}>{item.glyph}</span>
                  {item.label}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-line p-3">
          <div className="rounded-md bg-surface-2 px-3 py-2.5">
            <div className="truncate font-mono text-xs text-ink">{admin?.email}</div>
            <div className="mt-0.5 flex items-center justify-between">
              <span className="label-eyebrow text-accent-dim">{admin?.role}</span>
              <button
                onClick={onLogout}
                className="font-mono text-2xs uppercase tracking-[0.1em] text-faint hover:text-danger"
              >
                sign out
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Content */}
      <main className="h-full overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-8 py-8">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
