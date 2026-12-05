import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { LoginInput, MeResponse } from '@mbr/shared';
import { api, auth, refreshSession, session } from '../api/client';
import { useI18n } from '../i18n/I18nProvider';

type Status = 'loading' | 'signedOut' | 'signedIn';

interface Auth {
  status: Status;
  me: MeResponse | null;
  login: (input: LoginInput) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
  /** Mirrors the API's checks so the UI hides what the user cannot do. */
  can: (permission: string, locationId?: string) => boolean;
}

const Ctx = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<MeResponse | null>(null);
  const queryClient = useQueryClient();
  const { setLocale } = useI18n();

  const signedOut = useCallback(() => {
    session.clear();
    setMe(null);
    setStatus('signedOut');
    queryClient.clear();
  }, [queryClient]);

  const reload = useCallback(async () => {
    const data = await api.get<MeResponse>('/auth/me');
    setMe(data);
    setStatus('signedIn');
  }, []);

  useEffect(() => {
    session.onLost(signedOut);
    if (!session.maybeSignedIn()) {
      setStatus('signedOut');
      return;
    }
    refreshSession()
      .then((ok) => (ok ? reload() : signedOut()))
      .catch(signedOut);
  }, [reload, signedOut]);

  const value = useMemo<Auth>(
    () => ({
      status,
      me,
      reload,
      async login(input) {
        await auth.login(input);
        const data = await api.get<MeResponse>('/auth/me');
        setLocale(data.user.locale);
        setMe(data);
        setStatus('signedIn');
      },
      async logout() {
        await auth.logout();
        signedOut();
      },
      can(permission, locationId) {
        const grant = me?.grants.find((g) => g.permission === permission);
        if (!grant) return false;
        if (!locationId || grant.locations === 'all') return true;
        return grant.locations.includes(locationId);
      },
    }),
    [status, me, reload, signedOut, setLocale],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): Auth {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
