import { nodeApi } from "./api";
import { nodeManager } from "./nodes";
import { isDesktop } from "./session";

type InstallEvent = Event & { prompt: () => Promise<unknown> };
let installEvent: InstallEvent | null = null;
let registration: Promise<ServiceWorkerRegistration> | undefined;

export function initPwa() {
  if (isDesktop || !window.isSecureContext || !("serviceWorker" in navigator)) return;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installEvent = event as InstallEvent;
  });
  registration = navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready);
  void registration.catch(() => {});
}

export function isInstalled() {
  return window.matchMedia("(display-mode: standalone)").matches
    || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

export async function installWebApp(): Promise<boolean> {
  if (!installEvent) return false;
  const event = installEvent;
  installEvent = null;
  await event.prompt();
  return true;
}

export function supportsPush(nodeId: string | null): boolean {
  const node = nodeId && nodeManager.getNode(nodeId);
  return Boolean(registration && "PushManager" in window && "Notification" in window && node
    && [node.url, ...node.fallbackUrls].some(url => new URL(url).origin === location.origin));
}

function settingKey(nodeId: string, userId: string) {
  return `tiscord.push.${nodeId}.${userId}`;
}

export function pushEnabled(nodeId: string | null, userId: string): boolean {
  return Boolean(nodeId && supportsPush(nodeId) && Notification.permission === "granted"
    && localStorage.getItem(settingKey(nodeId, userId)));
}

export async function enablePush(nodeId: string, userId: string, askPermission = false) {
  if (!supportsPush(nodeId) || !registration) throw new Error("Open this server’s installed web app to enable push.");
  if (askPermission && await Notification.requestPermission() !== "granted") {
    throw new Error("Notification permission was declined.");
  }
  if (Notification.permission !== "granted") throw new Error("Notification permission is required.");
  const { public_key } = await nodeApi<{ public_key: string }>(nodeId, "/me/push/key");
  const key = Uint8Array.from(atob(public_key.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
  const { pushManager } = await registration;
  const stillEnabled = () => nodeManager.getNode(nodeId)?.user?.id === userId
    && (askPermission || pushEnabled(nodeId, userId));
  let subscription = await pushManager.getSubscription();
  if (!stillEnabled()) return;
  const previous = subscription?.options.applicationServerKey;
  if (subscription && previous && !new Uint8Array(previous).every((byte, i) => byte === key[i])) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  if (!stillEnabled()) return;
  await nodeApi(nodeId, "/me/push", "PUT", subscription.toJSON());
  localStorage.setItem(settingKey(nodeId, userId), "1");
}

export async function disablePush(nodeId: string, userId: string) {
  const key = settingKey(nodeId, userId);
  if (!registration || !localStorage.getItem(key)) return;
  localStorage.removeItem(key);
  try {
    const subscription = await (await registration).pushManager.getSubscription();
    if (!subscription) return;
    // Browser revocation also invalidates the endpoint when signing out while offline.
    const results = await Promise.allSettled([
      nodeApi(nodeId, "/me/push", "DELETE", { endpoint: subscription.endpoint }),
      subscription.unsubscribe(),
    ]);
    if (results.every(result => result.status === "rejected")) throw new Error("Could not disable push notifications.");
  } catch (error) {
    if (nodeManager.getNode(nodeId)?.user?.id === userId) localStorage.setItem(key, "1");
    throw error;
  }
}

export interface NotificationLink {
  scope: "dm" | "group" | "channel";
  target: string;
  node: string;
  account: string;
  guild: string | null;
  message: string | null;
  call: string | null;
}

export function parseNotificationLink(url: URL): NotificationLink | null {
  if (url.origin !== location.origin) return null;
  const p = url.searchParams;
  const scope = p.get("notification");
  const target = p.get("target");
  const node = p.get("node");
  const account = p.get("account");
  if ((scope !== "dm" && scope !== "group" && scope !== "channel") || !target || !node || !account) return null;
  return { scope, target, node, account, guild: p.get("guild"), message: p.get("message"), call: p.get("call") };
}
