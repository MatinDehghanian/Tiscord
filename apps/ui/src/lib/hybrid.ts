import { nodeManager, type NodeState } from "./nodes";

export type Route = {
  primary: string; community: string; user: string; peer: string; peerKey: string;
  endpoint: string; device: string; stream: string; channel: string; region: string; expires: number;
};
export type HybridMessage = {
  id: string; name: string; text: string; at: number; user: string; base?: number;
  file?: string; status?: "queued" | "conflict" | "denied"; kind?: string;
};
export type Timeline = {
  title: string; stream: string; version: number; messages: HybridMessage[] | null;
  grant: { user: string; key: string; device: string; voice: boolean; files: boolean };
  status: { mode: string; queued: number; failed: number; until: number };
};

const encoder = new TextEncoder();
const encode = (buffer: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const decode = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
const now = () => Math.floor(Date.now() / 1000);
const credentials = new Map<string, Promise<Identity>>();
type Identity = { publicKey: string; sign: (value: string) => Promise<string> };

export function scope(node: NodeState) {
  return JSON.stringify([node.url, node.serverNodeId, node.user?.id]);
}

function result<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function keys(id: string): Promise<Identity> {
  const request = indexedDB.open("tiscord.regional.v1", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("keys");
  const db = await result(request);
  try {
    const read = () => result<CryptoKeyPair | undefined>(db.transaction("keys").objectStore("keys").get(id));
    let pair = await read();
    if (!pair) {
      const fresh = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as CryptoKeyPair;
      // A second tab may have registered the same account while key generation ran.
      await result(db.transaction("keys","readwrite").objectStore("keys").add(fresh, id)).catch(() => {});
      pair = await read();
    }
    if (!pair) throw Error("Device storage unavailable");
    const { publicKey, privateKey } = pair;
    return {
      publicKey: encode(await crypto.subtle.exportKey("raw", publicKey)),
      sign: async (value) => encode(await crypto.subtle.sign("Ed25519", privateKey, encoder.encode(value))),
    };
  } finally { db.close(); }
}

export function identity(node: NodeState) {
  const id = scope(node);
  if (!credentials.has(id)) credentials.set(id, keys(id).catch(error => {
    credentials.delete(id);
    throw error;
  }));
  return credentials.get(id)!;
}

export function validRoute(route: Route | null, node: NodeState): route is Route {
  if (!route || !node.user || !node.serverNodeId || route.user !== node.user.id ||
      route.primary !== node.serverNodeId || !route.community || !route.peer || !route.channel ||
      !route.stream || !route.device || !/^[\w-]{43}$/.test(route.peerKey) ||
      !Number.isInteger(route.expires) || route.expires <= now() || route.expires > now()+86460) return false;
  try {
    const url = new URL(route.endpoint);
    return url.protocol === "wss:" && url.origin === route.endpoint.replace(/\/$/, "");
  } catch { return false; }
}

export function cached(node: NodeState, key: string): Route | null {
  try {
    const item = JSON.parse(localStorage.getItem("tiscord.regional." + scope(node)) || "null");
    return item?.key === key && validRoute(item.route, node) ? item.route : null;
  } catch { return null; }
}

export function saveRoute(node: NodeState, key: string, route: Route | null) {
  const name = "tiscord.regional." + scope(node);
  if (route) localStorage.setItem(name, JSON.stringify({ key, route }));
  else localStorage.removeItem(name);
  window.dispatchEvent(new Event("tiscord-route"));
}

// Primary credentials never enter the regional request path.
export async function discover(node: NodeState, key: string, signal: AbortSignal): Promise<Route | null> {
  const info = await nodeManager.refreshNodeInfo(node.id);
  const current = nodeManager.getNode(node.id);
  if (signal.aborted || current?.token !== node.token || !current || scope(current) !== scope(node)) throw Error("Session changed");
  if (!info) {
    if (current.lastError === "Node identity mismatch") return null;
    throw Error("Unreachable");
  }
  if (info.node_id !== node.serverNodeId || !info.capabilities.includes("hybrid-discovery-v1")) return null;
  const response = await fetch(current.activeUrl + "/api/me/hybrid?key=" + encodeURIComponent(key), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]), cache: "no-store",
    redirect: "error", credentials: "omit", headers: { Authorization: "Bearer " + current.token },
  });
  if (response.status >= 500) throw Error("Unavailable");
  if (!response.ok) return null;
  const route = await response.json() as Route | null;
  return validRoute(route, current) && route.community === info.community_id ? route : null;
}

