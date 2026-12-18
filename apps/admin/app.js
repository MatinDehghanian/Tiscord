const $ = selector => document.querySelector(selector);
const nav = [...document.querySelectorAll("nav a")];
const content = $("#content");
let session, data, expiry, noticeTimer, busy = false, renderSeq = 0;

function formatDetails(raw) {
  try { return JSON.stringify(JSON.parse(raw), null, 2); }
  catch { return String(raw ?? ""); }
}

function notice(text, error = false) {
  const box = $("#notice");
  box.classList.toggle("error", error);
  box.hidden = !text;
  box.textContent = text;
  clearTimeout(noticeTimer);
  if (!error) noticeTimer = setTimeout(() => { box.hidden = true; }, 4000);
}

function reset() {
  clearTimeout(expiry);
  renderSeq++;
  session = data = undefined;
  content.replaceChildren();
  $("#instance").textContent = "";
  $("#panel").hidden = true;
  $("#login").hidden = false;
  $("#password").reset();
  $("#code").reset();
}

async function api(path, method = "GET", payload) {
  const current = session;
  const multipart = payload instanceof FormData;
  const headers = multipart ? {} : { "Content-Type": "application/json" };
  if (path.startsWith("hub/")) headers["x-tiscord-hub"] = data.hub.id;
  if (current) headers.Authorization = "Bearer " + current.token;
  const response = await fetch("/api/admin/" + path, {
    method, headers, body: multipart ? payload : JSON.stringify(payload), cache: "no-store", credentials: "omit", redirect: "error",
  });
  if (current !== session) throw new Error("Session ended");
  if (response.status === 401) {
    reset();
    throw new Error(current ? "Session expired. Sign in again." : "Check the owner credentials or code.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Request failed");
  return result;
}

async function run(action) {
  if (busy) return;
  busy = true;
  notice("");
  document.querySelectorAll("button:enabled").forEach(button => { button.disabled = true; });
  try { await action(); }
  catch (error) { notice(error.message, true); }
  finally {
    busy = false;
    document.querySelectorAll("button:disabled").forEach(button => { button.disabled = false; });
  }
}

async function refresh() {
  data = await api("overview");
  $("#panel").hidden = false;
  $("#login").hidden = true;
  const roleLabel = data.me ? "  /  " + data.me.username + " (" + titleCase(data.me.role) + ")" : "";
  $("#instance").textContent = data.node.name + "  /  v" + data.node.version + roleLabel;
  await render();
}

for (const form of document.querySelectorAll("#login form")) {
  form.onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const input = Object.fromEntries(new FormData(form));
      if (!input.totp) delete input.totp;
      try {
        session = await api("session", "POST", input);
      } catch (error) {
        if (error.message === "totp_required") {
          form.elements.totp?.focus();
          throw new Error("Two-factor authentication is enabled. Enter your 6-digit authenticator code.");
        }
        throw error;
      }
      form.reset();
      expiry = setTimeout(() => { reset(); notice("Session expired. Sign in again.", true); }, 1800000);
      try { await refresh(); } catch (error) { reset(); throw error; }
    });
  };
}
$("#refresh").onclick = () => run(refresh);
$("#logout").onclick = () => run(async () => {
  try { await api("session", "DELETE"); } finally { reset(); }
});

// Render user-controlled labels as text, including guild names and audit records.
function el(tag, text, cls) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (cls) item.className = cls;
  return item;
}

function card(title, hint) {
  const item = el("article");
  item.append(el("h2", title));
  if (hint) item.append(el("p", hint));
  content.append(item);
  return item;
}

function row(parent, title, hint, value) {
  const item = el("div", null, "row");
  const name = el("div");
  name.append(el("strong", title), el("p", hint));
  item.append(name, value);
  parent.append(item);
}

function field(parent, title, key, value, options = {}) {
  const label = el("label", title);
  const input = el("input");
  Object.assign(input, { name: key, value, required: true }, options);
  label.append(input);
  if (input.disabled) label.append(el("small", "Managed by environment"));
  parent.append(label);
}

function check(form, title, name, checked, value = "on") {
  const label = el("label", null, "check");
  const input = el("input");
  Object.assign(input, { type: "checkbox", name, checked, value });
  label.append(input, title);
  form.append(label);
}

function editor(container, path, read, button = "Save changes", method = "PUT") {
  const form = el("form");
  const submit = el("button", button);
  form.onsubmit = event => {
    event.preventDefault();
    const payload = read(new FormData(form));
    if (!payload) return;
    run(async () => {
      await api(path, method, payload);
      await refresh();
      notice("Changes saved");
    });
  };
  container.append(form);
  return { form, submit };
}

function inventory() {
  const list = card("Media backends", "Configured state and reserved rooms. Availability is not a live connectivity test.");
  const rooms = new Map(data.rooms);
  for (const backend of data.backends) {
    const count = rooms.get(backend.id) || 0;
    row(list, backend.id, backend.region || "Local", el("span",
      backend.status + " · " + count + (backend.capacity ? " / " + backend.capacity : "") + " rooms"));
  }
}

function fmtGiB(bytes) {
  if (!bytes) return "0 GiB";
  return (bytes / (1024 ** 3)).toFixed(bytes < 1024 ** 3 ? 2 : 1) + " GiB";
}

function overview() {
  const stats = el("div", null, "stats");
  for (const [label, value] of [["Servers", data.guilds.length], ["Media backends", data.backends.length],
    ["Reserved rooms", data.rooms.reduce((sum, [, count]) => sum + count, 0)],
    ["Alerts", data.alerts?.length ?? 0],
    ["Panel sessions", data.active_sessions ?? 1],
    ["Registration", data.settings.registration_mode === "open" ? "Open" : "Closed"]]) {
    const stat = el("div", null, "stat");
    stat.append(el("small", label), el("strong", value));
    stats.append(stat);
  }
  content.append(stats);
  if (data.alerts?.length) {
    const alertCard = card("Active alerts", "Live warnings from host heartbeats, regional traffic budgets, and open maintenance jobs.");
    for (const a of data.alerts) {
      row(alertCard, a.target, a.detail, el("span", a.severity.toUpperCase(), "pill warn"));
    }
  }
  const hub = card("Primary hub & installation");
  row(hub, data.settings.primary_guild_name || "No hub selected", data.settings.auto_join_primary ? "Auto-join enabled" : "Auto-join disabled", el("span", data.roles.length + " roles"));
  row(hub, "Installation owner", data.owner_username || data.settings.instance_owner_id || "Unassigned", el("span", data.role));
  if (data.me) row(hub, "Signed in as " + data.me.username, "Panel role: " + titleCase(data.me.role), el("span", data.me.totp_enabled ? "2FA enabled" : "2FA off", "pill " + (data.me.totp_enabled ? "ok" : "warn")));
  inventory();
  historyList(3);
}

const limits = [
  ["Channels per server", "max_channels_per_guild", 5, 200],
  ["Categories per server", "max_categories_per_guild", 2, 50],
  ["Roles per server", "max_roles_per_guild", 5, 100],
  ["Members per server", "max_members_per_guild", 10, 10000],
  ["File size (MB)", "max_upload_mb", 1, 50],
];

