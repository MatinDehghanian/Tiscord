// Run from apps/ui with node --test tests/protocol.test.mjs after cargo build -p tiscord-server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer as tcpServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'vite';

const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key,v) => values.set(key,v), removeItem: key => values.delete(key) };
};
const socket = tcpServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const bind = "127.0.0.1:" + socket.address().port;
socket.close();
await once(socket, "close");
const origin = "http://" + bind;
Object.defineProperty(globalThis, "localStorage", { value: storage(), configurable: true });
Object.defineProperty(globalThis, "sessionStorage", { value: storage(), configurable: true });
globalThis.location = { origin };
globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: {noDiscovery: true}, appType: "custom" });
after(() => vite.close());
const { nodeManager: nodes, inviteLink, parseInviteInput } = await vite.ssrLoadModule("/src/lib/nodes.ts");
const { resolveDrop } = await vite.ssrLoadModule("/src/lib/sort.ts");
const { e2eeManager: keys } = await vite.ssrLoadModule("/src/lib/crypto/e2eeManager.ts");
nodes.connectSocket = () => {};
const nid = nodes.getActiveNodeId();
const request = (path, method, body) => nodes.request(nid, path, method, body);

test("invite URLs keep node, destination and optional E2EE ticket", () => {
  const link = inviteLink("abc123", nid, "voice-id");
  assert.deepEqual(parseInviteInput(link + "#ticket=abc%2Bdef"), {
    code: "abc123", nodeUrl: origin, ticket: "abc+def", channelId: "voice-id",
  });
  assert.equal(parseInviteInput(inviteLink("abc123", nid)).channelId, undefined);
  assert.equal(parseInviteInput("abc123@node.example").nodeUrl, "https://node.example");
  assert.equal(parseInviteInput("abc123").code, "abc123");
  assert.equal(parseInviteInput("tiscord://join?node=node.example&code=abc&channel=text").channelId, "text");
});

test("sort destinations respect channel buckets and voice moves", () => {
  const text = {kind: "channel", id: "general", chKind: "text", categoryId: null};
  assert.equal(resolveDrop(text, "channel", "general", true, "text"), null);
  assert.equal(resolveDrop(text, "channel", "lobby", true, "voice"), null);
  assert.equal(resolveDrop(text, "channel", "lobby", true, "voice", true).position, "after");
  assert.equal(resolveDrop(text, "uncat", "voice", false), null);
  assert.equal(resolveDrop(text, "category", "empty", false).position, "inside");
  const member = {kind: "vmember", userId: "user", fromChannelId: "lobby"};
  assert.equal(resolveDrop(member, "channel", "lobby", false, "voice"), null);
  assert.equal(resolveDrop(member, "channel", "general", false, "text"), null);
  assert.equal(resolveDrop(member, "channel", "other", false, "voice").position, "inside");
  for (const kind of ["role", "guild", "category"]) {
    const source = {kind, id: "a"};
    assert.equal(resolveDrop(source, kind, "b", false).position, "before");
    assert.equal(resolveDrop(source, kind, "b", true).position, "after");
    assert.equal(resolveDrop(source, kind, "a", true), null);
  }
});

test("failed writes are not replayed and an unrelated mirror receives no credentials", async () => {
  const original = globalThis.fetch;
  const calls = [];
  nodes.getNode(nid).fallbackUrls = ["https://other.invalid"];
  nodes.getNode(nid).serverNodeId = "pinned";
  nodes.getNode(nid).token = "test-token";
  globalThis.fetch = async (url, opts) => {
    calls.push({url, opts});
    if (url.startsWith(origin)) throw Error("offline");
    return Response.json({node_id: "other"});
  };
  try {
    await assert.rejects(request("/guilds","POST",{}));
    assert.equal(calls.length, 1);
    await assert.rejects(request("/guilds"));
    assert.equal(calls.length, 3);
    assert.equal(calls.at(-1).opts.headers?.authorization, undefined);
    assert.equal(nodes.getNode(nid).serverNodeId, "pinned");
  } finally {
    globalThis.fetch = original;
    nodes.getNode(nid).serverNodeId = null;
    nodes.getNode(nid).token = null;
    nodes.getNode(nid).fallbackUrls = [];
  }
});

test("startup returns the refreshed node while a saved endpoint stalls", async () => {
  const original = globalThis.fetch;
  const before = nodes.getSnapshot();
  const originalNode = before.nodes[0];
  const stalled = { ...originalNode, token: "cached", user: {id:"old"} };
  const host = "https://ready.invalid";
  const ready = { ...originalNode, id:"ready", url:host, activeUrl:host, token:"ready-token" };
  let release;
  const held = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async (url, opts) => {
    if (url.startsWith(origin)) await held;
    if (url.endsWith("/node/info")) return Response.json({node_id:"server", capabilities:[]});
    assert.ok(opts.signal, "authenticated refresh should have a deadline");
    return Response.json({token:"renewed",user:{id:"fresh"}});
  };
  before.nodes.splice(0,1,stalled,ready);
  try {
    assert.equal(await Promise.race([nodes.bootAllAuthenticatedNodes(), sleep(500,"timed out")]),"ready");
    assert.equal(nodes.getNode("ready").user.id,"fresh");
  } finally {
    release();
    await sleep(20);
    nodes.stopHealthLoop();
    nodes.removeNode("ready");
    nodes.setNodeAuth(nid,null,null);
    nodes.getNode(nid).serverNodeId = null;
    globalThis.fetch = original;
  }
});

