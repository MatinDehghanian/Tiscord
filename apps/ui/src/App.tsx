import { useCallback, useEffect, useState } from "react";

import { AuthScreen, ConnectScreen, Offline, Splash } from "./components/AuthScreens";
import { HybridSwitch } from "./components/Hybrid";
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
import { getSettings, subscribeSettings } from "./lib/settings";
import { applyAppearance } from "./lib/appearance";
import { applyLocaleToDocument, getLocale, t } from "./lib/i18n";
import { disablePush, enablePush, pushEnabled } from "./lib/pwa";
import { voice } from "./lib/voice";
import { isDesktop, needsServer, tauri } from "./lib/session";

type Phase = "boot" | "connect" | "auth" | "offline" | "app";

export default function App() {
  const [phase, setPhase] = useState<Phase>(needsServer() ? "connect" : "boot");
  const [user, setUser] = useState<User | null>(null);
  const { nodes, activeNodeId } = useNodes();

  useEffect(() => {
    applyLocaleToDocument(getLocale());
    function apply(previous?: ReturnType<typeof getSettings>) {
      const { theme, palette, font, avatarRadius } = getSettings();
      if (previous?.theme === theme && previous.palette === palette && previous.font === font && previous.avatarRadius === avatarRadius) return;
      applyAppearance(theme, palette, font, avatarRadius);
    }
    apply();
    const unsubscribe = subscribeSettings(apply);
    return () => { unsubscribe(); };
  }, []);

  useEffect(() => {
    if (phase !== "app" || !activeNodeId || !user || !pushEnabled(activeNodeId, user.id)) return;
    void enablePush(activeNodeId, user.id).catch(() => {});
  }, [phase, activeNodeId, user?.id]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const resize = () => {
      if (viewport.scale === 1) root.style.setProperty("--app-viewport-height", `${viewport.height}px`);
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      root.style.removeProperty("--app-viewport-height");
    };
  }, []);

  // D11: Native zoom shortcuts (Ctrl/Cmd + +, -, 0) for desktop WebView (0.7–2.0).
  // In regular web browsers, leave native browser zoom shortcuts untouched.
  useEffect(() => {
    const bridge = isDesktop ? tauri() : null;
    if (!bridge) return;
    let zoom = Number(localStorage.getItem("tiscord.zoom") ?? "1");
    if (!Number.isFinite(zoom) || zoom < 0.7 || zoom > 2.0) zoom = 1;
    const applyZoom = (next: number) => {
      zoom = Math.round(Math.min(2.0, Math.max(0.7, next)) * 10) / 10;
      localStorage.setItem("tiscord.zoom", String(zoom));
      void bridge.core.invoke("window_set_zoom", { factor: zoom }).catch(() => {});
    };
    if (zoom !== 1) applyZoom(zoom);
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
        e.preventDefault();
        applyZoom(zoom + 0.1);
      } else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
        e.preventDefault();
        applyZoom(zoom - 0.1);
      } else if (e.key === "0" || e.code === "Numpad0") {
        e.preventDefault();
        applyZoom(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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

  const logout = useCallback(async (changeServer = false) => {
    const active = nodeManager.getActiveNode();
    if (active) {
      const calls = callEngine.getSnapshot();
      const sessions = remote.getSnapshot();
      await Promise.allSettled([
        active.user && disablePush(active.id, active.user.id),
        calls.active?.nodeId === active.id && callEngine.end(),
        calls.outgoing?.nodeId === active.id && callEngine.cancelOutgoing(),
        calls.incoming?.nodeId === active.id && callEngine.respond(false),
        voice.getSnapshot().nodeId === active.id && voice.leave(),
        sessions.active?.nodeId === active.id && remote.end(),
        sessions.outgoing?.nodeId === active.id && remote.cancelOutgoing(),
        remote.dismissNode(active.id),
        active.token && nodeManager.request(active.id, "/auth/logout", "POST"),
      ]);
      if (nodeManager.getNode(active.id)?.token !== active.token) return;
      e2eeManager.clearSession(active.id);
      nodeManager.setNodeAuth(active.id, null, null);
    }
    // If another authenticated node is still connected, seamlessly switch to it instead of kicking user out!
    const other = nodeManager.getSnapshot().nodes.find((n) => n.id !== active?.id && n.token && n.user);
    if (other && changeServer) {
      setUser(null);
      setPhase("connect");
      return;
    }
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
    setPhase(changeServer ? "connect" : "auth");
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

  const handleUserUpdate = useCallback((patch: Partial<User>) => {
    setUser((u) => (u ? { ...u, ...patch } : u));
    const aid = nodeManager.getActiveNodeId();
    if (aid) nodeManager.updateNodeUser(aid, patch);
  }, []);

  const selected = nodes.find(n => n.id === activeNodeId);
  return (
    <div className="app-root">
      <a href="#main-content" className="skip-link">{t("app.skipToContent")}</a>
      {(phase === "app" || phase === "offline") && selected?.serverNodeId && selected.token &&
        selected.user && selected.capabilities.includes("hybrid-discovery-v1") &&
        <HybridSwitch key={JSON.stringify([selected.id, selected.user.id, selected.serverNodeId, selected.url])}
          node={selected} onReturn={() => { if (phase === "offline") void boot(); }} />}
      {phase === "boot" && <Splash />}
      {phase === "connect" && <ConnectScreen onDone={() => nodeManager.getActiveNode()?.token ? void boot() : setPhase("auth")} />}
      {phase === "auth" && <AuthScreen onAuthed={enter} canChangeServer={isDesktop} onChangeServer={() => setPhase("connect")} />}
      {phase === "offline" && <Offline onRetry={() => void boot()} canChangeServer={isDesktop} onChangeServer={() => setPhase("connect")} />}
      {phase === "app" && user && (
        <Shell
          user={user}
          onUserUpdate={handleUserUpdate}
          onLogout={() => void logout()}
          onChangeServer={() => void logout(true)}
        />
      )}
      <ContextMenuHost />
      <UpdateBanner />
      <Toasts />
    </div>
  );
}