function policy() {
  const current = data.settings;
  const isOwner = data.me?.role === "owner";
  const canEditPolicy = isOwner || data.me?.role === "policy_admin";
  const panel = card("Membership", canEditPolicy
    ? "The primary hub determines creation quotas. Changing it keeps the installation owner and host."
    : "Read-only view. Editing instance policy requires Installation Owner or Policy Admin role.");
  const { form, submit } = editor(panel, "policy", values => {
    const hub = values.get("primary_guild_id");
    const patch = {};
    if (hub && hub !== current.primary_guild_id) {
      if (!confirm("Change the primary hub? Membership and server creation quotas will use the new hub.")) return;
      patch.primary_guild_id = hub;
    }
    const registration = values.has("registration") ? "open" : "closed";
    if (registration !== current.registration_mode) patch.registration_mode = registration;
    if (values.has("join") !== current.auto_join_primary) patch.auto_join_primary = values.has("join");
    for (const [,name] of limits) if (+values.get(name) !== current[name]) patch[name] = +values.get(name);
    return Object.keys(patch).length ? patch : null;
  });
  const label = el("label", "Primary hub");
  const select = el("select");
  select.name = "primary_guild_id";
  if (!current.primary_guild_id) select.add(new Option("No hub selected", ""));
  for (const [id, name] of data.guilds) select.add(new Option(name + " · " + id.slice(0, 8), id));
  select.value = current.primary_guild_id || "";
  select.disabled = !isOwner || data.locked.primary_guild_id || !data.guilds.length;
  label.append(select);
  label.append(el("small", "Source: " + (data.sources?.primary_guild_id || (data.locked.primary_guild_id ? "env:TISCORD_PRIMARY_GUILD" : "database")) + (!isOwner ? " (Owner only)" : "")));
  const fieldsBox = el("div", null, "fields");
  fieldsBox.append(label);
  form.append(fieldsBox);
  check(form, "Allow new account registrations", "registration", current.registration_mode === "open");
  check(form, "Automatically join new accounts to the primary hub", "join", current.auto_join_primary);
  form.append(el("h2", "Limits"));
  if (data.api_max_upload_mb) {
    form.append(el("p", "Effective API & upload ceiling: " + data.api_max_upload_mb + " MB. Lowering limits never deletes existing servers, channels, roles, or members."));
  }
  const grid = el("div", null, "fields");
  for (const [title, name, min, max] of limits) field(grid, title, name, current[name], { type: "number", min, max, disabled: !canEditPolicy });
  form.append(grid);
  if (!canEditPolicy) {
    for (const inp of form.querySelectorAll("input, select")) inp.disabled = true;
  } else {
    const previewBox = el("div");
    const actionsBar = el("div", null, "actions");
    const previewBtn = el("button", "Preview impact", "secondary");
    previewBtn.type = "button";
    previewBtn.onclick = () => run(async () => {
      const v = new FormData(form);
      const body = {
        primary_guild_id: v.get("primary_guild_id") || null,
        max_channels_per_guild: +v.get("max_channels_per_guild"),
        max_categories_per_guild: +v.get("max_categories_per_guild"),
        max_roles_per_guild: +v.get("max_roles_per_guild"),
        max_members_per_guild: +v.get("max_members_per_guild"),
      };
      const res = await api("policy/preview", "POST", body);
      previewBox.replaceChildren();
      const box = el("div", null, "preview");
      box.append(el("strong", "Impact preview (no changes applied yet)"));
      const ex = res.exceeding;
      box.append(el("p", "Existing servers above proposed limits — channels: " + ex.channels + ", categories: " + ex.categories + ", roles: " + ex.roles + ", members: " + ex.members + ". Existing data is kept."));
      if (res.hub_change) {
        const h = res.hub_change;
        box.append(el("p", "Switching primary hub to " + h.new_hub_name + " changes server-creation quotas for " + h.changed_users + " of " + h.total_users + " accounts (" + h.gained_creation + " gain creation, " + h.lost_creation + " lose creation)."));
      } else {
        box.append(el("p", "Primary hub unchanged."));
      }
      previewBox.append(box);
    });
    actionsBar.append(previewBtn, submit);
    form.append(previewBox, actionsBar);
  }

  const ownerLockedNote = data.locked?.instance_owner_id ? " Managed by TISCORD_INSTANCE_OWNER." : "";
  const ownerCard = card("Installation ownership", "Current installation owner: " + (data.owner_username || current.instance_owner_id || "Unassigned") + ". Independent of Primary Hub ownership. Transferring signs out all active panel sessions." + ownerLockedNote);
  if (isOwner && !data.locked?.instance_owner_id) {
    const transferBox = fold(ownerCard, "Transfer installation ownership");
    const lookupRow = el("form", null, "toolbar");
    const search = el("input");
    search.placeholder = "Filter user by username";
    const findBtn = el("button", "Find users", "secondary");
    const formHost = el("div");
    const loadCandidates = async (q = "") => {
      const { users } = await api("users/quota?q=" + enc(q));
      if (!transferBox.isConnected) return;
      formHost.replaceChildren();
      const choicesList = users.filter(u => u.id !== current.instance_owner_id).map(u => [u.id, u.username + " · " + u.id.slice(0, 8)]);
      if (!choicesList.length) {
        formHost.append(el("p", "No other non-bot accounts matched."));
        return;
      }
      fields(formHost, { target_user_id: [choicesList[0][0], choicesList, "New installation owner"], reason: "", password: "" }, "Transfer installation owner", async v => {
        if (!confirm("Transfer installation ownership to this account? You will be signed out immediately.")) return;
        await api("instance-owner", "POST", v);
        reset();
        notice("Installation ownership transferred. Sign in as the new owner.");
      });
    };
    lookupRow.onsubmit = e => { e.preventDefault(); run(() => loadCandidates(search.value)); };
    transferBox.ontoggle = () => { if (transferBox.open && !formHost.childElementCount) run(() => loadCandidates("")); };
    lookupRow.append(search, findBtn);
    transferBox.append(lookupRow, formHost);
  }
}

function roles() {
  const canEditRoles = data.me?.role === "owner" || data.me?.role === "policy_admin";
  const panel = card(data.settings.primary_guild_name || "No hub selected", canEditRoles
    ? "Servers a member can own. Use 0 to block creation or −1 for unlimited. The highest allowance across roles applies."
    : "Read-only view of Primary Hub role quotas. Editing requires Installation Owner or Policy Admin role.");
  for (const [id, name, value] of data.roles) {
    if (!canEditRoles) {
      row(panel, name, id.slice(0, 8), el("span", value < 0 ? "Unlimited" : String(value), "pill"));
      continue;
    }
    const holder = el("div");
    const { form, submit } = editor(holder, "roles/" + encodeURIComponent(id) + "/quota", v => ({ max_owned_servers: +v.get("quota") }), "Save");
    form.className = "actions";
    field(form, "", "quota", value, { type: "number", min: -1, max: 100, ariaLabel: name + " quota" });
    form.append(submit);
    row(panel, name, id.slice(0, 8), holder);
  }
  const diag = card("Support · Why can't a user create a server?", "Inspect any account's effective Hub membership, role quotas, owned servers, and admin exceptions without signing into their account.");
  const bar = el("form", null, "toolbar");
  const qInput = el("input");
  qInput.placeholder = "Username or user ID (leave empty to list)";
  qInput.setAttribute("aria-label", "Search account for quota check");
  const qBtn = el("button", "Check quota");
  const out = el("div");
  const queryQuota = async () => {
    const { users } = await api("users/quota?q=" + enc(qInput.value));
    if (!diag.isConnected) return;
    out.replaceChildren();
    if (!users.length) { out.append(el("p", "No matching accounts.")); return; }
    for (const u of users) {
      const roleSummary = u.hub_roles.length ? u.hub_roles.map(([n, q]) => n + " (" + (q < 0 ? "∞" : q) + ")").join(", ") : "None";
      const hint = (u.primary_guild_name ? "Hub: " + u.primary_guild_name + " · " + (u.is_hub_member ? "Member" : "Not a member") : "No Hub")
        + " · Roles: " + roleSummary + " · Owned: " + u.owned_servers_count + " / " + (u.max_owned_servers < 0 ? "∞" : u.max_owned_servers);
      row(out, u.username, hint + " — " + u.reason, el("span", u.can_create_servers ? "Can create" : "Blocked", "pill " + (u.can_create_servers ? "ok" : "warn")));
    }
  };
  bar.onsubmit = e => { e.preventDefault(); run(queryQuota); };
  bar.append(qInput, qBtn);
  diag.append(bar, out);
}

