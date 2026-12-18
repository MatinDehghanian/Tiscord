import { test, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  appType: "custom",
});
after(() => vite.close());

const { parseDeepLinkInvite, validateExternalUrl, openValidatedLink } = await vite.ssrLoadModule("/src/lib/links.ts");

test("D02: parseDeepLinkInvite validates tiscord://join links and rejects malformed ones", () => {
  assert.deepEqual(parseDeepLinkInvite("tiscord://join?code=abc123"), {
    raw: "tiscord://join?code=abc123",
    code: "abc123",
  });
  assert.equal(parseDeepLinkInvite("tiscord://join?code="), null);
  assert.equal(parseDeepLinkInvite("tiscord://join"), null);
  assert.equal(parseDeepLinkInvite("tiscord://other?code=abc123"), null);
  assert.equal(parseDeepLinkInvite("https://example.com/join?code=abc123"), null);
});

test("D06: validateExternalUrl allows http/https and rejects file/javascript/data schemes", () => {
  assert.equal(validateExternalUrl("https://example.com/docs"), "https://example.com/docs");
  assert.equal(validateExternalUrl("http://localhost:8080"), "http://localhost:8080/");
  assert.equal(validateExternalUrl("file:///etc/passwd"), null);
  assert.equal(validateExternalUrl("javascript:alert(1)"), null);
  assert.equal(validateExternalUrl("data:text/html,<h1>x</h1>"), null);
});

test("D06 + D02: openValidatedLink routes tiscord:// invites internally and blocks unsafe schemes", () => {
  const routed = [];
  assert.equal(
    openValidatedLink("tiscord://join?code=xyz789", (url) => routed.push(url)),
    true,
  );
  assert.deepEqual(routed, ["tiscord://join?code=xyz789"]);
  assert.equal(openValidatedLink("javascript:alert(1)"), false);
  assert.equal(openValidatedLink("file:///C:/Windows/win.ini"), false);
});
