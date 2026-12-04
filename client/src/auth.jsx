import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';

const AuthContext = createContext(null);

// Login has two steps. `pending` says which second step is waiting after the password was accepted:
//   null     - nobody is half way through logging in (show the password form)
//   'verify' - ask for the 6-digit code (or a backup code)
//   'setup'  - this person has no two-step login yet: they must set it up now
// `user` is only set once the person is really logged in.
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [pending, setPending] = useState(null);
  const [setupUser, setSetupUser] = useState(null); // logged in on the server, but still looking at their backup codes
  const [checking, setChecking] = useState(true);

  // Ask the server where we are. Also used after a failed code, to notice that the 5 minutes ran out.
  const recheck = useCallback(async () => {
    try {
      const data = await api('/auth/me');
      setUser(data.user);
      setPending(data.pending ?? null);
    } catch {
      setUser(null);
      setPending(null);
    }
  }, []);

  useEffect(() => {
    recheck().finally(() => setChecking(false));
  }, [recheck]);

  const login = useCallback(async (email, password) => {
    const data = await api('/auth/login', { method: 'POST', body: { email, password } });
    setPending(data.next);
  }, []);

  const verify = useCallback(async (code) => {
    const data = await api('/auth/verify-2fa', { method: 'POST', body: { code } });
    setPending(null);
    setUser(data.user);
    return data; // may include backupCodesLeft
  }, []);

  const startSetup = useCallback(() => api('/auth/setup/start', { method: 'POST', body: {} }), []);

  // The person is logged in on the server now, but we keep the screen on the backup codes until they say they saved them.
  const confirmSetup = useCallback(async (code) => {
    const data = await api('/auth/setup/confirm', { method: 'POST', body: { code } });
    setSetupUser(data.user);
    return data;
  }, []);

  const finishSetup = useCallback(() => {
    setPending(null);
    setUser(setupUser);
    setSetupUser(null);
  }, [setupUser]);

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
    setPending(null);
    setSetupUser(null);
  }, []);

  const value = useMemo(
    () => ({ user, pending, checking, login, verify, startSetup, confirmSetup, finishSetup, recheck, logout }),
    [user, pending, checking, login, verify, startSetup, confirmSetup, finishSetup, recheck, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