async function nodes() {
  const isOwner = data.me?.role === "owner";
  const canRoute = isOwner || data.me?.role === "operator";
  const panel = card("API node", data.role + " · " + data.node.node_id);
  const { form, submit } = editor(panel, "node", values => {
    const changed = [...values].filter(([key, value]) => value !== data.node[key]);
    return changed.length ? Object.fromEntries(changed) : null;
  }, "Save identity", "PATCH");
  const grid = el("div", null, "fields");
  for (const [key, title] of [["name","Display name"], ["region","Region"], ["country_code","Country code"]]) {
    field(grid, title, key, data.node[key], { maxLength: key === "country_code" ? 2 : 64,
      required: key === "name", disabled: !isOwner || data.locked[key], pattern: key === "country_code" ? "[a-zA-Z]{2}" : ".*" });
    const src = data.sources?.[key];
    if (src && !data.locked[key]) grid.lastChild.append(el("small", "Source: " + src));
  }
  form.append(grid);
  if (isOwner && grid.querySelector("input:enabled")) form.append(submit);
  const mirrors = card("Fallback connections", "One HTTPS origin per line. Only list trusted mirrors of this installation. Saving an empty list disables fallback.");
  if (isOwner) {
    const edit = editor(mirrors, "node", v => ({fallback_urls: lines(v.get("urls"))}), "Save connections", "PATCH");
    const area = el("textarea");
    area.name = "urls";
    area.placeholder = "https://mirror.example.org";
    area.setAttribute("aria-label", "HTTPS mirrors");
    area.value = data.node.fallback_urls.join("\n");
    edit.form.append(area, edit.submit);
  } else {
    mirrors.append(el("pre", data.node.fallback_urls.length ? data.node.fallback_urls.join("\n") : "None configured"));
  }
  inventory();

  const previewCard = card("Route preview · Where does the next call go?", "Inspect active room placement separately from where the next call will route, including media limits and maintenance drains.");
  if (data.voice_channels?.length) {
    const picker = choices(previewCard, "Voice channel", "channel", data.voice_channels.map(([id, g, n]) => [id, g + " / " + n]), data.voice_channels[0][0]);
    const previewOut = el("div");
    const inspectChannel = async () => {
      const info = await api("channels/" + enc(picker.value) + "/route-preview");
      if (!previewCard.isConnected) return;
      previewOut.replaceChildren();
      const summary = el("div", null, "preview");
      summary.append(
        el("strong", info.active_room ? "Active room: " + info.active_room.backend_id + " (" + info.active_room.room_name + ")" : "Active room: None"),
        el("p", "Next call default: " + (info.next_default || "Unavailable") + " · Region picker: " + (info.shows_picker ? "Shown to users" : "Skipped (single destination)")),
      );
      previewOut.append(summary);
      for (const d of info.destinations) {
        const cap = d.capacity != null ? d.rooms + " / " + d.capacity + " rooms" : d.rooms + " rooms";
        row(previewOut, d.id + " · " + d.region, d.media_policy + " · " + d.status + " · " + cap + " — " + d.reason,
          el("span", d.selectable_next ? "Selectable" : "Unavailable", "pill " + (d.selectable_next ? "ok" : "warn")));
      }
    };
    picker.onchange = () => run(inspectChannel);
    previewCard.append(previewOut);
    await inspectChannel();
  } else {
    previewCard.append(el("p", "No voice channels exist yet."));
  }

  const routes = card("Voice routing", data.routes.length ? "The primary remains available. Regional rooms allow microphones only. Changes apply to the next call." : "No channels have regional destinations in the media registry.");
  for (const route of data.routes) {
    if (!canRoute) {
      row(routes, route.guild + " / " + route.name, "Candidates: " + route.candidates.join(", "),
        el("span", route.allowed.length ? route.allowed.join(", ") : "Primary only", "pill"));
      continue;
    }
    const { form, submit } = editor(routes, "channels/" + encodeURIComponent(route.id) + "/regions",
      v => ({voice_backends: v.getAll("backend")}), "Save routing");
    form.append(el("h3", route.guild + " / " + route.name));
    for (const id of route.candidates) check(form, id, "backend", route.allowed.includes(id), id);
    if (route.allowed.some(id => !route.candidates.includes(id))) form.append(el("p","Saving will remove destinations missing from the registry."));
    form.append(submit);
  }

  const hybridCard = card("Hybrid outage rooms & device grants", "Each regional backend supports one plaintext text channel, one optional voice channel, and up to 32 browser device keys. Leases last up to 24 hours.");
  const hy = await api("hybrid");
  if (!hybridCard.isConnected) return;
  if (!hy.authority_enabled) {
    hybridCard.append(el("p", "Peer authority is not configured on this server (TISCORD_PEER_KEY_FILE)."));
  }
  if (hy.rooms.length) {
    for (const r of hy.rooms) {
      row(hybridCard, r.backend + " · " + r.guild_name + " / #" + r.channel_name,
        "Stream head " + r.head + (r.voice_name ? " · Voice: " + r.voice_name : " · No regional voice"),
        el("span", r.device_count + " / " + r.max_devices + " devices", "pill"));
    }
  } else {
    hybridCard.append(el("p", "No hybrid outage rooms configured yet."));
  }
  const activePeers = hy.peers.filter(p => !p.revoked);
  if (isOwner && activePeers.length && hy.text_channels.length) {
    const grantBox = fold(hybridCard, "Grant regional device access");
    fields(grantBox, {
      backend: [activePeers[0].backend, activePeers.map(p => [p.backend, p.backend + " · " + p.endpoint]), "Regional peer"],
      channel_id: [hy.text_channels[0][0], hy.text_channels.map(([id, , g, n]) => [id, g + " / #" + n]), "Plaintext text channel"],
      voice_channel_id: ["", [["", "None"], ...hy.voice_channels.map(([id, , g, n]) => [id, g + " / " + n])], "Optional voice channel"],
      user_id: "",
      public_key: "",
      password: "",
    }, "Grant device", async v => {
      if (!confirm("Grant regional outage access to this device?")) return;
      await api("hybrid/devices", "POST", { ...v, voice_channel_id: v.voice_channel_id || null });
      await refresh();
      notice("Regional device granted");
    });
  }
  if (hy.devices.length) {
    const devCard = card("Authorized Hybrid devices", "Revoking removes the device immediately on Primary. If the regional host is offline, existing leases can remain valid up to 24 hours.");
    for (const d of hy.devices) {
      if (isOwner) {
        const item = fold(devCard, d.username + " · " + d.backend + " · " + (d.session_valid ? "Valid" : "Session expired"));
        item.append(el("pre", "Device ID   " + d.id + "\nPublic key  " + d.public_key));
        fields(item, { reason: "", password: "" }, "Revoke device", async v => {
          if (!confirm("Revoke regional access for " + d.username + "?")) return;
          const res = await api("hybrid/devices/" + enc(d.id) + "/revoke", "POST", v);
          await refresh();
          notice(res.note || "Device revoked");
        });
      } else {
        row(devCard, d.username + " · " + d.backend, "Device " + d.id, el("span", d.session_valid ? "Valid" : "Session expired", "pill"));
      }
    }
  }
}