test("signed device admission, epoch binding, encrypted edits and offline recovery", async t => {
  const dir = await mkdtemp(join(tmpdir(), "tiscord-protocol-"));
  const exe = resolve("../../target/debug/tiscord-server" + (process.platform === "win32" ? ".exe" : ""));
  const child = spawn(exe, [], {cwd: dir, windowsHide:true, stdio: ["ignore","ignore","inherit"], env: {
    ...process.env, TISCORD_BIND: bind, TISCORD_PUBLIC_URL: origin, TISCORD_SEED_DEFAULT_GUILD: "false",
    DATABASE_URL: "sqlite://test.db?mode=rwc", TISCORD_JWT_SECRET: crypto.randomUUID(), TISCORD_UPLOAD_DIR:"uploads",
  }});
  t.after(async () => {
    if (child.exitCode === null && child.pid) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(dir, {recursive:true, force:true});
  });
  await once(child, "spawn");
  for (let i=0; i<100 && !nodes.getNode(nid).serverNodeId; i++) {
    await sleep(50);
    await nodes.refreshNodeInfo(nid);
  }
  assert.ok(nodes.getNode(nid).serverNodeId);
  const realRequest = nodes.request.bind(nodes);
  nodes.request = async (id, path, ...args) => {
    const result = await realRequest(id, path, ...args);
    if (path === "/auth/key/challenge") result.host = "https://wrong.invalid";
    return result;
  };
  await assert.rejects(keys.authenticateNodeWithKey(nid, "alice_crypto"), /challenge does not match/);
  nodes.request = realRequest;
  const alice = await keys.authenticateNodeWithKey(nid, "alice_crypto");
  const a = await keys.ensureIdentity(nid);
  const stored = localStorage.getItem("tiscord.e2ee.identity.v1");
  assert.equal(JSON.parse(stored).deviceId, a.deviceId);
  assert.ok(Buffer.byteLength(stored,"utf16le") < 2560);
  const guild = await request("/guilds","POST",{name:"Crypto test",is_encrypted:true,e2ee_admission_mode:"signed_ticket"});
  const gid = guild.id;
  nodes.setCachedGuilds(nid,[guild]);
  keys.observeGuilds(nid,[guild]);
  const channels = await request("/guilds/"+gid+"/channels");
  const cid = channels.find(ch => ch.kind === "text").id;
  const voice = channels.find(ch => ch.kind === "voice").id;
  await assert.rejects(keys.encryptFileForUpload(new File(["broken"],"photo.jpg",{type:"image/jpeg"})),/metadata/);
  const sync = () => keys.syncGroup(nid,cid,"text",gid);
  const encrypt = text => keys.encryptPayloadForGroup(nid,cid,"text",{v:1,text},gid);
  const decrypt = (m, author = alice.user.id) => keys.decryptMessageContent(nid,cid,m.id,m.content,author,m.sender_device_id,m.e2ee_epoch,"text",gid);
  const url = "/channels/"+cid+"/messages";
  const first = await request(url,"POST",await encrypt("first"));
  assert.equal((await decrypt(first)).payload.text,"first");
  const edited = await request(url+"/"+first.id,"PATCH",await encrypt("other"));
  assert.equal(edited.content.length, first.content.length);
  assert.equal((await decrypt(edited)).payload.text,"other");
  assert.equal((await decrypt(edited,"wrong-user")).ok,false);
  const forged = await encrypt("forged");
  forged.content = JSON.stringify({...JSON.parse(forged.content),sig:"invalid"});
  await assert.rejects(request(url,"POST",forged));
  const login = async account => {
    keys.clearSession(nid);
    nodes.setNodeAuth(nid,account.token,account.user);
    nodes.setCachedGuilds(nid,[guild]);
    await keys.ensureDeviceRegistered(nid);
  };
  const bob = await request("/auth/register","POST",{username:"bob_crypto",password:crypto.randomUUID()});
  await login(bob);
  const b = await keys.ensureIdentity(nid);
  assert.notEqual(a.deviceId,b.deviceId);
  assert.equal(keys.getCachedDecrypted(nid,cid,edited.id),null);
  await request("/guilds/join","POST",{code:guild.invite_code});
  assert.equal((await sync()).pendingAdmission,true);
  await assert.rejects(encrypt("pending"));
  assert.equal(await keys.deriveVoiceKeysForChannel(nid,voice,gid,[bob.user.id]),null);
  await assert.rejects(keys.redeemTicket(nid,gid,"fake"));
  await login(alice);
  nodes.request = async (id,path,...args) => {
    const result = await realRequest(id,path,...args);
    if (path.endsWith("/e2ee/devices")) result.find(d => d.device_id === b.deviceId).identity_sig = "bad";
    return result;
  };
  await assert.rejects(keys.signAdmission(nid,gid,b.deviceId),/Invalid device binding/);
  nodes.request = realRequest;
  const ticket = await keys.signAdmission(nid,gid,b.deviceId);
  await login(bob);
  await keys.redeemTicket(nid,gid,ticket);
  await assert.rejects(keys.redeemTicket(nid,gid,ticket));
  await login(alice);
  const voiceKeys = await keys.deriveVoiceKeysForChannel(nid,voice,gid,[alice.user.id]);
  assert.ok(voiceKeys.keys.has(bob.user.id));
  const next = await request(url,"POST",await encrypt("hello"));
  assert.equal(next.e2ee_epoch,2);
  const stale = await encrypt("stale");
  await login(bob);
  for (const [field, reason] of [["prev_epoch_hash",/epoch chain/], ["signature",/signer/], ["wrapped_secret",/device wrap/]]) {
    nodes.request = async (id,path,...args) => {
      const result = await realRequest(id,path,...args);
      if (path.includes("/state?")) result.commits.at(-1)[field] = "invalid";
      return result;
    };
    await assert.rejects(sync(),reason);
  }
  nodes.request = realRequest;
  assert.equal((await decrypt(next)).payload.text,"hello");
  const receiver = await keys.deriveVoiceKeysForChannel(nid,voice,gid,[bob.user.id]);
  assert.deepEqual(receiver.keys.get(alice.user.id),voiceKeys.keys.get(alice.user.id));
  assert.equal((await decrypt(edited)).ok,false);
  const version = keys.getSnapshot().version;
  await sync();
  assert.equal(keys.getSnapshot().version,version);
  const state = await request("/e2ee/groups/"+cid+"/state?device_id="+b.deviceId);
  assert.ok(state.commits.at(-1).package_id);
  assert.equal(localStorage.getItem("tiscord.prekey."+state.commits.at(-1).package_id),null);
  await request("/e2ee/devices/"+b.deviceId,"DELETE");
  await login(alice);
  await assert.rejects(request(url,"POST",stale));
  assert.equal((await encrypt("after revocation")).e2ee_epoch,3);
  const rotated = await keys.deriveVoiceKeysForChannel(nid,voice,gid,[alice.user.id]);
  assert.equal(rotated.keys.has(bob.user.id),false);
  assert.notDeepEqual(rotated.keys.get(alice.user.id),voiceKeys.keys.get(alice.user.id));
  keys.observeGuilds(nid,[{...guild,is_encrypted:false}]);
  await assert.rejects(encrypt("downgrade"),/downgrade/);
  keys.observeGuilds(nid,[guild]);
  const vault = await keys.exportVault(nid);
  keys.clearSession(nid);
  nodes.setNodeAuth(nid,null,null);
  await keys.importVault(nid,vault,a.recoveryKey);
  const recovered = await keys.authenticateNodeWithKey(nid);
  assert.equal(recovered.user.id,alice.user.id);
  assert.notEqual((await keys.ensureIdentity(nid)).deviceId,a.deviceId);
});

