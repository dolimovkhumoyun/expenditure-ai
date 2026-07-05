import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AdminMe } from '@budget/shared/admin';
import { api } from '../api/client';

interface AuthState {
  admin: AdminMe | null;
  loading: boolean;
  login: (email: string, password: string, totp: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): JSX.Element {
  const [admin, setAdmin] = useState<AdminMe | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Resume an existing session from the refresh cookie on first load.
    void api.bootstrap().then(setAdmin).finally(() => setLoading(false));
  }, []);

  const login = async (email: string, password: string, totp: string): Promise<void> => {
    const res = await api.login(email, password, totp);
    setAdmin(res.admin);
  };

  const logout = async (): Promise<void> => {
    await api.logout();
    setAdmin(null);
  };

  return (
    <AuthContext.Provider value={{ admin, loading, login, logout }}>{children}</AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
