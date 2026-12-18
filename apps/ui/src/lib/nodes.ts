// Sovereign Multi-Node connection manager.
// Maintains independent REST clients, WebSockets, fallback endpoints, latency probes,
// and offline isolation for every configured Tiscord node (e.g. Iran node + Germany node).
import { decode as msgpackDecode, encode as msgpackEncode } from "@msgpack/msgpack";
import { useSyncExternalStore } from "react";

import type { Guild, User } from "./api";

export interface NodeInfo {
  community_id?: string;
  fallback_urls?: string[];
  node_id: string;
  name: string;
  region: string;
  country_code: string;
  version: string;
  registration_mode: "open" | "closed";
  capabilities: string[];
}

export type NodeConnStatus = "idle" | "connecting" | "online" | "offline" | "auth_required";

export interface NodeState {
  id: string;
  communityId?: string;
  serverNodeId: string | null;
  url: string;
  fallbackUrls: string[];
  activeUrl: string;
  name: string;
  customName: string;
  region: string;
  countryCode: string;
  capabilities: string[];
  /** Server software version reported by /api/node/info (empty when unknown). */
  version?: string;
  registrationMode: "open" | "closed";
  token: string | null;
  user: User | null;
  status: NodeConnStatus;
  latencyMs: number | null;
  lastError: string | null;
  cachedGuilds: Guild[];
}

interface StoredNode {
  id: string;
  communityId?: string;
  serverNodeId?: string | null;
  url: string;
  fallbackUrls?: string[];
  name?: string;
  customName?: string;
  region?: string;
  countryCode?: string;
  capabilities?: string[];
  version?: string;
  registrationMode?: "open" | "closed";
  token?: string | null;
  user?: User | null;
  cachedGuilds?: Guild[];
}

interface StoredNodesPayload {
  activeNodeId: string | null;
  nodes: StoredNode[];
}

export interface NodesSnapshot {
  nodes: NodeState[];
  activeNodeId: string | null;
}

const STORAGE_KEY = "tiscord.nodes.v1";
const LEGACY_SERVER_KEY = "tiscord.server";
const LEGACY_TOKEN_KEY = "tiscord.token";

export const isDesktop = typeof window !== "undefined" && "__TAURI__" in window;

export function normalizeNodeUrl(raw: string): string {
  let u = raw.trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) {
    u = (/^(localhost|127\.|192\.168\.|10\.|\[::1\])/i.test(u) ? "http://" : "https://") + u;
  }
  return u.replace(/\/+$/, "");
}

export function hostLabelOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }
}

export const COUNTRY_NAMES: Record<string, string> = {
  IR: "Iran",
  DE: "Germany",
  TR: "Turkey",
  NL: "Netherlands",
  FI: "Finland",
  FR: "France",
  GB: "United Kingdom",
  US: "United States",
  CA: "Canada",
  AE: "UAE",
  SG: "Singapore",
  SE: "Sweden",
  CH: "Switzerland",
  PL: "Poland",
  AT: "Austria",
  JP: "Japan",
};

export function countryDisplayName(code: string): string {
  const cc = code.trim().toUpperCase();
  if (!cc) return "";
  return COUNTRY_NAMES[cc] ? `${COUNTRY_NAMES[cc]} (${cc})` : cc;
}

export function inviteLink(code: string, nodeId?: string, channelId?: string): string {
  const id = nodeId ?? nodeManager.getActiveNodeId();
  const url = new URL(nodeManager.getNode(id)?.url ?? location.origin);
  url.username = "";
  url.password = "";
  url.hash = "";
  url.search = "";
  url.searchParams.set("invite", code);
  if (channelId) url.searchParams.set("channel", channelId);
  return url.href;
}

export interface ParsedInvite {
  channelId?: string;
  code: string;
  nodeUrl: string | null;
  ticket: string | null;
}