async function historyList(limit = 50) {
  if (limit === 50) {
    const sessCard = card("Active panel sessions", "In-memory owner sessions expire after 30 minutes or on API restart.");
    const { sessions } = await api("sessions");
    if (!sessCard.isConnected) return;
    for (const s of sessions) {
      row(sessCard, (s.username ? s.username + " · " : "") + "Session " + s.id,
        "Started " + new Date(s.created * 1000).toLocaleString() + " · Expires " + new Date(s.expires * 1000).toLocaleString(),
        el("span", s.current ? "Current" : "Active", "pill " + (s.current ? "ok" : "")));
    }
    if (sessions.some(s => !s.current)) {
      action(sessCard, "Sign out other sessions", async () => {
        const res = await api("sessions", "DELETE");
        await refresh();
        notice("Signed out " + res.revoked + " other session(s)");
      }, true);
    }
    const list = card("Activity & audit log", "Search up to 200 recorded administrative changes.");
    const bar = el("form", null, "toolbar");
    const qInput = el("input");
    qInput.placeholder = "Search actor, action, target, or details";
    const actionSel = el("select");
    actionSel.add(new Option("All actions", ""));
    const btn = el("button", "Search");
    const rowsBox = el("div");
    const renderEvents = events => {
      rowsBox.replaceChildren();
      if (!events.length) { rowsBox.append(el("p", "No matching events.")); return; }
      for (const [at, actor, act, target, details] of events) {
        const item = el("details");
        item.append(el("summary", act), el("small", target), el("pre", formatDetails(details)));
        row(rowsBox, actor, new Date(at * 1000).toLocaleString(), item);
      }
    };
    const loadEvents = async () => {
      const res = await api("events?q=" + enc(qInput.value) + "&action=" + enc(actionSel.value));
      if (!list.isConnected) return;
      const cur = actionSel.value;
      if (actionSel.options.length <= 1) {
        for (const act of res.actions) actionSel.add(new Option(act, act));
        actionSel.value = cur;
      }
      renderEvents(res.events);
    };
    bar.onsubmit = e => { e.preventDefault(); run(loadEvents); };
    actionSel.onchange = () => run(loadEvents);
    bar.append(qInput, actionSel, btn);
    list.append(bar, rowsBox);
    await loadEvents();
    return;
  }
  const list = card("Recent changes", data.events.length ? "Select an event to inspect the saved values." : "No changes recorded yet.");
  for (const [at, actor, action, target, details] of data.events.slice(0,limit)) {
    const item = el("details");
    item.append(el("summary", action), el("small", target), el("pre", formatDetails(details)));
    row(list, actor, new Date(at * 1000).toLocaleString(), item);
  }
}

