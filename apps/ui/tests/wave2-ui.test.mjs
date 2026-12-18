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

const { computeVisibleWindow, preserveAnchorOffset } = await vite.ssrLoadModule("/src/lib/virtualList.ts");
const { enqueueOptimisticSend, markOptimisticFailed, reconcileIncomingMessage } = await vite.ssrLoadModule("/src/lib/optimisticMessages.ts");
const { resolveUnreadBoundary } = await vite.ssrLoadModule("/src/lib/unreadBoundary.ts");
const { saveVoiceNoteMeta, loadVoiceNoteMeta, waveformProgress } = await vite.ssrLoadModule("/src/lib/voiceNote.ts");
const { StreamerModeController } = await vite.ssrLoadModule("/src/lib/streamerMode.ts");
const { PushToMuteController } = await vite.ssrLoadModule("/src/lib/pushToMute.ts");

test("U05: virtualList bounds rendered DOM count and preserves scroll anchor on history load", () => {
  const win = computeVisibleWindow(10_000, 5600, 600, 56, 5);
  assert.ok(win.renderedCount <= 25, "DOM count must stay bounded regardless of 10k history");
  assert.equal(preserveAnchorOffset(120, 2000, 3400), 1520);
});

test("U06: optimistic send/fail/retry reconciles WS receipt without duplicates", () => {
  let list = enqueueOptimisticSend([], "n1", "hello");
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "pending");

  list = markOptimisticFailed(list, "n1", "offline");
  assert.equal(list[0].status, "failed");

  // Retry succeeds via HTTP, then WS echo arrives with same ID -> still 1 message!
  list = reconcileIncomingMessage(list, { id: "srv-1", content: "hello", clientNonce: "n1" });
  list = reconcileIncomingMessage(list, { id: "srv-1", content: "hello" });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "srv-1");
  assert.equal(list[0].status, "confirmed");
});

test("C05: unreadBoundary locates first unread message and flags off-page history fetch", () => {
  const msgs = [
    { id: "m1", created_at: 100 },
    { id: "m2", created_at: 200 },
    { id: "m3", created_at: 300 },
  ];
  assert.deepEqual(resolveUnreadBoundary(msgs, "m1", 100), {
    firstUnreadId: "m2",
    firstUnreadIndex: 1,
    needsHistoryFetch: false,
  });
  assert.equal(resolveUnreadBoundary(msgs, "m0", 50).needsHistoryFetch, true);
});

test("C07: voiceNote persists metadata and syncs waveform progress at 1x, 1.5x, 2x", () => {
  saveVoiceNoteMeta({ id: "vn1", durationSec: 30, peaks: [0.2, 0.8, 0.5] });
  assert.deepEqual(loadVoiceNoteMeta("vn1"), { id: "vn1", durationSec: 30, peaks: [0.2, 0.8, 0.5] });
  assert.equal(waveformProgress(15, 30, 1).remainingWallSec, 15);
  assert.equal(waveformProgress(15, 30, 1.5).remainingWallSec, 10);
  assert.equal(waveformProgress(15, 30, 2).remainingWallSec, 7.5);
});

test("B04: StreamerMode hides invites & mutes alerts during share, restoring prior prefs on exit", () => {
  const sm = new StreamerModeController();
  const prev = { soundsEnabled: true, desktopNotifications: true, hidePreviews: false };
  const active = sm.enter(prev);
  assert.equal(active.soundsEnabled, false);
  assert.equal(active.hidePreviews, true);
  assert.match(sm.maskSensitive("Join tiscord://join?code=secret123"), /hidden in Streamer Mode/);
  assert.deepEqual(sm.exit(), prev);
  assert.equal(sm.isActive(), false);
});

test("V08: PushToMute restores exact prior mic muted state on key release", () => {
  const ptm = new PushToMuteController();
  // Starting unmuted: keydown mutes, keyup restores unmuted.
  assert.deepEqual(ptm.onKeyDown(false), { nextMuted: true, changed: true });
  assert.deepEqual(ptm.onKeyUp(), { nextMuted: false, changed: true });
  // Starting already muted: keydown keeps muted, keyup keeps muted!
  assert.deepEqual(ptm.onKeyDown(true), { nextMuted: true, changed: false });
  assert.deepEqual(ptm.onKeyUp(), { nextMuted: true, changed: false });
});
