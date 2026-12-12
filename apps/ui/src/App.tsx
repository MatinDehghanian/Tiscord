import { useCallback, useEffect, useState } from "react";

import { AuthScreen, ConnectScreen, Offline, Splash } from "./components/AuthScreens";
import { ContextMenuHost } from "./components/ContextMenu";
import { Shell } from "./components/Shell";
import { Toasts } from "./components/Toasts";
import { UpdateBanner } from "./components/UpdateBanner";
import { activityTracker } from "./lib/activity";
import { ApiError, setUnauthorizedHandler, type AuthResult, type User } from "./lib/api";
import { e2eeManager } from "./lib/crypto/e2eeManager";
import { callEngine } from "./lib/call";
import * as events from "./lib/events";
import { nodeManager, useNodes } from "./lib/nodes";
import { remote } from "./lib/remote";
import { useSettings } from "./lib/settings";
import { voice } from "./lib/voice";
import { isDesktop, needsServer } from "./lib/session";

type Phase = "boot" | "connect" | "auth" | "offline" | "app";

export default function App() {
  const [phase, setPhase] = useState<Phase>(needsServer() ? "connect" : "boot");
  const [user, setUser] = useState<User | null>(null);
  const { theme } = useSettings();
  const { nodes, activeNodeId } = useNodes();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Keep top-level user synced whenever user switches active node in Multi-Node mode.
  useEffect(() => {
    if (phase !== "app") return;
    const active = nodeManager.getActiveNode();
    if (active?.user && active.user.id !== user?.id) {
      setUser(active.user);
    }
  }, [activeNodeId, nodes, phase, user?.id]);

  const enter = useCallback((r: AuthResult, targetNodeId?: string) => {
    const nid = targetNodeId ?? nodeManager.getActiveNodeId();
    if (nid) {
      nodeManager.setActiveNode(nid);
      nodeManager.setNodeAuth(nid, r.token, r.user);
      nodeManager.startHealthLoop();
    } else {
      events.connect(r.token);
    }
    setUser(r.user);
    void activityTracker.start();
    setPhase("app");
  }, []);

  const logout = useCallback(async () => {
    const active = nodeManager.getActiveNode();
    if (active) {
      const calls = callEngine.getSnapshot();
      const sessions = remote.getSnapshot();
      await Promise.allSettled([
        calls.active?.nodeId === active.id && callEngine.end(),
        calls.outgoing?.nodeId === active.id && callEngine.cancelOutgoing(),
        calls.incoming?.nodeId === active.id && callEngine.respond(false),
        voice.getSnapshot().nodeId === active.id && voice.leave(),
        sessions.active?.nodeId === active.id && remote.end(),
        sessions.outgoing?.nodeId === active.id && remote.cancelOutgoing(),
        remote.dismissNode(active.id),
      ]);
      if (nodeManager.getNode(active.id)?.token !== active.token) return;
      e2eeManager.clearSession(active.id);
      nodeManager.setNodeAuth(active.id, null, null);
    }
    // If another authenticated node is still connected, seamlessly switch to it instead of kicking user out!
    const other = nodeManager.getSnapshot().nodes.find((n) => n.id !== active?.id && n.token && n.user);
    if (other && other.user) {
      nodeManager.setActiveNode(other.id);
      setUser(other.user);
      setPhase("app");
      return;
    }
    activityTracker.stop();
    void callEngine.end();
    void voice.leave();
    void remote.end();
    events.disconnect();
    localStorage.removeItem("tiscord.guild");
    setUser(null);
    setPhase("auth");
  }, []);

  // Multi-node silent sign-in: refreshes ALL saved nodes in parallel so an offline foreign node
  // never blocks an online domestic node during a blackout!
  const boot = useCallback(async () => {
    const snap = nodeManager.getSnapshot();
    const authedNodes = snap.nodes.filter((n) => Boolean(n.token));
    if (authedNodes.length === 0) {
      if (snap.nodes.length > 0) void nodeManager.refreshNodeInfo(snap.nodes[0].id);
      return setPhase("auth");
    }
    setPhase("boot");
    try {
      const readyId = await nodeManager.bootAllAuthenticatedNodes();
      const after = nodeManager.getSnapshot();
      const healthy = readyId ? nodeManager.getNode(readyId) : null;
      if (healthy && healthy.user) {
        nodeManager.setActiveNode(healthy.id);
        setUser(healthy.user);
        void activityTracker.start();
        setPhase("app");
        return;
      }

      const anyOffline = after.nodes.some((n) => n.status === "offline");
      setPhase(anyOffline ? "offline" : "auth");
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) setPhase("offline");
      else setPhase("auth");
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { void logout(); });
  }, [logout]);

  useEffect(() => {
    if (phase === "boot") void boot();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="app-root">
      {phase === "boot" && <Splash />}
      {phase === "connect" && <ConnectScreen onDone={() => void boot()} />}
      {phase === "auth" && <AuthScreen onAuthed={enter} canChangeServer={isDesktop} onChangeServer={() => setPhase("connect")} />}
      {phase === "offline" && <Offline onRetry={() => void boot()} canChangeServer={isDesktop} onChangeServer={() => setPhase("connect")} />}
      {phase === "app" && user && (
        <Shell
          user={user}
          onUserUpdate={(patch) => {
            setUser((u) => (u ? { ...u, ...patch } : u));
            const aid = nodeManager.getActiveNodeId();
            if (aid) nodeManager.updateNodeUser(aid, patch);
          }}
          onLogout={logout}
          onChangeServer={() => { logout(); setPhase("connect"); }}
        />
      )}
      <ContextMenuHost />
      <UpdateBanner />
      <Toasts />
    </div>
  );
}