type Proof = {
  nonce: string; issued: number; mode: string; until: number;
  peer: string; primary: string; community: string; endpoint: string; stream: string; channel: string;
};
export async function verifyStatus(route: Route, nonce: string, signed: { payload: string; signature: string }) {
  const key = await crypto.subtle.importKey("raw", decode(route.peerKey), "Ed25519", false, ["verify"]);
  if (!await crypto.subtle.verify("Ed25519", key, decode(signed.signature),
    encoder.encode("tiscord-hybrid-status-v1\n" + signed.payload))) throw Error("Invalid regional signature");
  const proof: Proof = JSON.parse(new TextDecoder().decode(decode(signed.payload)));
  if (proof.nonce !== nonce || !Number.isInteger(proof.issued) || Math.abs(proof.issued - now()) > 60 ||
      proof.peer !== route.peer || proof.primary !== route.primary || proof.community !== route.community ||
      proof.endpoint !== route.endpoint) throw Error("Unexpected regional identity");
  if (proof.channel !== route.channel || proof.stream !== route.stream ||
      !Number.isInteger(proof.until) || proof.until <= now() || route.expires <= now()) return "locked";
  return proof.mode;
}

export class Regional {
  private token = "";
  private origin: string;
  constructor(readonly route: Route, private device: Identity, private signal: AbortSignal) {
    this.origin = new URL(route.endpoint.replace(/^wss:/, "https:")).origin;
  }

  private async request(path: string, options: RequestInit = {}, authenticated = true) {
    if (now() >= this.route.expires) throw Error("Regional authorization expired");
    const headers = new Headers(options.headers);
    if (authenticated) headers.set("Authorization", "Bearer " + this.token);
    const response = await fetch(this.origin + "/hybrid/" + path, {
      ...options, headers, credentials:"omit", cache:"no-store", redirect:"error", referrerPolicy:"no-referrer",
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(options.body instanceof ArrayBuffer ? 60000 : 8000)]),
    });
    if (response.status === 403) this.token = "";
    if (!response.ok) throw Error("Regional request rejected");
    return response;
  }

  async status() {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const response = await this.request("status?nonce=" + nonce, {}, false);
    return verifyStatus(this.route, nonce, await response.json());
  }

  async read(version?: number): Promise<Timeline> {
    if (!this.token) {
      const auth = async (extra: object) => (await this.request("auth", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ key: this.device.publicKey, ...extra }),
      }, false)).json();
      const { challenge } = await auth({});
      const prefix = "tiscord-hybrid-login-v1\n" + this.origin + "\n";
      if (typeof challenge !== "string" || !challenge.startsWith(prefix) ||
          !/^[a-f0-9]{64}$/.test(challenge.slice(prefix.length))) throw Error("Wrong challenge");
      this.token = (await auth({ challenge, signature: await this.device.sign(challenge) })).token;
    }
    const page: Timeline = await (await this.request("messages?version=" + version)).json();
    if (page.stream !== this.route.stream || page.grant.user !== this.route.user ||
        page.grant.key !== this.device.publicKey || page.grant.device !== this.route.device ||
        page.status.until <= now()) throw Error("Wrong device or room");
    return page;
  }

  async send(id: string, kind: string, content: string, target?: HybridMessage, file?: File) {
    if (file && (!file.size || file.size > 8388608)) throw Error("Choose a file up to 8 MiB.");
    if (encoder.encode(content).length > 4000) throw Error("Message exceeds 4,000 bytes.");
    const body = await file?.arrayBuffer();
    const payload = encode(encoder.encode(JSON.stringify({
      device:this.route.device, stream:this.route.stream, id, kind, content, target:target?.id, base:target?.base,
      issued: now(),
      file: file && body ? { name:file.name, size:file.size, hash:encode(await crypto.subtle.digest("SHA-256", body)) } : undefined,
    })));
    const signature = await this.device.sign("tiscord-hybrid-op-v1\n" + payload);
    await this.request("messages", {method:"POST",body,headers:{"X-Payload":payload,"X-Signature":signature}});
  }

  async download(m: HybridMessage) {
    const data = await (await this.request("files/" + encodeURIComponent(m.id))).blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(data);
    link.download = m.file || "attachment";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async audio() {
    const {url, token} = await (await this.request("voice", {method:"POST"})).json();
    if (url !== this.route.endpoint) throw Error("Unexpected voice host");
    return {url, token};
  }
}
