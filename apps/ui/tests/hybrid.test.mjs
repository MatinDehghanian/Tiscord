import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

const saved = new Map();
globalThis.localStorage = {
  getItem: key => saved.get(key) ?? null,
  setItem: (key,value) => saved.set(key,value),
  removeItem: key => saved.delete(key),
};
globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
globalThis.location = { origin: "https://primary.test" };
const vite = await createServer({ configFile:false, server:{middlewareMode:true,hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true},appType:"custom" });
after(() => vite.close());
const { validRoute, verifyStatus, Regional, scope } = await vite.ssrLoadModule("/src/lib/hybrid.ts");
const key = await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const encode = data => Buffer.from(data).toString("base64url");
const now = Math.floor(Date.now()/1000);
const route = {primary:"home",community:"community",peer:"edge",endpoint:"wss://regional.test",
  peerKey:encode(await crypto.subtle.exportKey("raw",key.publicKey)), device:"abc",stream:"stream",
  channel:"room",user:"alice",expires:now+3600};
const node = {serverNodeId:"home",user:{id:"alice"},url:location.origin};
const nonce = "n".repeat(32);
async function sign(patch={}) {
  const payload = encode(JSON.stringify({...route,issued:now,until:now+3600,mode:"isolated",nonce,...patch}));
  return {payload, signature:encode(await crypto.subtle.sign("Ed25519",key.privateKey,
    Buffer.from("tiscord-hybrid-status-v1\n"+payload)))};
}

test("only account-bound, pinned WSS origins with valid leases can be used",()=>{
  assert.equal(validRoute(route,node),true);
  for(const override of [{user:"bob"},{primary:"other"},{expires:now-1},{expires:now+90000},
      {endpoint:"ws://regional.test"},{endpoint:"wss://a@x.test"},{endpoint:"wss://x.test/path"}]){
    assert.equal(validRoute({...route,...override},node),false);
  }
  assert.notEqual(scope(node),scope({...node,user:{id:"bob"}}));
  assert.notEqual(scope(node),scope({...node,url:"https://other.test"}));
});

test("signed, fresh status is bound to the peer, community, server and room", async()=>{
  const signed=await sign();
  assert.equal(await verifyStatus(route,nonce,signed),"isolated");
  await assert.rejects(verifyStatus(route,"wrong",signed));
  await assert.rejects(verifyStatus(route,nonce,{...signed,payload:signed.payload+"x"}));
  for (const patch of [{primary:"other"},{community:"wrong"},{peer:"another"},{issued:now-90},{endpoint:"wss://other.test"}])
    await assert.rejects(verifyStatus(route,nonce,await sign(patch)));
  for (const patch of [{until:now-1},{stream:"new"},{channel:"elsewhere"}])
    assert.equal(await verifyStatus(route,nonce,await sign(patch)),"locked");
});

test("a regional host cannot use the client as an arbitrary signing oracle",async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  let signatures=0;
  globalThis.fetch=async (url,options)=>{
    assert.equal(url,"https://regional.test/hybrid/auth");
    assert.equal(options.credentials,"omit");
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.has("authorization"),false);
    return Response.json({challenge:"tiscord-hybrid-login-v1\nhttps://wrong.test\n"+"a".repeat(64)});
  };
  const client=new Regional(route,{publicKey:"public",sign:async()=>{signatures++;}},new AbortController().signal);
  await assert.rejects(client.read(),/Wrong challenge/);
  assert.equal(signatures,0);
});
