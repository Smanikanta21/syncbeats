"use client";

// context/AuthContext.tsx — Global auth state
// Persists token in cookies, exposes user + helpers to all children.

import {
  createContext, useContext, useEffect, useState, useCallback, useMemo,
  type ReactNode,
} from "react";
import { isNativeGoogleReturn } from "../lib/nativeGoogle";
import { authApi, clearAuthToken, getAuthToken, setAuthToken, devicesApi, type Device, type User, ApiError } from "../lib/api";
import { getSocket } from "../lib/socket";
import { useAccountSync } from '../hooks/useAccountSync';
import { useAccountRevalidation } from '../hooks/useAccountRevalidation';

interface AuthContextType {
  user:     User | null;
  device:   Device | null;
  needsDeviceRename: boolean;
  emailVerified: boolean;
  token:    string | null;
  loading:  boolean;
  retrySession: () => void;
  serverError: boolean;
  login:    (email: string, password: string) => Promise<string>;
  register: (name: string, email: string, password: string) => Promise<void>;
  googleLogin: (credential: string) => Promise<string>;
  resendVerification: (email?: string) => Promise<void>;
  renameDevice: (name: string) => Promise<void>;
  replaceDevice: (targetDeviceId: string) => Promise<void>;
  updateProfile: (name: string) => Promise<void>;
  updateSettings: (settings: any) => Promise<void>;
  /** Patches user.settings in-memory so the useSettings DB-sync effect
   *  doesn't overwrite local changes with stale login-time data. */
  patchUserSettings: (settings: any) => void;
  logout:   () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user,    setUser]    = useState<User | null>(null);
  const [device,  setDevice]   = useState<Device | null>(null);
  const [needsDeviceRename, setNeedsDeviceRename] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [token,   setToken]   = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [sessionCheck, setSessionCheck] = useState(0);

  useAccountSync(token, user?.id);
  useAccountRevalidation(user?.id, ['profile', 'settings', 'devices'], async () => {
    const sessionToken = token;
    try {
      const current = await authApi.me();
      if (!sessionToken || getAuthToken() !== sessionToken) return;
      setUser(current.user);
      setDevice(current.device);
      setNeedsDeviceRename(current.needsDeviceRename);
      setEmailVerified(!!current.user.email_verified_at);
    } catch (error) {
      if (getAuthToken() === sessionToken && error instanceof ApiError
        && [401, 403, 404].includes(error.status ?? 0)) {
        clearAuthToken();
        setToken(null);
        setUser(null);
        setDevice(null);
      }
      throw error;
    }
  }, { onOpen: false });
  const retrySession = useCallback(() => { setLoading(true); setSessionCheck(n => n + 1); }, []);
  const [serverError, setServerError] = useState<boolean>(false);

  // Hydration-safe bootstrap: read browser token only after mount.
  useEffect(() => {
    const existingToken = getAuthToken();
    if (!existingToken) {
      setLoading(false);
      return;
    }
    setToken(existingToken);
  }, []);

  // ── Rehydrate auth state when token is present ─────────────────────────
  useEffect(() => {
    if (!token) return;
    setServerError(false);

    let cancelled = false;
    authApi.me()
      .then(({ user, device, needsDeviceRename }) => {
        if (cancelled) return;
        setUser(user);
        setDevice(device);
        setNeedsDeviceRename(needsDeviceRename);
        setEmailVerified(!!user.email_verified_at);
      })
      .catch((err) => {
        if (cancelled) return;
        // A network interruption cannot invalidate a saved login.
        if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
          clearAuthToken();
          setToken(null);
          setUser(null);
          setDevice(null);
          setEmailVerified(false);
        } else {
          setServerError(true);
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [token, sessionCheck]);

  // ── Global Socket Connection for Device Management ───────────────────────
  useEffect(() => {
    if (!device?.device_key) return;

    const socket = getSocket();
    
    const handleLogout = () => {
      clearAuthToken();
      setToken(null);
      setUser(null);
      setDevice(null);
      window.location.href = '/login?kicked=true';
    };

    socket.on('device:logout', handleLogout);
    
    if (!socket.connected) {
      socket.connect();
    }
    
    // Register the device with the socket server
    socket.emit('device:register', { deviceKey: device.device_key });

    return () => {
      socket.off('device:logout', handleLogout);
    };
  }, [device?.device_key]);

  const persist = (token: string, user: User) => {
    setAuthToken(token);
    setToken(token);
    setUser(user);
    setEmailVerified(!!user.email_verified_at);
    setLoading(false);
  };

  const login = useCallback(async (email: string, password: string) => {
    const { token, user, device, needsDeviceRename } = await authApi.login(email, password);
    persist(token, user);
    setDevice(device);
    setNeedsDeviceRename(needsDeviceRename);
    return token;
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    // Registration now requires email verification before sign-in.
    await authApi.register(name, email, password);
  }, []);

  const googleLogin = useCallback(async (credential: string) => {
    const { token, user, device, needsDeviceRename } = await authApi.googleLogin(credential);
    persist(token, user);
    setDevice(device);
    setNeedsDeviceRename(needsDeviceRename);
    return token;
  }, []);

  // Handle Google OAuth 2.0 id_token redirect & postMessage globally
  useEffect(() => {
    if (typeof window === "undefined") return;

    // Only the native sign-in page completes this handoff.
    if (isNativeGoogleReturn(window.location.hash)) {
      if (window.location.pathname !== "/auth/native") {
        window.location.replace("/auth/native" + window.location.hash);
      }
      return;
    }

    // Inside popup window: notify parent window and close popup
    if (window.opener && window.location.hash.includes("id_token=")) {
      const hashParams = new URLSearchParams(window.location.hash.replace("#", "?"));
      const idToken = hashParams.get("id_token");
      if (idToken) {
        window.opener.postMessage({ type: "GOOGLE_ID_TOKEN", idToken }, window.location.origin);
        window.close();
        return;
      }
    }

    // Direct hash redirect on main window
    if (window.location.hash.includes("id_token=")) {
      const hashParams = new URLSearchParams(window.location.hash.replace("#", "?"));
      const idToken = hashParams.get("id_token");
      if (idToken) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        googleLogin(idToken)
          .then(() => {
            const params = new URLSearchParams(window.location.search);
            const returnTo = params.get("returnTo") || "/hub";
            window.location.href = returnTo;
          })
          .catch((err) => {
            console.error("[Auth] Google OAuth hash login error:", err);
          });
      }
    }

    // Popup window postMessage handler
    const handleMessage = async (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "GOOGLE_ID_TOKEN" && e.data.idToken) {
        try {
          await googleLogin(e.data.idToken);
          const params = new URLSearchParams(window.location.search);
          const returnTo = params.get("returnTo") || "/hub";
          window.location.href = returnTo;
        } catch (err) {
          console.error("[Auth] Google OAuth popup message error:", err);
        }
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [googleLogin]);

  const resendVerification = useCallback(async (email?: string) => {
    const target = email?.trim() || user?.email;
    if (!target) throw new Error("Email is required");
    await authApi.resendVerification(target);
  }, [user?.email]);

  const renameDevice = useCallback(async (name: string) => {
    if (!device) return;

    const { device: updated } = await devicesApi.rename(device.id, name);
    setDevice(updated);
    setNeedsDeviceRename(false);
  }, [device]);

  const updateProfile = useCallback(async (name: string) => {
    const { user: updated } = await authApi.updateProfile(name);
    setUser(updated);
  }, []);

  const updateSettings = useCallback(async (settings: any) => {
    // NOTE: intentionally NOT calling setUser(updated) here with a full fetch.
    // Use patchUserSettings to update user.settings in-memory after a save.
    await authApi.updateSettings(settings);
  }, []);

  const patchUserSettings = useCallback((settings: any) => {
    // Update user.settings in-memory so the useSettings merge effect always
    // sees fresh data and doesn't overwrite local changes with stale login data.
    setUser((prev) => prev ? { ...prev, settings } : prev);
  }, []);

  const replaceDevice = useCallback(async (targetDeviceId: string) => {
    const { device: updated } = await devicesApi.replace(targetDeviceId);
    setDevice(updated);
    setNeedsDeviceRename(false);
  }, []);

  const logout = useCallback(() => {
    clearAuthToken();
    setToken(null);
    setUser(null);
    setDevice(null);
    setNeedsDeviceRename(false);
    setEmailVerified(false);
    setLoading(false);
  }, []);

  const contextValue = useMemo(() => ({
    user, device, needsDeviceRename, emailVerified, token, loading, serverError, retrySession,
    login, register, googleLogin, resendVerification,
    renameDevice, replaceDevice, updateProfile, updateSettings, patchUserSettings, logout,
  }), [user, device, needsDeviceRename, emailVerified, token, loading, serverError, retrySession,
    login, register, googleLogin, resendVerification,
    renameDevice, replaceDevice, updateProfile, updateSettings, patchUserSettings, logout]);

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