/**
 * Parse single-node or cross-node invite strings:
 * - "a1b2c3d4"
 * - "a1b2c3d4@de.example.com"
 * - "a1b2c3d4@ir.example.ir#ticket=xyz"
 * - "tiscord://join?node=de.example.com&code=a1b2c3d4#ticket=xyz"
 * - "https://de.example.com/?invite=a1b2c3d4#ticket=xyz"
 */
export function parseInviteInput(raw: string): ParsedInvite {
  const trimmed = raw.trim();
  if (!trimmed) return { code: "", nodeUrl: null, ticket: null };

  let main = trimmed;
  let ticket: string | null = null;
  const hashIdx = main.indexOf("#");
  if (hashIdx >= 0) {
    const frag = main.slice(hashIdx + 1);
    main = main.slice(0, hashIdx);
    const params = new URLSearchParams(frag);
    ticket = params.get("ticket") || (frag && !frag.includes("=") ? frag : null);
  }

  if (/^tiscord:\/\//i.test(main)) {
    try {
      const fake = new URL(main.replace(/^tiscord:\/\//i, "https://"));
      const node = fake.searchParams.get("node") || (fake.host !== "join" ? fake.host : "");
      const code = fake.searchParams.get("code") || fake.pathname.replace(/^\/+/, "");
      return {
        channelId: fake.searchParams.get("channel") || undefined,
        code: code.trim(),
        nodeUrl: node ? normalizeNodeUrl(node) : null,
        ticket,
      };
    } catch {
      return { code: main, nodeUrl: null, ticket };
    }
  }

  if (/^https?:\/\//i.test(main)) {
    try {
      const u = new URL(main);
      const code = u.searchParams.get("invite") || u.searchParams.get("code") || u.pathname.replace(/^\/+/, "");
      const nodeUrl = u.searchParams.has("invite") ? normalizeNodeUrl(u.origin + u.pathname) : u.origin;
      return { code: code.trim(), nodeUrl, ticket, channelId: u.searchParams.get("channel") || undefined };
    } catch {
      return { code: main, nodeUrl: null, ticket };
    }
  }

  const atIdx = main.indexOf("@");
  if (atIdx > 0 && atIdx < main.length - 1) {
    const code = main.slice(0, atIdx).trim();
    const host = main.slice(atIdx + 1).trim();
    return { code, nodeUrl: normalizeNodeUrl(host), ticket };
  }

  return { code: main, nodeUrl: null, ticket };
}

export function formatCrossNodeInvite(code: string, nodeUrl: string, ticket?: string | null): string {
  const host = hostLabelOf(nodeUrl);
  const base = host ? `${code}@${host}` : code;
  return ticket ? `${base}#ticket=${encodeURIComponent(ticket)}` : base;
}

function makeLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "node-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

type AnyEventHandler = (data: any, nodeId: string) => void;
type ActiveEventHandler = (data: any) => void;

interface LiveSocket {
  ws: WebSocket | null;
  timer: number | undefined;
  backoffMs: number;
  wantOpen: boolean;
  useMsgPack: boolean;
}

class NodeManager {
  private snap: NodesSnapshot = { nodes: [], activeNodeId: null };
  private listeners = new Set<() => void>();
  private statusListeners = new Set<() => void>();
  private anyHandlers = new Map<string, Set<AnyEventHandler>>();
  private activeHandlers = new Map<string, Set<ActiveEventHandler>>();
  private sockets = new Map<string, LiveSocket>();
  private healthTimer: number | null = null;
  private onActiveUnauthorized: (() => void) | null = null;

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredNodesPayload>;
        if (Array.isArray(parsed.nodes) && parsed.nodes.length > 0) {
          const nodes: NodeState[] = parsed.nodes
            .filter((n): n is StoredNode => Boolean(n && typeof n.url === "string" && n.url.trim()))
            .map((n) => {
              const norm = normalizeNodeUrl(n.url);
              return {
                id: n.id || makeLocalId(),
                serverNodeId: n.serverNodeId ?? null,
                url: norm,
                communityId: n.communityId,
                fallbackUrls: n.communityId && Array.isArray(n.fallbackUrls)
                  ? n.fallbackUrls.map(normalizeNodeUrl).filter((u) => Boolean(u) && u !== norm)
                  : [],
                activeUrl: norm,
                name: n.name || hostLabelOf(norm) || "Tiscord Node",
                customName: "",
                region: n.region || "",
                countryCode: n.countryCode || "",
                capabilities: Array.isArray(n.capabilities) ? n.capabilities : [],
                version: typeof n.version === "string" ? n.version : "",
                registrationMode: n.registrationMode === "closed" ? "closed" : "open",
                token: n.token ?? null,
                user: n.user ?? null,
                status: n.token ? "idle" : "auth_required",
                latencyMs: null,
                lastError: null,
                cachedGuilds: Array.isArray(n.cachedGuilds) ? n.cachedGuilds : [],
              };
            });
          const activeId =
            parsed.activeNodeId && nodes.some((n) => n.id === parsed.activeNodeId)
              ? parsed.activeNodeId
              : (nodes[0]?.id ?? null);
          this.snap = { nodes, activeNodeId: activeId };
          this.syncLegacyKeys();
          return;
        }
      }
    } catch {
      /* ignore corrupt storage */
    }

    // Migrate legacy single-server settings seamlessly.
    const legacyUrlRaw = localStorage.getItem(LEGACY_SERVER_KEY);
    const legacyToken = localStorage.getItem(LEGACY_TOKEN_KEY);
    const initialUrl = legacyUrlRaw
      ? normalizeNodeUrl(legacyUrlRaw)
      : !isDesktop && typeof location !== "undefined"
        ? location.origin
        : "";
    if (initialUrl) {
      const id = makeLocalId();
      const node: NodeState = {
        id,
        serverNodeId: null,
        url: initialUrl,
        fallbackUrls: [],
        activeUrl: initialUrl,
        name: hostLabelOf(initialUrl) || "Primary Node",
        customName: "",
        region: "",
        countryCode: "",
        capabilities: [],
        registrationMode: "open",
        token: legacyToken,
        user: null,
        status: legacyToken ? "idle" : "auth_required",
        latencyMs: null,
        lastError: null,
        cachedGuilds: [],
      };
      this.snap = { nodes: [node], activeNodeId: id };
      this.persist();
    }
  }

  private persist() {
    try {
      const payload: StoredNodesPayload = {
        activeNodeId: this.snap.activeNodeId,
        nodes: this.snap.nodes.map((n) => ({
          id: n.id,
          communityId: n.communityId,
          serverNodeId: n.serverNodeId,
          url: n.url,
          fallbackUrls: n.fallbackUrls,
          name: n.name,
          customName: n.customName,
          region: n.region,
          countryCode: n.countryCode,
          capabilities: n.capabilities,
          version: n.version,
          registrationMode: n.registrationMode,
          token: n.token,
          user: n.user,
          cachedGuilds: n.cachedGuilds,
        })),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      this.syncLegacyKeys();
    } catch {
      /* ignore quota errors */
    }
  }

  private syncLegacyKeys() {
    const active = this.getActiveNode();
    try {
      if (active?.url) localStorage.setItem(LEGACY_SERVER_KEY, active.url);
      if (active?.token) localStorage.setItem(LEGACY_TOKEN_KEY, active.token);
      else localStorage.removeItem(LEGACY_TOKEN_KEY);
    } catch {
      /* ignore */
    }
  }

  private emit() {
    this.listeners.forEach((l) => l());
    this.statusListeners.forEach((l) => l());
  }

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  subscribeStatus = (l: () => void) => (this.statusListeners.add(l), () => this.statusListeners.delete(l));
  getSnapshot = () => this.snap;

  setUnauthorizedHandler(fn: () => void) {
    this.onActiveUnauthorized = fn;
  }

  getNode(nodeId: string | null | undefined): NodeState | null {
    if (!nodeId) return null;
    return this.snap.nodes.find((n) => n.id === nodeId) ?? null;
  }

  getActiveNode(): NodeState | null {
    return this.getNode(this.snap.activeNodeId) ?? this.snap.nodes[0] ?? null;
  }

  getActiveNodeId(): string | null {
    return this.getActiveNode()?.id ?? null;
  }

  findNodeByUrl(url: string): NodeState | null {
    const norm = normalizeNodeUrl(url);
    if (!norm) return null;
    return this.snap.nodes.find((n) => n.url === norm || n.fallbackUrls.includes(norm)) ?? null;
  }

  setActiveNode(nodeId: string) {
    if (!this.snap.nodes.some((n) => n.id === nodeId) || this.snap.activeNodeId === nodeId) return;
    this.snap = { ...this.snap, activeNodeId: nodeId };
    this.persist();
    this.emit();
  }

  private updateNode(nodeId: string, patch: Partial<NodeState>, persist = true) {
    let found = false;
    const nodes = this.snap.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      found = true;
      return { ...n, ...patch };
    });
    if (!found) return;
    this.snap = { ...this.snap, nodes };
    if (persist) this.persist();
    this.emit();
  }

  /** Probe a URL with GET /api/node/info (falling back to /api/me for older servers) and measure RTT. */
  async probeUrl(rawUrl: string, timeoutMs = 6000): Promise<{ url: string; info: NodeInfo | null; latencyMs: number }> {
    const url = normalizeNodeUrl(rawUrl);
    if (!url) throw new Error("Enter a valid node URL");
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
    const t0 = performance.now();
    try {
      const res = await fetch(url + "/api/node/info", { signal: ctrl.signal, redirect: "error" });
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      if (res.ok) {
        const info = (await res.json()) as NodeInfo;
        return { url, info, latencyMs };
      }
      // Older server without /api/node/info: verify /api/me returns 401 or 200.
      const fallbackRes = await fetch(url + "/api/me", { signal: ctrl.signal, redirect: "error" });
      const fbLatency = Math.max(1, Math.round(performance.now() - t0));
      if (fallbackRes.ok || fallbackRes.status === 401) {
        return { url, info: null, latencyMs: fbLatency };
      }
      throw new Error("Server did not respond like a Tiscord node");
    } catch {
      throw new Error("Couldn't reach a Tiscord node at that address");
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** Add or update a node entry (without requiring immediate login yet). */
  async addNode(
    rawUrl: string,
    opts?: { activate?: boolean },
  ): Promise<NodeState> {
    const norm = normalizeNodeUrl(rawUrl);
    const existing = this.findNodeByUrl(norm);
    const probe = await this.probeUrl(norm);
    const fallbacks = approvedMirrors(norm, probe.info);
    if (existing) {
      if ((existing.serverNodeId && existing.serverNodeId !== probe.info?.node_id) || (existing.communityId && existing.communityId !== probe.info?.community_id)) throw new Error("Node identity changed");
      const patch: Partial<NodeState> = {
        activeUrl: norm,
        ...(norm === existing.url ? {fallbackUrls: fallbacks, communityId: probe.info?.community_id} : {}),
        latencyMs: probe.latencyMs,
        lastError: null,
      };
      if (probe.info) {
        patch.serverNodeId = probe.info.node_id;
        patch.name = probe.info.name || existing.name;
        patch.region = probe.info.region;
        patch.countryCode = probe.info.country_code;
        patch.capabilities = probe.info.capabilities;
        patch.version = probe.info.version || "";
        patch.registrationMode = probe.info.registration_mode;
      }
      this.updateNode(existing.id, patch);
      if (opts?.activate) this.setActiveNode(existing.id);
      return this.getNode(existing.id)!;
    }

    const id = makeLocalId();
    const node: NodeState = {
      id,
      serverNodeId: probe.info?.node_id ?? null,
      url: norm,
      fallbackUrls: fallbacks,
      activeUrl: norm,
      name: probe.info?.name || hostLabelOf(norm) || "Tiscord Node",
      customName: "",
      communityId: probe.info?.community_id,
      region: probe.info?.region || "",
      countryCode: probe.info?.country_code || "",
      capabilities: probe.info?.capabilities ?? [],
      version: probe.info?.version || "",
      registrationMode: probe.info?.registration_mode === "closed" ? "closed" : "open",
      token: null,
      user: null,
      status: "auth_required",
      latencyMs: probe.latencyMs,
      lastError: null,
      cachedGuilds: [],
    };
    const nextNodes = [...this.snap.nodes, node];
    const activeNodeId = opts?.activate || !this.snap.activeNodeId ? id : this.snap.activeNodeId;
    this.snap = { nodes: nextNodes, activeNodeId };
    this.persist();
    this.emit();
    return node;
  }

  /** Set initial server URL on desktop ConnectScreen (replaces unauthenticated initial node or adds one). */
  setPrimaryServerUrl(rawUrl: string) {
    const norm = normalizeNodeUrl(rawUrl);
    if (!norm) return;
    const existing = this.findNodeByUrl(norm);
    if (existing) {
      this.setActiveNode(existing.id);
      return;
    }
    const active = this.getActiveNode();
    if (active && !active.token && !active.serverNodeId && this.snap.nodes.length === 1) {
      this.updateNode(active.id, {
        url: norm,
        activeUrl: norm,
        name: hostLabelOf(norm) || "Tiscord Node",
        status: "auth_required",
      });
      return;
    }
    const id = makeLocalId();
    const node: NodeState = {
      id,
      serverNodeId: null,
      url: norm,
      fallbackUrls: [],
      activeUrl: norm,
      name: hostLabelOf(norm) || "Tiscord Node",
      customName: "",
      region: "",
      countryCode: "",
      capabilities: [],
      registrationMode: "open",
      token: null,
      user: null,
      status: "auth_required",
      latencyMs: null,
      lastError: null,
      cachedGuilds: [],
    };
    this.snap = { nodes: [...this.snap.nodes, node], activeNodeId: id };
    this.persist();
    this.emit();
  }

  removeNode(nodeId: string) {
    this.disconnectSocket(nodeId);
    const rest = this.snap.nodes.filter((n) => n.id !== nodeId);
    const activeNodeId =
      this.snap.activeNodeId === nodeId ? (rest[0]?.id ?? null) : this.snap.activeNodeId;
    this.snap = { nodes: rest, activeNodeId };
    this.persist();
    this.emit();
  }

  setNodeAuth(nodeId: string, token: string | null, user: User | null) {
    const node = this.getNode(nodeId);
    if (!node) return;
    this.updateNode(nodeId, {
      token,
      user,
      ...(node.user?.id !== user?.id ? { cachedGuilds: [] } : {}),
      status: token ? "connecting" : "auth_required",
      lastError: null,
    });
    if (token) {
      this.connectSocket(nodeId);
      void this.refreshNodeInfo(nodeId);
    } else {
      this.disconnectSocket(nodeId);
    }
  }

  updateNodeUser(nodeId: string, patch: Partial<User>) {
    const node = this.getNode(nodeId);
    if (!node || !node.user) return;
    this.updateNode(nodeId, { user: { ...node.user, ...patch } });
  }

  setCachedGuilds(nodeId: string, guilds: Guild[]) {
    this.updateNode(nodeId, { cachedGuilds: guilds });
  }

  async refreshNodeInfo(nodeId: string): Promise<NodeInfo | null> {
    const node = this.getNode(nodeId);
    if (!node) return null;
    const candidates = [node.url, node.activeUrl, ...node.fallbackUrls].filter(
      (u, i, arr) => Boolean(u) && arr.indexOf(u) === i,
    );
    let mismatch = false;
    for (const ep of candidates) {
      try {
        const res = await this.probeUrl(ep, 5000);
        const current = this.getNode(nodeId);
        if (!current || current.url !== node.url) return null;
        if ((current.serverNodeId ? res.info?.node_id !== current.serverNodeId : ep !== current.url) || (current.communityId && current.communityId !== res.info?.community_id)) {
          mismatch = true;
          continue;
        }
        const patch: Partial<NodeState> = {
          activeUrl: ep,
          latencyMs: res.latencyMs,
          lastError: null,
        };
        if (res.info) {
          if (ep === current.url) {
            patch.communityId = res.info.community_id;
            patch.fallbackUrls = approvedMirrors(current.url, res.info);
          }
          patch.serverNodeId = res.info.node_id;
          patch.name = res.info.name || node.name;
          patch.region = res.info.region;
          patch.countryCode = res.info.country_code;
          patch.capabilities = res.info.capabilities;
          patch.version = res.info.version || "";
          patch.registrationMode = res.info.registration_mode;
        }
        this.updateNode(nodeId, patch);
        return res.info;
      } catch {
        /* try next fallback endpoint */
      }
    }
    this.updateNode(nodeId, { latencyMs: null, lastError: mismatch ? "Node identity mismatch" : "Unreachable" }, false);
    return null;
  }

  /** Refresh JWT and connect WebSocket for every saved node in parallel (isolated failures). */
  async bootAllAuthenticatedNodes(): Promise<string | null> {
    this.startHealthLoop();
    const targets = this.snap.nodes.filter((n) => Boolean(n.token));
    return Promise.any(targets.map(async (node) => {
      try {
        const info = await this.refreshNodeInfo(node.id);
        if (!info && node.serverNodeId) throw new Error("Could not verify node identity");
        const r = await this.request<{ token: string; user: User }>(node.id, "/auth/refresh", "POST");
        if (this.getNode(node.id)?.token !== node.token) throw new Error("Session changed");
        this.setNodeAuth(node.id, r.token, r.user);
        return node.id;
      } catch (e) {
        if (this.getNode(node.id)?.token === node.token) {
          this.updateNode(node.id, { status: "offline", lastError: "Node unreachable" }, false);
        }
        throw e;
      }
    })).catch(() => null);
  }

  startHealthLoop() {
    if (this.healthTimer !== null) return;
    this.healthTimer = window.setInterval(() => {
      for (const n of this.snap.nodes) {
        if (n.token) void this.refreshNodeInfo(n.id).then(info => {
          if (info && n.status === "offline" && this.getNode(n.id)?.token === n.token) this.connectSocket(n.id);
        });
      }
    }, 30_000);
  }

  stopHealthLoop() {
    if (this.healthTimer !== null) {
      window.clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  /** Node-scoped HTTP request with automatic failover across fallbackUrls when network fails. */
  async request<T = unknown>(nodeId: string, path: string, method = "GET", body?: unknown): Promise<T> {
    const node = this.getNode(nodeId);
    if (!node) throw Object.assign(new Error("Node not found"), { status: 0 });
    const endpoints = [node.activeUrl, node.url, ...node.fallbackUrls].filter(
      (u, i, arr) => Boolean(u) && arr.indexOf(u) === i,
    );
    const needsIdempotency =
      method === "POST" &&
      (/\/(channels|dms|threads|groups)\/[^/]+\/messages$/.test(path) || path === "/saved-messages");
    const idempotencyKey = needsIdempotency ? makeLocalId() : null;

    let lastNetErr = false;
    let mismatch = false;
    for (const base of endpoints) {
      // Only a verified mirror of the pinned node may receive session credentials.
      if (base !== node.url || base !== node.activeUrl || node.lastError === "Node identity mismatch") {
        if (!node.serverNodeId) continue;
        const mirror = await this.probeUrl(base, 3500).catch(() => null);
        if (mirror?.info?.node_id !== node.serverNodeId || (node.communityId && mirror.info.community_id !== node.communityId)) {
          if (mirror) mismatch = true;
          continue;
        }
      }
      if (this.getNode(nodeId)?.token !== node.token) throw new Error("Session changed");
      let res: Response;
      try {
        res = await fetch(base + "/api" + path, {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(path === "/auth/refresh" ? 6000 : 20000),
          headers: {
            "content-type": "application/json",
            ...(node.token ? { authorization: "Bearer " + node.token } : {}),
            ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        lastNetErr = true;
        if (!idempotencyKey && !["GET", "HEAD"].includes(method.toUpperCase())) break;
        continue;
      }
      if (base !== node.activeUrl) {
        this.updateNode(nodeId, { activeUrl: base }, false);
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && node.token && this.getNode(nodeId)?.token === node.token && !path.startsWith("/auth/login") && !path.startsWith("/auth/key")) {
        this.updateNode(nodeId, { token: null, status: "auth_required", lastError: "Session expired" });
        this.disconnectSocket(nodeId);
        if (path !== "/auth/refresh" && nodeId === this.getActiveNodeId()) {
          this.onActiveUnauthorized?.();
        }
      }
      if (!res.ok) {
        const msg = (data as { error?: string }).error || res.statusText;
        const err = new Error(msg) as Error & { status: number };
        err.status = res.status;
        throw err;
      }
      return data as T;
    }
    if (mismatch) {
      this.updateNode(nodeId, { status: "offline", lastError: "Node identity mismatch" }, false);
      throw new Error("Node identity mismatch");
    }
    if (lastNetErr) {
      this.updateNode(nodeId, { status: "offline", lastError: "Can't reach node" }, false);
    }
    const err = new Error("Can't reach the server") as Error & { status: number };
    err.status = 0;
    throw err;
  }

  // ---- Per-Node WebSockets ----

  connectSocket(nodeId: string) {
    const node = this.getNode(nodeId);
    if (!node || !node.token) return;
    let entry = this.sockets.get(nodeId);
    if (!entry) {
      entry = { ws: null, timer: undefined, backoffMs: 2000, wantOpen: true, useMsgPack: false };
      this.sockets.set(nodeId, entry);
    }
    entry.wantOpen = true;
    if (entry.ws && (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.openSocket(nodeId);
  }

  disconnectSocket(nodeId: string) {
    const entry = this.sockets.get(nodeId);
    if (!entry) return;
    entry.wantOpen = false;
    window.clearTimeout(entry.timer);
    entry.ws?.close();
    entry.ws = null;
    this.sockets.delete(nodeId);
    const node = this.getNode(nodeId);
    if (node) {
      this.updateNode(nodeId, { status: node.token ? "idle" : "auth_required" }, false);
    }
  }

  disconnectAll() {
    this.stopHealthLoop();
    for (const id of [...this.sockets.keys()]) {
      this.disconnectSocket(id);
    }
  }

  private openSocket(nodeId: string) {
    const node = this.getNode(nodeId);
    const entry = this.sockets.get(nodeId);
    if (!node || !node.token || !entry || !entry.wantOpen) return;

    window.clearTimeout(entry.timer);
    this.updateNode(nodeId, { status: "connecting" }, false);
    const base = node.activeUrl || node.url;
    const useMsgPack =
      node.capabilities.includes("ws-msgpack-v1") &&
      (typeof localStorage === "undefined" || localStorage.getItem("tiscord.ws_format") !== "json");
    entry.useMsgPack = useMsgPack;

    let wsEndpoint: string;
    try {
      const u = new URL(base);
      wsEndpoint = `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}/ws${useMsgPack ? "?format=msgpack" : ""}`;
    } catch {
      this.updateNode(nodeId, { status: "offline", lastError: "Invalid node URL" }, false);
      return;
    }

    const sock = new WebSocket(wsEndpoint);
    if (useMsgPack) sock.binaryType = "arraybuffer";
    entry.ws = sock;

    sock.onopen = () => {
      const cur = this.getNode(nodeId);
      if (entry.ws !== sock || !cur?.token) return;
      if (entry.useMsgPack) {
        sock.send(msgpackEncode({ t: "auth", d: { token: cur.token } }));
      } else {
        sock.send(JSON.stringify({ t: "auth", d: { token: cur.token } }));
      }
    };

    sock.onmessage = (e) => {
      try {
        const parsed =
          e.data instanceof ArrayBuffer
            ? (msgpackDecode(new Uint8Array(e.data)) as { t: string; d: unknown })
            : (JSON.parse(e.data as string) as { t: string; d: unknown });
        const { t, d } = parsed;
        if (t === "ready") {
          entry.backoffMs = 2000;
          this.updateNode(nodeId, { status: "online", lastError: null }, false);
          this.dispatchEvent("open", d, nodeId);
          return;
        }
        this.dispatchEvent(t, d, nodeId);
      } catch {
        /* ignore malformed ws frame */
      }
    };

    sock.onclose = (ev) => {
      if (entry.ws !== sock) return;
      entry.ws = null;
      if (ev.code === 4001) {
        entry.wantOpen = false;
        this.updateNode(nodeId, { token: null, status: "auth_required", lastError: "Authentication rejected" });
        if (nodeId === this.getActiveNodeId()) {
          this.onActiveUnauthorized?.();
        }
        return;
      }
      this.updateNode(nodeId, { status: entry.wantOpen ? "offline" : "idle" }, false);
      if (entry.wantOpen && this.getNode(nodeId)?.token) {
        const delay = entry.backoffMs;
        entry.backoffMs = Math.min(20_000, Math.round(entry.backoffMs * 1.6));
        entry.timer = window.setTimeout(() => {
          void this.refreshNodeInfo(nodeId).finally(() => this.openSocket(nodeId));
        }, delay);
      }
    };
  }

  private dispatchEvent(type: string, data: unknown, nodeId: string) {
    this.anyHandlers.get(type)?.forEach((h) => h(data, nodeId));
    if (nodeId === this.getActiveNodeId()) {
      this.activeHandlers.get(type)?.forEach((h) => h(data));
    }
  }

  onAny(type: string, handler: AnyEventHandler): () => void {
    if (!this.anyHandlers.has(type)) this.anyHandlers.set(type, new Set());
    this.anyHandlers.get(type)!.add(handler);
    return () => this.anyHandlers.get(type)?.delete(handler);
  }

  onActive(type: string, handler: ActiveEventHandler): () => void {
    if (!this.activeHandlers.has(type)) this.activeHandlers.set(type, new Set());
    this.activeHandlers.get(type)!.add(handler);
    return () => this.activeHandlers.get(type)?.delete(handler);
  }

  sendTo(nodeId: string | null | undefined, type: string, data?: unknown) {
    if (!nodeId) return;
    const entry = this.sockets.get(nodeId);
    const ws = entry?.ws;
    if (ws?.readyState === WebSocket.OPEN) {
      if (entry?.useMsgPack) {
        ws.send(msgpackEncode({ t: type, d: data ?? {} }));
      } else {
        ws.send(JSON.stringify({ t: type, d: data }));
      }
    }
  }

  broadcastOnline(type: string, data?: unknown) {
    for (const [nodeId, entry] of this.sockets.entries()) {
      if (entry.ws?.readyState === WebSocket.OPEN) {
        this.sendTo(nodeId, type, data);
      }
    }
  }

  activeConnectionStatus(): "idle" | "open" | "connecting" {
    const s = this.getActiveNode()?.status;
    if (s === "online") return "open";
    if (s === "connecting" || s === "offline") return "connecting";
    return "idle";
  }

  nodeVersionLabel(node: NodeState): string {
    return node.version ? `v${node.version.replace(/^v/i, "")}` : "version unknown";
  }

  nodeDisplayName(node: NodeState): string {
    return node.customName || node.name || hostLabelOf(node.url);
  }
}

export const nodeManager = new NodeManager();
export const useNodes = () => useSyncExternalStore(nodeManager.subscribe, nodeManager.getSnapshot);

function approvedMirrors(primary: string, info: NodeInfo | null): string[] {
  if (!info?.node_id || !info.community_id || !Array.isArray(info.fallback_urls)) return [];
  return info.fallback_urls.slice(0, 8).filter(value => {
    try {
      const url = new URL(value);
      return value !== primary && url.protocol === "https:" && value === url.origin;
    } catch { return false; }
  });
}
