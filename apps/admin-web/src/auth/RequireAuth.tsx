import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from './AuthContext';

export function RequireAuth(): JSX.Element {
  const { admin, loading } = useAuth();

  if (loading) {
    return (
      <div className="grid h-full place-items-center">
        <div className="flex items-center gap-3 font-mono text-2xs uppercase tracking-[0.3em] text-faint">
          <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
          establishing session
        </div>
      </div>
    );
  }
  if (!admin) return <Navigate to="/login" replace />;
  return <Outlet />;
}