test("mirrors come only from the primary and must match both pinned identities", async () => {
  const original = globalThis.fetch;
  const before = {...nodes.getNode(nid)};
  const calls = [];
  let offline = false;
  const info = {node_id:"node", community_id:"home", capabilities:[],
    fallback_urls:["http://plain.invalid","https://mirror.invalid","https://invalid.test/path"]};
  Object.assign(nodes.getNode(nid), {serverNodeId:null, communityId:undefined, url:origin, activeUrl:origin, fallbackUrls:[]});
  globalThis.fetch = async (url, opts) => {
    calls.push({url, opts});
    if (url.startsWith(origin)) {
      if (offline) throw Error("offline");
      return Response.json(info);
    }
    return Response.json({...info, community_id:"wrong", fallback_urls:["https://other.invalid"]});
  };
  try {
    await nodes.refreshNodeInfo(nid);
    assert.deepEqual(nodes.getNode(nid).fallbackUrls, ["https://mirror.invalid"]);
    nodes.getNode(nid).token = "never-forward";
    offline = true;
    await assert.rejects(request("/guilds"));
    assert.equal(calls.at(-1).url,"https://mirror.invalid/api/node/info");
    assert.equal(calls.at(-1).opts.headers?.authorization,undefined);
    assert.deepEqual(nodes.getNode(nid).fallbackUrls, ["https://mirror.invalid"]);
  } finally {
    globalThis.fetch = original;
    Object.assign(nodes.getNode(nid), before);
  }
});
