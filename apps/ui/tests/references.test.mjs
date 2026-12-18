import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location = { origin: "http://localhost" };
globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
const vite = await createServer({
  configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
after(() => vite.close());
const { RichMessage } = await vite.ssrLoadModule("/src/lib/markdown.tsx");
const { MessageReferences } = await vite.ssrLoadModule("/src/components/MessageReferences.tsx");
const { parseInternalLink, profileLink, serverLink } = await vite.ssrLoadModule("/src/lib/internalLinks.ts");
const { findLinks, extractUrls } = await vite.ssrLoadModule("/src/lib/links.ts");
const { nodeManager, inviteLink } = await vite.ssrLoadModule("/src/lib/nodes.ts");
const { InternalLinkCard, LinkDirectory } = await vite.ssrLoadModule("/src/components/InternalLinkCard.tsx");

const people = [{ id: "u1", username: "Alex" }];
const channels = ["tiscord-guide", "عمومی", "same", "same"].map((name, i) => ({ id: "ch" + i, name }));
function render(content, guild = true) {
  return renderToStaticMarkup(h(MessageReferences, {
    people, ...(guild && { channels, guildMembers: people, roles: [{ id: "r1", name: "Gamer" }] }),
  }, h(RichMessage, { content, selfName: "Alex" })));
}
function buttons(html) {
  return [...html.matchAll(/<button[^>]*class="md-mention[^"]*"[^>]*>([^<]+)<\/button>/g)].map(m => m[1]);
}

test("names and explicit IDs resolve to members, roles and channels", () => {
  assert.deepEqual(buttons(render("@alex, <@!u1> @everyone @here **@Gamer** <@&r1> #عمومی، <#ch2>")),
    ["@Alex", "@Alex", "@everyone", "@here", "@Gamer", "@Gamer", "#عمومی", "#same"]);
});
test("only unambiguous channel destinations are interactive, including standalone inline code", () => {
  assert.deepEqual(buttons(render("#same #missing #tiscord-guide. `#tiscord-guide` `#missing`")),
    ["#tiscord-guide", "#tiscord-guide"]);
  assert.deepEqual(buttons(render("https://example.org/#tiscord-guide `echo #tiscord-guide`\n```txt\n#tiscord-guide\n```")), []);
});
test("direct chats resolve participants without linking server references", () => {
  assert.deepEqual(buttons(render("@Alex @everyone @Gamer #tiscord-guide", false)), ["@Alex"]);
});

test("server, channel and message destinations round trip without account or invite information", () => {
  for (const [channel, message] of [[undefined, undefined], ["ch1", undefined], ["ch1", "m2"]]) {
    const href = serverLink("guild1", undefined, channel, message);
    assert.deepEqual(parseInternalLink(href), { nodeUrl: location.origin, guild: "guild1", channel, message });
    assert.deepEqual(extractUrls(`سلام (${href})، ${href}`), [href]);
    assert.doesNotMatch(href, /account|token|invite|ticket/);
  }
  assert.equal(parseInternalLink("https://example.org/?tiscord=g&message=m"), null);
  assert.equal(parseInternalLink("https://example.org/?tiscord=g&channel=..%2Fother"), null);
  assert.equal(parseInternalLink("https://example.org/?channel=somewhere"), null);
  assert.equal(parseInternalLink("https://someone@example.org/?tiscord=g"), null);
});

test("invitations keep their original link but exclude the ticket from preview data", () => {
  for (const href of [inviteLink("abc", undefined, "ch1") + "#ticket=secret",
    "tiscord://join?node=http%3A%2F%2Flocalhost&code=abc&channel=ch1#ticket=secret"]) {
    assert.equal(findLinks(href)[0].href, href);
    assert.match(render(href), /<bdi>Server invite · localhost<\/bdi>/);
    assert.deepEqual(parseInternalLink(href), { nodeUrl: location.origin, invite: "abc", channel: "ch1" });
  }
});

test("local cards only show server and channel names for the matching node", () => {
  const value = {
    guilds: [{ id: "guild1", name: "Squad", _nodeId: nodeManager.getActiveNodeId() }],
    channels: [{ id: "ch1", guild_id: "guild1", name: "general", kind: "text" }],
  };
  const card = url => renderToStaticMarkup(h(LinkDirectory.Provider, { value },
    h(InternalLinkCard, { url, link: parseInternalLink(url), localOnly: true })));
  const href = serverLink("guild1", undefined, "ch1", "msg1");
  assert.match(card(href), /Squad · #general/);
  assert.doesNotMatch(card(href.replace(location.origin, "https://other.example")), /Squad|general/);
});

test("profile links use stable IDs and render a clickable, node-scoped avatar card", () => {
  const url = profileLink("user-42");
  const link = parseInternalLink(url);
  assert.deepEqual(link, { nodeUrl: location.origin, profile: "user-42" });
  assert.deepEqual(extractUrls(`سلام ${url}،`), [url]);
  assert.match(render(url), /<bdi>Profile · localhost<\/bdi>/);
  const profiles = new Map([["user-42", { id: "user-42", username: "Alex", avatar_updated_at: 20, bio: "private bio" }]]);
  const card = href => renderToStaticMarkup(h(LinkDirectory.Provider, { value: { guilds: [], channels: [], profiles } },
    h(InternalLinkCard, { url: href, link: parseInternalLink(href), localOnly: true })));
  const html = card(url);
  assert.ok(html.includes(`href="${url}"`));
  assert.match(html, /@Alex/);
  assert.match(html, /users\/user-42\/avatar\?v=20/);
  assert.doesNotMatch(html, /private bio/);
  assert.doesNotMatch(card(url.replace(location.origin, "https://other.example")), /Alex|avatar\?v=20/);
  profiles.get("user-42").username = "Renamed";
  assert.match(card(url), /@Renamed/);
});

test("reject malformed or ambiguous profile links", () => {
  const url = profileLink("abc");
  for (const suffix of ["&invite=abc", "&tiscord=foo", "&channel=bar", "&message=x", "&tiscord-user=other", "%2Fbad"]) {
    assert.equal(parseInternalLink(url + suffix), null);
  }
  assert.equal(parseInternalLink("https://example.com/?tiscord-user="), null);
});
