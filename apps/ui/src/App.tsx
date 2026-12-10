import { useCallback, useEffect, useState } from "react";

import { AuthScreen, ConnectScreen, Offline, Splash } from "./components/AuthScreens";
import { ContextMenuHost } from "./components/ContextMenu";
import { Shell } from "./components/Shell";
import { Toasts } from "./components/Toasts";
import { activityTracker } from "./lib/activity";
import { ApiError, api, setUnauthorizedHandler, type AuthResult, type User } from "./lib/api";
import { callEngine } from "./lib/call";
import * as events from "./lib/events";
import { remote } from "./lib/remote";
import { useSettings } from "./lib/settings";
import { voice } from "./lib/voice";
import { getToken, isDesktop, needsServer, setToken } from "./lib/session";

type Phase = "boot" | "connect" | "auth" | "offline" | "app";

export default function App() {
  const [phase, setPhase] = useState<Phase>(needsServer() ? "connect" : "boot");
  const [user, setUser] = useState<User | null>(null);
  const { theme } = useSettings();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const enter = useCallback((r: AuthResult) => {
    setToken(r.token);
    setUser(r.user);
    events.connect(r.token);
    void activityTracker.start();
    setPhase("app");
  }, []);

  const logout = useCallback(() => {
    activityTracker.stop();
    void callEngine.end();
    void voice.leave();
    void remote.end();
    events.disconnect();
    setToken(null);
    localStorage.removeItem("tiscord.guild");
    setUser(null);
    setPhase("auth");
  }, []);

  // Silent sign-in: a saved session goes straight into the app (and is refreshed so it never expires while you use it).
  const boot = useCallback(async () => {
    if (!getToken()) return setPhase("auth");
    setPhase("boot");
    try {
      enter(await api<AuthResult>("/auth/refresh", "POST"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) setPhase("offline");
      else { setToken(null); setPhase("auth"); }
    }
  }, [enter]);

  useEffect(() => { setUnauthorizedHandler(logout); }, [logout]);
  useEffect(() => { if (phase === "boot") void boot(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="app-root">
      {phase === "boot" && <Splash />}
      {phase === "connect" && <ConnectScreen onDone={() => void boot()} />}
      {phase === "auth" && <AuthScreen onAuthed={enter} canChangeServer={isDesktop} onChangeServer={() => setPhase("connect")} />}
      {phase === "offline" && <Offline onRetry={() => void boot()} canChangeServer={isDesktop} onChangeServer={() => setPhase("connect")} />}
      {phase === "app" && user && (
        <Shell
          user={user}
          onUserUpdate={(patch) => setUser((u) => (u ? { ...u, ...patch } : u))}
          onLogout={logout}
          onChangeServer={() => { logout(); setPhase("connect"); }}
        />
      )}
      <ContextMenuHost />
      <Toasts />
    </div>
  );
}