async function render() {
  if (!data) return;
  const seq = ++renderSeq;
  const current = nav.find(a => a.hash === location.hash) || nav[0];
  for (const a of nav) {
    if (a === current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  $("#title").textContent = current.textContent;
  content.replaceChildren();
  const views = {overview, policy, hub, roles, nodes, updates, recovery: () => recovery(seq), access, history: () => historyList(50)};
  try {
    await views[current.hash.slice(1)]();
  } catch (e) {
    if (seq === renderSeq && session) notice(e.message, true);
  }
}

async function recovery(seq) {
  const isOwner = data.me?.role === "owner";
  const canRecord = isOwner || data.me?.role === "operator";
  const [budgetsRes, recRes, hostsRes] = await Promise.all([api("budgets"), api("recovery"), api("hosts")]);
  if (seq !== renderSeq || !session) return;

  const budgetCard = card("Regional traffic budgets & estimates (" + budgetsRes.period_month + ")", budgetsRes.note);
  if (!budgetsRes.budgets.length) {
    budgetCard.append(el("p", "No regional media backends configured in the media registry."));
  }
  for (const b of budgetsRes.budgets) {
    const summary = b.monthly_limit_gb > 0
      ? b.estimated_gb + " / " + b.monthly_limit_gb + " GB (" + b.percent_used + "%) · warn " + b.warn_pct + "% · hard " + b.hard_pct + "% · " + (b.auto_block ? "Auto-block ON" : "Warn only")
      : b.estimated_gb + " GB estimated this month · No limit set";
    const pillClass = b.percent_used != null && b.percent_used >= b.warn_pct ? "pill warn" : "pill ok";
    const pillText = b.percent_used != null ? b.percent_used + "%" : "Unlimited";
    row(budgetCard, b.backend + (b.region ? " · " + b.region : ""), summary, el("span", pillText, pillClass));
    if (isOwner) {
      const editBox = fold(budgetCard, "Configure budget · " + b.backend);
      fields(editBox, {
        monthly_limit_gb: b.monthly_limit_gb,
        warn_pct: b.warn_pct,
        hard_pct: b.hard_pct,
        auto_block: b.auto_block,
      }, "Save budget", async v => {
        await api("budgets/" + enc(b.backend), "PUT", v);
        await refresh();
        notice("Regional budget saved");
      });
    }
  }

  const recCard = card("Backup & restore confidence", "Track both backups and verified test-host restore drills. Note: CLI full backups temporarily stop the API during capture.");
  const fmtCheck = (label, item) => {
    if (!item) {
      row(recCard, label, "None recorded yet.", el("span", "Missing", "pill warn"));
      return;
    }
    row(recCard, label,
      new Date(item.created_at * 1000).toLocaleString() + " · " + item.target_location + " · " + item.duration_secs + "s · files " + (item.verified_files ? "verified" : "unverified") + " · by " + item.recorded_by,
      el("span", item.ok ? "Verified" : "Failed", "pill " + (item.ok ? "ok" : "warn")));
  };
  fmtCheck("Latest successful backup", recRes.last_backup);
  fmtCheck("Latest test-host restore drill", recRes.last_restore_test);

  if (canRecord) {
    const recBox = fold(recCard, "Record backup or restore drill");
    const hostOpts = [["", "Primary / Unspecified"], ...hostsRes.hosts.map(h => [h.id, h.name + " (" + h.role + ")"])];
    fields(recBox, {
      kind: ["restore_test", [["restore_test", "Restore test on test host"], ["backup", "Backup"]]],
      host_id: ["", hostOpts, "Host"],
      target_location: "",
      duration_secs: 0,
      verified_files: true,
      ok: true,
      notes: "",
    }, "Save check", async v => {
      await api("recovery", "POST", { ...v, host_id: v.host_id || null });
      await refresh();
      notice("Recovery check recorded");
    });
  }

  const repHosts = hostsRes.hosts.filter(h => h.role === "replica" || h.role === "hybrid");
  if (repHosts.length) {
    const repCard = card("Replica & Hybrid live readiness", "Latest telemetry reported by enrolled hosts.");
    for (const h of repHosts) {
      const tel = h.telemetry || {};
      const sample = h.telemetry_at ? new Date(h.telemetry_at * 1000).toLocaleString() : "No sample yet";
      if (h.role === "replica" && tel.replica) {
        const r = tel.replica;
        const files = r.files_checked_at ? new Date(r.files_checked_at * 1000).toLocaleString() : "Unknown";
        row(repCard, h.name + " · Replica", "Mode: " + r.mode + " · Epoch: " + r.epoch + " · DB age: " + (r.db_age_secs ?? "?") + "s · Files checked: " + files + " · Sample: " + sample,
          el("span", r.mode, "pill"));
      } else if (h.role === "hybrid" && tel.hybrid) {
        const hy = tel.hybrid;
        row(repCard, h.name + " · Hybrid", "Mode: " + hy.mode + " · Control: " + hy.control + " · Queued: " + hy.queued + " · Failed: " + hy.failed + " · Failures: " + hy.failures + " · Sample: " + sample,
          el("span", hy.mode, "pill " + (hy.mode === "connected" && !hy.failed ? "ok" : "warn")));
      } else {
        row(repCard, h.name + " · " + titleCase(h.role), "Sample: " + sample, el("span", "No telemetry", "pill"));
      }
    }
  }

  if (recRes.checks.length) {
    const hist = card("Recovery check history", "Last 30 recorded backups and restore drills.");
    for (const c of recRes.checks) {
      row(hist, titleCase(c.kind) + " · " + c.target_location,
        new Date(c.created_at * 1000).toLocaleString() + " · " + c.duration_secs + "s · " + c.recorded_by + (c.notes ? " — " + c.notes : ""),
        el("span", c.ok ? (c.verified_files ? "OK + Files" : "OK") : "Failed", "pill " + (c.ok ? "ok" : "warn")));
    }
  }
}

async function access() {
  const twofaCard = card("Two-factor authentication (TOTP)", "Protect your panel sign-in with an authenticator app. Installation owners can always recover via a host console code.");
  const status = await api("2fa");
  if (!twofaCard.isConnected) return;
  row(twofaCard, "Status", status.enabled ? "Authenticator code required on every password sign-in." : "Not enabled for this panel account.",
    el("span", status.enabled ? "Enabled" : "Off", "pill " + (status.enabled ? "ok" : "warn")));
  if (!status.enabled) {
    const setupArea = el("div");
    action(twofaCard, "Set up authenticator (TOTP)", async () => {
      const secret = await api("2fa/setup", "POST", {});
      if (!twofaCard.isConnected) return;
      setupArea.replaceChildren();
      const box = el("div", null, "preview");
      box.append(
        el("strong", "Add this key to your authenticator app, then verify a 6-digit code below."),
        el("pre", "Secret       " + secret.secret_base32 + "\notpauth URI  " + secret.otpauth_uri),
      );
      fields(box, { code: "", password: "" }, "Verify & enable 2FA", async v => {
        await api("2fa/enable", "POST", v);
        await refresh();
        notice("Two-factor authentication enabled");
      });
      setupArea.append(box);
    });
    twofaCard.append(setupArea);
  } else {
    const disableBox = fold(twofaCard, "Disable 2FA");
    fields(disableBox, { code: "", password: "" }, "Disable two-factor authentication", async v => {
      if (!confirm("Disable 2FA on your panel account?")) return;
      await api("2fa/disable", "POST", v);
      await refresh();
      notice("Two-factor authentication disabled");
    });
  }

  const rosterCard = card("Panel administrators", "Roles are independent of Primary Hub permissions. Policy Admin manages Hub & policy; Operator manages voice routing & assigned hosts; Auditor is read-only.");
  const roster = await api("members");
  if (!rosterCard.isConnected) return;
  if (roster.owner) {
    row(rosterCard, roster.owner.username, "Installation owner · Full access (cannot be revoked without transferring ownership)",
      el("span", roster.owner.totp_enabled ? "Owner · 2FA" : "Owner", "pill ok"));
  }
  const hostMap = new Map(roster.hosts.map(([id, name]) => [id, name]));
  const isOwner = data.me?.role === "owner";
  for (const m of roster.members) {
    const scope = m.role === "operator"
      ? (m.allowed_hosts.length ? " · Hosts: " + m.allowed_hosts.map(id => hostMap.get(id) || id.slice(0, 8)).join(", ") : " · All hosts")
      : "";
    const detail = titleCase(m.role) + scope + " · Granted by " + m.granted_by;
    if (isOwner) {
      const box = fold(rosterCard, m.username + " · " + titleCase(m.role) + (m.totp_enabled ? " · 2FA" : ""));
      box.append(el("p", detail));
      fields(box, { reason: "", password: "" }, "Revoke panel access", async v => {
        if (!confirm("Revoke panel access for " + m.username + "?")) return;
        await api("members/" + enc(m.user_id) + "/revoke", "POST", v);
        await refresh();
        notice("Panel access revoked");
      });
      if (m.totp_enabled) {
        fields(fold(box, "Reset member 2FA"), { reason: "", password: "" }, "Reset 2FA", async v => {
          if (!confirm("Reset 2FA for " + m.username + "?")) return;
          await api("members/" + enc(m.user_id) + "/reset-2fa", "POST", v);
          await refresh();
          notice("Member 2FA reset");
        });
      }
    } else {
      row(rosterCard, m.username, detail, el("span", m.totp_enabled ? "2FA" : titleCase(m.role), "pill"));
    }
  }
  if (isOwner) {
    const grantBox = fold(rosterCard, "Grant or update panel administrator");
    const bar = el("form", null, "toolbar");
    const search = el("input");
    search.placeholder = "Filter user by username";
    const findBtn = el("button", "Find users", "secondary");
    const hostForm = el("div");
    const loadUsers = async (q = "") => {
      const { users } = await api("users/quota?q=" + enc(q));
      if (!grantBox.isConnected) return;
      hostForm.replaceChildren();
      const choicesList = users.filter(u => u.id !== roster.owner?.user_id).map(u => [u.id, u.username + " · " + u.id.slice(0, 8)]);
      if (!choicesList.length) { hostForm.append(el("p", "No eligible non-bot accounts found.")); return; }
      const roleChoices = [["policy_admin", "Policy admin"], ["operator", "Operator"], ["auditor", "Auditor"]];
      const hostChoices = roster.hosts.map(([id, name, role]) => [id, name + " (" + role + ")"]);
      const spec = {
        user_id: [choicesList[0][0], choicesList, "Account"],
        role: ["auditor", roleChoices, "Panel role"],
        ...(hostChoices.length ? { allowed_hosts: [[], hostChoices, "Allowed hosts (Operator only; empty = all)"] } : {}),
        reason: "",
        password: "",
      };
      fields(hostForm, spec, "Save panel role", async v => {
        if (!confirm("Grant " + v.role + " access to this account?")) return;
        await api("members", "POST", { ...v, allowed_hosts: v.allowed_hosts || [] });
        await refresh();
        notice("Panel administrator saved");
      });
    };
    bar.onsubmit = e => { e.preventDefault(); run(() => loadUsers(search.value)); };
    grantBox.ontoggle = () => { if (grantBox.open && !hostForm.childElementCount) run(() => loadUsers("")); };
    bar.append(search, findBtn);
    grantBox.append(bar, hostForm);
  }
}
window.addEventListener("hashchange", () => { void render(); });
window.addEventListener("pagehide", reset);

const enc = encodeURIComponent;
const lines = text => text.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
const titleCase = key => key[0].toUpperCase() + key.slice(1).replaceAll("_", " ");
function choices(parent, title, key, values, value) {
  const label = el("label", title);
  const select = el("select");
  select.name = key;
  select.multiple = Array.isArray(value);
  for (const [id, name] of values) {
    const option = new Option(name, id);
    option.selected = select.multiple ? value.includes(id) : String(value) === String(id);
    select.add(option);
  }
  label.append(select);
  parent.append(label);
  return select;
}
function fold(parent, title) {
  const block = el("details");
  block.append(el("summary", title));
  parent.append(block);
  return block;
}
function action(parent, title, handler, danger = false) {
  const button = el("button", title, danger ? "danger" : "secondary");
  button.type = "button";
  button.onclick = () => {
    if (!danger || confirm(title + "?")) run(handler);
  };
  parent.append(button);
}

// Fields use the API value type. Selects carry [current, options, optional label].
function fields(parent, defaults, submit, handler) {
  const form = el("form");
  const grid = el("div", null, "fields");
  const readers = {};
  for (const [key, spec] of Object.entries(defaults)) {
    const label = key === "password" ? "Password or fresh console code"
      : key === "channel_password" ? "Voice channel join password (leave blank to keep)"
      : titleCase(key);
    if (Array.isArray(spec)) {
      const [current, options, caption] = spec;
      const select = choices(grid, caption || label, key, options, current);
      readers[key] = () => select.multiple ? [...select.selectedOptions].map(o => o.value) : select.value;
    } else if (typeof spec === "boolean") {
      check(grid, label, key, spec);
      readers[key] = () => form.elements[key].checked;
    } else if (key === "blocked_words" || key === "description") {
      const wrapper = el("label", label);
      const area = el("textarea");
      area.value = spec;
      wrapper.append(area);
      grid.append(wrapper);
      readers[key] = () => key === "description" ? area.value : lines(area.value);
    } else {
      const type = key === "file" ? "file" : (key === "password" || key === "channel_password") ? "password" : typeof spec === "number" ? "number" : "text";
      const opts = {type, required: ["name","file","bot_id"].includes(key) || type === "number", autocomplete: "off"};
      if (type === "number" && key === "monthly_limit_gb") opts.step = "any";
      field(grid, label, key, spec ?? "", opts);
      const input = grid.lastChild.querySelector("input");
      readers[key] = () => type === "file" ? input.files[0] : type === "number" ? input.valueAsNumber : input.value;
    }
  }
  form.append(grid, el("button", submit));
  form.onsubmit = event => {
    event.preventDefault();
    run(() => handler(Object.fromEntries(Object.entries(readers).map(([k, read]) => [k, read()]))));
  };
  parent.append(form);
  return form;
}

let hubSection = "General";
const permissionNames = ["Administrator","Manage server","Manage roles","Manage channels","Kick","Ban","Send messages","Manage messages","Connect","Speak","Mute","Deafen","Move","Priority speaker","View channel","Soundboard","Poke","Create invites","Attach files","React","Create threads","Mention everyone","View audit","Manage expressions","Manage webhooks","Masquerade","Manage nicknames"];
const permissionChoices = permissionNames.map((name,i) => [String(2**i), name]);
const channelOverrideIndices = {
  text: [14, 6, 7, 18, 19, 20, 21, 24, 25],
  voice: [14, 6, 7, 18, 19, 20, 21, 24, 25, 8, 9, 13, 15],
};
function channelOverrideBits(mask, kind) {
  const allowed = (channelOverrideIndices[kind] || channelOverrideIndices.voice).map(i => permissionChoices[i]);
  return [allowed.filter(([bit]) => Math.floor(mask / Number(bit)) % 2).map(([bit]) => bit), allowed];
}
function bits(mask) {
  return [permissionChoices.filter(([bit]) => Math.floor(mask / Number(bit)) % 2).map(([bit]) => bit), permissionChoices];
}
function mask(values, original = 0) {
  return original - original % (2 ** permissionNames.length) + values.reduce((n, bit) => n + Number(bit), 0);
}

async function hub() {
  if (!["owner", "policy_admin"].includes(data.me?.role)) {
    return card("Primary Hub", "Managing the Primary Hub requires the Installation Owner or Policy Admin role.");
  }
  const g = data.hub;
  if (!g) return card("No primary Hub", "Choose a server under Instance policy.");
  const header = card(g.name, "Changes apply to this Hub only. Use Ctrl or ⌘ to select multiple items.");
  const sections = ["General","Channels","Roles","Members","Invites","Integrations","Expressions","AutoMod","Audit log"];
  choices(header, "Section", "section", sections.map(v => [v,v]), hubSection).onchange = e => {
    hubSection = e.target.value;
    render();
  };
  const path = "hub/guilds/" + enc(g.id);
  const get = suffix => api(path + "/" + suffix);
  const save = async (suffix, method, body) => {
    if (!header.isConnected || data.hub?.id !== g.id) throw Error("Refresh the Hub");
    await api(suffix.startsWith("@") ? "hub/" + suffix.slice(1) : path + suffix, method, body);
    await refresh();
    notice("Changes saved");
  };
  const remove = (parent, title, suffix) => action(parent, title, () => save(suffix, "DELETE"), true);
  const upload = (parent, resource, defaults) => fields(parent, {...defaults, file:""}, "Upload", values => {
    const body = new FormData();
    for (const [key, value] of Object.entries(values)) body.set(key, value);
    return save("/" + resource, "POST", body);
  });
  const need = {
    General:["channels","members"], Channels:["categories","channels","roles","members"], Roles:["roles"],
    Members:["members","roles","bans","channels"], Invites:["invites"], Integrations:["channels","templates"],
    Expressions:["emojis","stickers","soundboard"], AutoMod:["automod"], "Audit log":["audit-logs"],
  }[hubSection];
  const result = Object.fromEntries(await Promise.all(need.map(async key => [key, await get(key)])));
  if (!header.isConnected) return;
  const {channels = [], categories = [], roles = [], members = []} = result;
  const voice = channels.filter(c => c.kind === "voice").map(c => [c.id, c.name]);
  const users = members.map(m => [m.id, m.username]);
  const custom = roles.filter(r => !r.is_default).map(r => [r.id, r.name]);
  const off = ["","None"];
  switch (hubSection) {
    case "General": {
      fields(card("Server profile"), {
        name:g.name, description:g.description, afk_channel_id:[g.afk_channel_id || "", [off,...voice],"AFK channel"],
        afk_timeout_secs:g.afk_timeout_secs, verification_level:[g.verification_level,[[0,"0"],[1,"1"],[2,"2"]]],
        invites_paused:g.invites_paused, hide_members:g.hide_members,
      }, "Save Hub", v => save("", "PATCH", {...v, verification_level:Number(v.verification_level)}));
      for (const asset of ["icon","banner"]) {
        const panel = card(titleCase(asset));
        upload(panel, asset, {});
        if (g[asset+"_updated_at"]) remove(panel, "Remove " + asset, "/"+asset);
      }
      const targets = members.filter(m => !m.is_bot && m.id !== g.owner_id).map(m => [m.id,m.username]);
      const panel = card("Hub ownership", "Current owner · " + (members.find(m => m.id === g.owner_id)?.username || g.owner_id) + ". Installation ownership stays unchanged.");
      if (data.me?.role === "owner" && targets.length) fields(panel, {target_user_id:["",targets,"New owner"],password:""}, "Transfer ownership", v => {
        if (confirm("Transfer Hub ownership? Enter your owner password or a fresh console code.")) return save("/transfer","POST",v);
      });
      break;
    }
    case "Channels": {
      const cats = card("Categories");
      fields(cats, {name:""}, "Add category", v => save("/categories","POST",v));
      for (const c of categories) {
        const item = fold(cats,c.name);
        fields(item,{name:c.name,position:c.position},"Save category",v => save("/categories/"+enc(c.id),"PATCH",v));
        remove(item,"Delete category","/categories/"+enc(c.id));
      }
      const options = [off,...categories.map(c => [c.id,c.name])];
      const create = card("New channel","Private channels start with access limited to the selected roles and users, plus administrators.");
      fields(create,{name:"",kind:["text",[["text","Text"],["voice","Voice"]]],category_id:["",options,"Category"],private:false,role_ids:[[],custom,"Roles"],user_ids:[[],users,"Members"]},"Create channel", v => {
        if (!v.private && (v.role_ids.length || v.user_ids.length)) throw Error("Select Private to limit access");
        return save(v.private ? "/private-channels" : "/channels","POST",v);
      });
      const list = card("Channels", "For a new password, enter it below. Leave it empty to keep the current password.");
      for (const c of channels) {
        const item = fold(list,c.name + " · " + c.kind + (c.is_private ? " · Private" : ""));
        const url = "/channels/" + enc(c.id);
        fields(item, {name:c.name, category_id:[c.category_id || "",options,"Category"], position:c.position,
          ...(c.kind === "voice" ? {bitrate:c.bitrate,user_limit:c.user_limit,channel_password:""} : {slowmode_secs:c.slowmode_secs})},
          "Save channel",v => {
            const payload = {...v};
            if ("channel_password" in payload) {
              if (payload.channel_password) payload.password = payload.channel_password;
              delete payload.channel_password;
            }
            return save(url,"PATCH",payload);
          });
        if (c.has_password) action(item,"Clear password",() => save(url,"PATCH",{password:""}),true);
        const box = el("div");
        action(item,"Edit permissions", async () => {
          const existing = await get("channels/"+enc(c.id)+"/overrides");
          box.replaceChildren();
          const targets = [...roles.map(r => ["overrides/"+enc(r.id),"Role · "+r.name]),...users.map(([id,n])=>["member-overrides/"+enc(id),n])];
          const target = choices(box,"Role or member","target",targets,"");
          const pane = el("div");
          box.append(pane);
          target.onchange = () => {
            pane.replaceChildren();
            const r = existing.find(o => (o.role_id ? "overrides/"+enc(o.role_id) : "member-overrides/"+enc(o.user_id)) === target.value);
            const resource = url+"/"+target.value;
            fields(pane,{
              allow_perms:channelOverrideBits(r?.allow_perms || 0, c.kind),
              deny_perms:channelOverrideBits(r?.deny_perms || 0, c.kind),
            },"Save overrides",v => {
              const overlap = v.allow_perms.filter(bit => v.deny_perms.includes(bit));
              if (overlap.length) throw Error("A permission cannot be both allowed and denied at the same time.");
              return save(resource,"PUT",{allow_perms:mask(v.allow_perms, 0),deny_perms:mask(v.deny_perms, 0)});
            });
            if (r) remove(pane,"Reset overrides",resource);
          };
          target.onchange();
        });
        remove(item,"Delete channel and messages",url);
        item.append(box);
      }
      break;
    }
    case "Roles": {
      const panel = card("Roles and permissions", "Manage server creation allowances under Role quotas.");
      for (const r of [{name:"",color:"#8294aa",permissions:0,hoist:false,icon:""},...roles]) {
        const item = r.id ? fold(panel,r.name) : panel;
        const url = "/roles" + (r.id ? "/"+enc(r.id) : "");
        fields(item,{...(!r.is_default && {name:r.name}),color:r.color,icon:r.icon,hoist:r.hoist,
          ...(r.id && !r.is_default && {position:r.position}),permissions:bits(r.permissions)},r.id ? "Save role" : "Create role",
          v => save(url,r.id ? "PATCH" : "POST",{...v,permissions:mask(v.permissions,r.permissions)}));
        if (r.id && !r.is_default) remove(item,"Delete role",url);
      }
      break;
    }
    case "Members": {
      const panel = card("Members");
      for (const m of members) {
        const item = fold(panel,m.username + " · " + (m.is_bot ? "Bot" : m.role));
        const url = "/members/"+enc(m.id);
        fields(item,{nickname:m.nickname || ""},"Save nickname",v => save(url+"/nickname","PUT",v));
        if (m.id === g.owner_id) continue;
        fields(item,{role:[m.role,[["member","Member"],["admin","Admin"]]]},"Save access",v => save(url+"/role","PUT",v));
        if (custom.length) fields(item,{role_ids:[m.roles.map(r => r.id),custom,"Custom roles"]},"Assign roles",v => save(url+"/roles","PUT",v));
        fields(item,{duration_secs:0,reason:""},"Set timeout (0 clears)",v => save(url+"/timeout","PUT",v));
        fields(item,{server_muted:m.server_muted,server_deafened:m.server_deafened,disconnect:false,
          move_channel_id:["",[off,...voice],"Move to"]},"Apply voice controls",v => {
          if (!v.move_channel_id) delete v.move_channel_id;
          return save("/voice/"+enc(m.id),"POST",v);
        });
        fields(item,{reason:"",delete_message_secs:0},"Ban member",v => {
          if (confirm("Ban " + m.username + "?")) return save(url+"?ban=true&"+new URLSearchParams(v),"DELETE");
        });
        remove(item,"Kick "+m.username,url);
      }
      const bans = card("Bans");
      for (const m of result.bans) remove(fold(bans,m.username+" · "+m.reason),"Unban","/bans/"+enc(m.user_id));
      break;
    }
    case "Invites": {
      const panel = card("Permanent invite",g.invite_code);
      action(panel,"Rotate permanent code",() => save("/invite","POST"),true);
      const list = card("Invitations","Use 0 for no limit.");
      fields(list,{max_uses:0,expires_in_secs:86400},"Create invite",v => save("/invites","POST",v));
      for (const i of result.invites) remove(fold(list,i.code+" · "+i.uses+" uses · "+(i.expires_at ? new Date(i.expires_at*1000).toLocaleString() : "No expiry")),"Revoke","/invites/"+enc(i.code));
      break;
    }
    case "Integrations": {
      if (!g.is_encrypted) {
        fields(card("Add a bot","Enter the bot account ID. Remove bots under Members."),{bot_id:""},"Add bot",v => save("/bots/"+enc(v.bot_id.trim()),"POST",{}));
        const panel = card("Webhooks");
        for (const c of channels.filter(c => c.kind === "text")) {
          const item = fold(panel,c.name);
          const resource = "channels/"+enc(c.id)+"/webhooks";
          fields(item,{name:"",avatar_url:""},"Create webhook",v => save("@"+resource,"POST",v));
          const list = el("div");
          action(item,"Load webhooks",async () => {
            const hooks = await api("hub/"+resource);
            list.replaceChildren();
            for (const hook of hooks) {
              const url = "@webhooks/"+enc(hook.id);
              const row = fold(list,hook.name);
              fields(row,{name:hook.name,avatar_url:hook.avatar_url || ""},"Save webhook",v => save(url,"PATCH",v));
              action(row,"Copy webhook URL",async () => {
                await navigator.clipboard.writeText(location.origin+"/api/webhooks/"+enc(hook.id)+"/"+enc(hook.token));
                notice("Webhook URL copied");
              });
              remove(row,"Delete webhook",url);
            }
          });
          item.append(list);
        }
      }
      const list = card("Server templates");
      fields(list,{name:"",description:""},"Save template",v => save("/templates","POST",v));
      for (const t of result.templates) remove(fold(list,t.name+" · "+t.code),"Delete template","/templates/"+enc(t.code));
      break;
    }
    case "Expressions":
      for (const resource of ["emojis","stickers","soundboard"]) {
        const list = card(titleCase(resource));
        upload(list,resource,{name:"",...(resource === "stickers" && {description:""}),...(resource === "soundboard" && {emoji:""})});
        for (const asset of result[resource]) {
          if (asset.builtin) row(list, asset.name, "Built-in clip", el("span", "Built-in", "pill"));
          else remove(fold(list,asset.name),"Delete "+asset.name,"/"+resource+"/"+enc(asset.id));
        }
      }
      break;
    case "AutoMod": {
      const a = result.automod;
      fields(card("AutoMod","One blocked word per line."),{...a,blocked_words:a.blocked_words.join("\n"),action:[a.action,[["block","Block"],["timeout","Timeout"]]]},
        "Save AutoMod",v => save("/automod","PUT",v));
      break;
    }
    case "Audit log": {
      const list = card("Hub audit","Panel actions use the Hub owner’s privileges. Activity identifies the installation operator.");
      for (const e of result["audit-logs"]) row(list,e.action,e.actor_name+" · "+new Date(e.created_at*1000).toLocaleString(),el("small",e.details));
    }
  }
}

async function updates() {
  const panel = card("Managed hosts", "Install the agent on each host. Refresh to see the last heartbeat and job status. Revisions identify the Git checkout, not individual container versions.");
  const {hosts, jobs, now} = await api("hosts");
  if (!panel.isConnected) return;
  const isOwner = data.me?.role === "owner";
  const canOperate = id => isOwner || (data.me?.role === "operator" && (!data.me.allowed_hosts?.length || data.me.allowed_hosts.includes(id)));
  const types = ["standalone","primary","edge","hybrid","replica"];
  if (isOwner) {
    const add = fold(panel,"Register a host");
    const regional = data.backends.filter(b => b.id !== "default").map(b => [b.id,b.id]);
    fields(add,{name:"", role:["standalone",types.map(t => [t,titleCase(t)])],
      backend:["",[["","None"],...regional],"Regional backend (Edge / Hybrid)"],password:""},"Create enrollment code",async v => {
      const enrollment = await api("hosts","POST",{...v, backend: v.backend || null});
      await refresh();
      if (location.hash === "#updates") {
        const code = card("One-time agent code", "Valid for 10 minutes. Copy it now. Refreshing hides this code.");
        code.append(el("pre","Host ID  "+enrollment.id+"\nCode     "+enrollment.code));
        content.prepend(code);
      }
    });
  }
  const active = jobs.find(j => !j.closed);
  const review = active && hosts.find(h => h.id === active.host);
  if (active) {
    const j = active;
    const block = card("Maintenance · "+j.status, (review?.name || j.host)+" · "+j.source_role+" → "+j.target_role+" · "+j.component+" · "+j.target_rev);
    const interrupted = j.status === "running" && now-j.changed >= 7200;
    if (j.status === "draining" && now-j.created>=3600) block.append(el("p","Dispatch expired. Cancel and schedule again."));
    if (j.status === "running" && !interrupted) block.append(el("p","Waiting for the local installer and health report. API restarts require a new sign-in."));
    else if ((interrupted && isOwner) || (!interrupted && canOperate(j.host))) {
      const cancel = j.status === "draining";
      const title = cancel ? "Cancel maintenance" : interrupted ? "Revoke interrupted agent and release" : "Confirm checks and release";
      if (!cancel) block.append(el("p", interrupted ? "First stop the local agent and installer. Verify recovery before revoking the agent and reopening traffic." : "Verify service health and two-way audio. If the upgrade failed, recover the host before resuming traffic."));
      fields(block,{reason:"",password:""},title,async v => {
        if (!confirm(title+"?")) return;
        await api("jobs/"+enc(j.id)+"/close","POST",{...v,status:j.status});
        await refresh();
      });
    } else {
      block.append(el("p", interrupted ? "Only the Installation Owner can revoke an interrupted agent." : "Read-only view of active maintenance."));
    }
  }
  for (const h of hosts) {
    const online = now-h.seen < 90;
    const status = h.expires ? (h.expires <= now ? "Code expired" : "Awaiting enrollment") : online ? "Online" : "Offline";
    const host = card(h.name + " · " + titleCase(h.role),status+" · "+(h.backend || "Standby")+" · "+(new Map(data.rooms).get(h.backend) || 0)+" reserved rooms");
    host.append(el("small",h.id));
    if (h.seen) host.append(el("pre","Seen      "+new Date(h.seen*1000).toLocaleString()+"\nCheckout  "+h.revision+"\nStaged    "+(h.approved || "No approved release")));
    if (h.telemetry_at && h.telemetry) {
      const t = h.telemetry;
      const linesOut = ["Telemetry " + new Date(h.telemetry_at * 1000).toLocaleString()];
      if (t.disk_total_bytes) linesOut.push("Disk      " + fmtGiB(t.disk_free_bytes) + " free / " + fmtGiB(t.disk_total_bytes));
      if (t.mem_total_bytes) linesOut.push("Memory    " + fmtGiB(t.mem_avail_bytes) + " avail / " + fmtGiB(t.mem_total_bytes));
      if (t.load_1m) linesOut.push("Load 1m   " + t.load_1m);
      if (t.services?.length) linesOut.push("Services  " + t.services.map(s => s.name + "=" + s.state).join(", "));
      if (t.hybrid) linesOut.push("Hybrid    mode=" + t.hybrid.mode + " queued=" + t.hybrid.queued + " failed=" + t.hybrid.failed + " failures=" + t.hybrid.failures);
      if (t.replica) linesOut.push("Replica   mode=" + t.replica.mode + " epoch=" + t.replica.epoch + " db_age=" + (t.replica.db_age_secs ?? "?") + "s");
      host.append(el("pre", linesOut.join("\n")));
    }
    const limits = {
      primary:"Writer transfer needs a handoff. API upgrades require separate recovery validation.",
      standalone:"Change node type to Primary with a full update. Other roles require separate deployments.",
      edge:"Only full updates. Conversion to Hybrid requires migration.",
      hybrid:"Only full updates with a connected, empty queue. Conversion requires migration.",
      replica:"Read only. Use the writer handoff procedure for promotion."
    };
    host.append(el("p",limits[h.role]));
    if (!active && online && h.approved && h.role !== "replica" && canOperate(h.id)) {
      const components = {primary:["web"],standalone:["web","server","both","all"],edge:["all"],hybrid:["all"]}[h.role];
      const task = (label,target,parts) => {
        const container = fold(host,label);
        container.append(el("p","Web replaces the hosted UI. Other operations drain new rooms and can interrupt service. Full updates also affect infrastructure and may migrate data."));
        const id = crypto.randomUUID();
        fields(container,{component:[parts[0],parts.map(c => [c,c])],reason:"",password:""},"Schedule now",async v => {
          if (!confirm(label+" on "+h.name+" · "+v.component+" · "+h.approved+"?")) return;
          await api("jobs","POST",{...v,id,host:h.id,source_role:h.role,target_role:target,source_rev:h.revision,target_rev:h.approved});
          await refresh();
        });
      };
      task("Update node",h.role,components);
      if (isOwner && h.role === "standalone") task("Change node type to Primary","primary",["all"]);
    }
    if (isOwner && active?.host !== h.id) fields(fold(host,"Disconnect agent"),{password:""},"Revoke access",async v => {
      if (!confirm("Revoke this host credential?")) return;
      await api("hosts/"+enc(h.id)+"/remove","POST",v);
      await refresh();
    });
  }
  const history = card("Maintenance history","Last 30 jobs");
  for (const j of jobs) row(history,hosts.find(h=>h.id===j.host)?.name || j.host,
    new Date(j.created*1000).toLocaleString()+" · "+j.component+" · "+j.target_rev.slice(0,12),el("small",j.status + (j.closed ? " · closed" : "")));
}
