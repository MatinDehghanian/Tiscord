import { test, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const storage = () => {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
};
Object.defineProperty(globalThis, "localStorage", { value: storage(), configurable: true });

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  appType: "custom",
});
after(() => vite.close());

const { t, setLocale, getLocale } = await vite.ssrLoadModule("/src/lib/i18n.ts");
const { setDraft, getDraft, setLastGuildChannel, getLastGuildChannel } = await vite.ssrLoadModule("/src/lib/viewState.ts");
const { CallReconnectController } = await vite.ssrLoadModule("/src/lib/callReconnect.ts");
const { validateExternalUrl } = await vite.ssrLoadModule("/src/lib/links.ts");

test("U04: i18n translates FA & EN, interpolates variables, and falls back on missing keys", () => {
  setLocale("fa");
  assert.equal(getLocale(), "fa");
  assert.equal(t("auth.login"), "ورود");
  assert.equal(t("chat.placeholder", { channel: "general" }), "پیام در #general");
  assert.equal(t("nonexistent.key"), "nonexistent.key");

  setLocale("en");
  assert.equal(t("auth.login"), "Sign in");
  assert.equal(t("chat.placeholder", { channel: "general" }), "Message #general");
});

test("U07: persisted drafts and last guild channel are isolated per user account", () => {
  setDraft("user-a", "channel:1", "Alice secret draft");
  setLastGuildChannel("user-a", "guild-1", "chan-99");

  assert.equal(getDraft("user-a", "channel:1"), "Alice secret draft");
  assert.equal(getLastGuildChannel("user-a", "guild-1"), "chan-99");

  // Switching to user-b never exposes user-a's drafts or last channel.
  assert.equal(getDraft("user-b", "channel:1"), "");
  assert.equal(getLastGuildChannel("user-b", "guild-1"), null);
});

test("V02: CallReconnectController bounds retries and stops immediately on manual leave", async () => {
  const attempts = [];
  const states = [];
  const ctrl = new CallReconnectController(3, 15, (s) => states.push(s));

  // Exhausted after maxAttempts = 3 when reconnect fails.
  ctrl.start(async (attempt) => {
    attempts.push(attempt);
    return false;
  });
  await new Promise((r) => setTimeout(r, 180));
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.equal(ctrl.getSnapshot().exhausted, true);
  assert.equal(ctrl.getSnapshot().reconnecting, false);

  // Manual cancel immediately halts further attempts.
  const attempts2 = [];
  ctrl.start(async (attempt) => {
    attempts2.push(attempt);
    return false;
  });
  ctrl.cancel();
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(attempts2, []);
  assert.equal(ctrl.getSnapshot().reconnecting, false);
});

test("C08: Markdown link safety blocks javascript: and file: URIs", () => {
  assert.equal(validateExternalUrl("javascript:alert(1)"), null);
  assert.equal(validateExternalUrl("file:///etc/passwd"), null);
  assert.equal(validateExternalUrl("https://tiscord.dev/docs"), "https://tiscord.dev/docs");
});
