// Sovereign PQ-E2EE State Manager & Unified Cryptographic Identity Controller.
// - On Tauri Desktop, compact secret seeds are stored in the OS keychain. Signing uses Rust.
// - On Web: runs byte-for-byte compatible `@noble/post-quantum` (`ml_kem768_x25519`) + WebCrypto `AES-256-GCM`.
import { useSyncExternalStore } from "react";
import { rgbaToThumbHash } from "thumbhash";

import { type AuthResult, type Guild, nodeApi } from "../api";
import { onAnyNode } from "../events";
import { nodeManager } from "../nodes";
import { isDesktop, tauri } from "../session";
import {
  authChallengeMessage,
  b64uDecode,
  b64uEncode,
  CIPHERSUITE_ID,
  commitHeaderMessage,
  computeSafetyNumber,
  decryptAttachmentBytes,
  decryptGroupMessage,
  decryptRecoveryVault,
  deriveEpochSecret,
  deriveEpochVerificationCode,
  deriveVoiceSframeKey,
  deviceBindingMessage,
  ed25519Sign,
  ed25519Verify,
  encryptAttachmentBytes,
  type EncryptedEnvelope,
  type EncryptedVault,
  encryptGroupMessage,
  encryptRecoveryVault,
  generateIdentityKeypair,
  generateRecoveryKey,
  generateXWingKeypair,
  identityFromSeed,
  keyPackageMessage,
  randomBytes,
  sha256Hex,
  unwrapEpochSecret,
  wrapEpochSecret,
  xwingFromSeed,
} from "./pqEngine";

export interface LocalIdentityBundle {
  identitySecretB64: string;
  identityPublicB64: string;
  fingerprint: string;
  recoveryKey: string;
  deviceId: string;
  deviceLabel: string;
  deviceSignSecretB64: string;
  deviceSignPublicB64: string;
  deviceXWingSeedB64: string;
  deviceXWingPublicB64: string;
  cacheKey: string;
}

export interface GuildDeviceEntry {
  user_id: string;
  username: string;
  role: string;
  identity_pubkey: string | null;
  fingerprint: string | null;
  device_id: string;
  device_label: string;
  sign_pubkey: string;
  xwing_pubkey: string;
  identity_sig: string;
  admission_status: "pending" | "admitted" | "rejected" | null;
  ticket_id: string | null;
  ticket_proof: string | null;
}

export interface RosterDevice {
  xwing_pubkey: string;
  identity_sig: string;
  ticket_id?: string | null;
  ticket_proof?: string | null;
  user_id: string;
  device_id: string;
  sign_pubkey: string;
  identity_pubkey: string | null;
}

export interface DecryptedAttachmentMeta {
  id: string;
  filename: string;
  mime: string;
  size: number;
  key_b64: string;
  nonce_b64: string;
  sha256_b64: string;
  width?: number | null;
  height?: number | null;
  thumbhash_b64?: string | null;
  spoiler?: boolean;
}

export interface InnerMessagePayload {
  v: 1;
  senderName?: string;
  threadId?: string;
  text: string;
  attachment?: DecryptedAttachmentMeta | null;
  attachments?: DecryptedAttachmentMeta[];
  mentions?: string[];
}

export interface GroupKeyState {
  guildId?: string;
  commitHash: string;
  rosters: Record<number, RosterDevice[]>;
  groupId: string;
  nodeId: string;
  scope: "text" | "voice" | "dm";
  currentEpoch: number;
  rosterHash: string;
  roster: RosterDevice[];
  verificationCode: string;
  epochs: Record<number, string>; // epoch -> base64url 32-byte epoch_secret
  messagesSinceRotate: number;
  lastError: string | null;
  pendingAdmission: boolean;
}

export interface PeerTrustRecord {
  userId: string;
  nodeId: string;
  identityPubkey: string;
  fingerprint: string;
  verified: boolean;
  changedWarning: boolean;
}

export interface E2eeSnapshot {
  ready: boolean;
  nativeCrypto: boolean;
  keychainBacked: boolean;
  identityPublicB64: string | null;
  fingerprint: string | null;
  deviceId: string | null;
  recoveryKeySaved: boolean;
  downgradeAlerts: Record<string, string>; // `${nodeId}:${guildId}` -> reason
  peerKeyAlerts: Record<string, string>;   // `${nodeId}:${userId}` -> reason
  version: number;                         // incremented when any group state updates
}

const IDENTITY_LS_KEY = "tiscord.e2ee.identity.v1";
const KEYCHAIN_ENTRY_ID = "master_identity_bundle_v1";
const PINNED_GUILDS_LS_KEY = "tiscord.e2ee.pinned_guilds.v1";
const TRUST_LS_KEY = "tiscord.e2ee.trust.v1";
const PQ_AUTO_ROTATE_INTERVAL = 50;

function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "dev-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function detectDeviceLabel(): string {
  if (isDesktop) {
    const ua = navigator.userAgent;
    if (/Windows/i.test(ua)) return "Tiscord Desktop (Windows)";
    if (/Mac/i.test(ua)) return "Tiscord Desktop (macOS)";
    return "Tiscord Desktop (Linux)";
  }
  return "Tiscord Web Browser";
}

export function dmGroupIdFor(uidA: string, uidB: string): string {
  return uidA < uidB ? `dm:${uidA}:${uidB}` : `dm:${uidB}:${uidA}`;
}

class E2eeManager {
  private bundle: LocalIdentityBundle | null = null;
  private groups = new Map<string, GroupKeyState>(); // `${nodeId}:${groupId}` -> state
  private pinnedEncryptedGuilds: Record<string, { suite: string; pinnedAt: number }> = {};
  private peerTrust: Record<string, PeerTrustRecord> = {};
  private sendCounters = new Map<string, number>();
  private registeredNodes = new Set<string>();
  private decryptedCache = new Map<string, {digest: string; payload: InnerMessagePayload}>(); // `${nodeId}:${msgId}` -> plaintext payload
  private listeners = new Set<() => void>();
  private epochListeners = new Set<(nodeId: string, groupId: string, state: GroupKeyState) => void>();
  private profiles = new Map<string, Promise<LocalIdentityBundle>>();
  private registrations = new Map<string, Promise<void>>();
  private syncs = new Map<string, Promise<GroupKeyState>>();

  private snap: E2eeSnapshot = {
    ready: false,
    nativeCrypto: false,
    keychainBacked: false,
    identityPublicB64: null,
    fingerprint: null,
    deviceId: null,
    recoveryKeySaved: false,
    downgradeAlerts: {},
    peerKeyAlerts: {},
    version: 0,
  };

  constructor() {
    this.loadCaches();

    // Automatically sync group keys when any connected node broadcasts an E2EE commit or device revocation!
    onAnyNode("e2ee.commit", (d: { group_id: string; scope?: "text" | "voice" | "dm"; guild_id?: string | null }, nodeId: string) => {
      if (!d?.group_id) return;
      void this.syncGroup(nodeId, d.group_id, d.scope ?? "text", d.guild_id ?? undefined).catch(() => {});
    });

    const refresh = (d: {guild_id?: string; id?: string}, nodeId: string) => {
      for (const st of this.groups.values()) {
        if (st.nodeId !== nodeId || (d.guild_id ? st.guildId !== d.guild_id : st.groupId !== "gdm:" + d.id)) continue;
        void this.syncGroup(nodeId, st.groupId, st.scope, st.guildId).catch((err) => {
          st.lastError = String(err);
          this.emit();
        });
      }
    };
    for (const event of ["e2ee.admission_updated", "e2ee.device_revoked", "guild.member_left", "guild.member_updated", "guild.roles_updated", "channel.updated", "group.updated"]) {
      onAnyNode(event, refresh);
    }
  }

  subscribe = (l: () => void) => (this.listeners.add(l), () => this.listeners.delete(l));
  onEpochChange = (l: (nodeId: string, groupId: string, state: GroupKeyState) => void) => (
    this.epochListeners.add(l),
    () => this.epochListeners.delete(l)
  );
  getSnapshot = () => this.snap;

  private emit(patch?: Partial<E2eeSnapshot>) {
    this.snap = {
      ...this.snap,
      ...(patch ?? {}),
      version: this.snap.version + 1,
    };
    this.listeners.forEach((l) => l());
  }

  private loadCaches() {
    try {
      // Legacy cache lacks authenticated sender rosters and held plaintext keys.
      // Never load the unauthenticated v1 data into an active session.
      const pRaw = localStorage.getItem(PINNED_GUILDS_LS_KEY);
      if (pRaw) this.pinnedEncryptedGuilds = JSON.parse(pRaw);
      const tRaw = localStorage.getItem(TRUST_LS_KEY);
      if (tRaw) this.peerTrust = JSON.parse(tRaw);
    } catch {
      /* ignore corrupt local caches */
    }
  }

  private account(nodeId: string): string {
    return nodeId + ":" + (nodeManager.getNode(nodeId)?.user?.id ?? "signed-out");
  }

  private async cache(id: LocalIdentityBundle, key: string, value?: unknown) {
    const raw = localStorage.getItem(key);
    if (!raw && value === undefined) return null;
    const aes = await crypto.subtle.importKey("raw", Uint8Array.from(b64uDecode(id.cacheKey)), "AES-GCM", false, ["encrypt","decrypt"]);
    const enc = new TextEncoder();
    const additionalData = enc.encode(key);
    if (value !== undefined) {
      const iv = Uint8Array.from(randomBytes(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, aes, enc.encode(JSON.stringify(value)));
      localStorage.setItem(key, b64uEncode(iv) + "." + b64uEncode(new Uint8Array(ct)));
      return;
    }
    const [iv, ct] = raw!.split(".");
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Uint8Array.from(b64uDecode(iv)), additionalData }, aes, Uint8Array.from(b64uDecode(ct)));
    return JSON.parse(new TextDecoder().decode(pt));
  }

  private savePins() {
    try {
      localStorage.setItem(PINNED_GUILDS_LS_KEY, JSON.stringify(this.pinnedEncryptedGuilds));
      localStorage.setItem(TRUST_LS_KEY, JSON.stringify(this.peerTrust));
    } catch {
      /* ignore */
    }
  }

  private profile(nodeId: string, login = false) {
    const prefix = "tiscord.e2ee.profile." + nodeId;
    const uid = nodeManager.getNode(nodeId)?.user?.id;
    if (login || !uid) {
      const current = nodeManager.getActiveNodeId();
      const shared = current && nodeManager.getNode(current)?.token ? localStorage.getItem("tiscord.e2ee.profile." + current) : null;
      return localStorage.getItem(prefix) ?? shared ?? "default";
    }
    const key = prefix + "." + uid;
    let profile = localStorage.getItem(key);
    if (!profile) {
      // Password sessions are independent. Key login explicitly maps a shared master.
      profile = sha256Hex(this.account(nodeId));
      localStorage.setItem(key, profile);
    }
    localStorage.setItem(prefix, profile);
    return profile;
  }

  async ensureIdentity(nodeId = nodeManager.getActiveNodeId() ?? "", login = false): Promise<LocalIdentityBundle> {
    const profile = this.profile(nodeId, login);
    let task = this.profiles.get(profile);
    if (!task) {
      task = this.loadProfile(profile);
      this.profiles.set(profile, task);
      task.catch(() => this.profiles.delete(profile));
    }
    const id = await task;
    if (nodeId === nodeManager.getActiveNodeId() && this.bundle !== id) this.activate(id);
    return id;
  }

  private activate(id: LocalIdentityBundle) {
    this.bundle = id;
    this.emit({ ready: true, nativeCrypto: !!tauri(), keychainBacked: !!tauri(), identityPublicB64: id.identityPublicB64,
      fingerprint: id.fingerprint, deviceId: id.deviceId, recoveryKeySaved: false });
  }

  private expand(saved: LocalIdentityBundle): LocalIdentityBundle {
    const master = identityFromSeed(b64uDecode(saved.identitySecretB64));
    return { ...saved, identityPublicB64: master.publicB64, fingerprint: master.fingerprint,
      deviceSignPublicB64: identityFromSeed(b64uDecode(saved.deviceSignSecretB64)).publicB64,
      deviceXWingPublicB64: xwingFromSeed(b64uDecode(saved.deviceXWingSeedB64)).publicB64,
      cacheKey: saved.cacheKey || b64uEncode(randomBytes(32)), deviceLabel: detectDeviceLabel() };
  }

  private async loadProfile(profile: string) {
    const suffix = profile === "default" ? "" : "." + profile;
    const t = tauri();
    const saved = (await t?.core.invoke<string | null>("crypto_keychain_get", { key: KEYCHAIN_ENTRY_ID + suffix }))
      ?? localStorage.getItem(IDENTITY_LS_KEY + suffix);
    const id = saved ? this.expand(JSON.parse(saved)) : this.expand({
      identitySecretB64: generateIdentityKeypair().secretB64, recoveryKey: generateRecoveryKey(), deviceId: makeId(),
      deviceSignSecretB64: generateIdentityKeypair().secretB64, deviceXWingSeedB64: generateXWingKeypair().seedB64,
    } as LocalIdentityBundle);
    await this.persistBundle(id, profile);
    const legacy = profile === "default" && localStorage.getItem("tiscord.e2ee.groups.v1");
    if (legacy && saved) {
      // Archive legacy keys without treating the old roster format as authenticated.
      await this.cache(id, "tiscord.e2ee.archive." + id.deviceId, legacy);
      localStorage.removeItem("tiscord.e2ee.groups.v1");
    }
    return id;
  }

  private async persistBundle(id: LocalIdentityBundle, profile: string) {
    // Public keys are derived. Only the compact seeds fit Windows Credential Manager.
    const { identitySecretB64, recoveryKey, deviceId, deviceSignSecretB64, deviceXWingSeedB64, cacheKey } = id;
    const serialized = JSON.stringify({ identitySecretB64, recoveryKey, deviceId, deviceSignSecretB64, deviceXWingSeedB64, cacheKey });
    const suffix = profile === "default" ? "" : "." + profile;
    const t = tauri();
    if (t) {
      const key = KEYCHAIN_ENTRY_ID + suffix;
      await t.core.invoke("crypto_keychain_set", { key, value: serialized });
      if (await t.core.invoke("crypto_keychain_get", { key }) !== serialized) throw new Error("Cannot verify OS key storage");
      localStorage.removeItem(IDENTITY_LS_KEY + suffix);
    } else {
      localStorage.setItem(IDENTITY_LS_KEY + suffix, serialized);
    }
  }

  getRecoveryKey(): string | null {
    return this.bundle?.recoveryKey ?? null;
  }

  getIdentityPublic(): string | null {
    return this.bundle?.identityPublicB64 ?? null;
  }

  private async signEd25519(secretB64: string, message: string): Promise<string> {
    const t = tauri();
    if (t && this.snap.nativeCrypto) {
      try {
        return await t.core.invoke<string>("crypto_ed25519_sign", { secretB64, message });
      } catch {
        /* fallback to audited JS */
      }
    }
    return ed25519Sign(secretB64, message);
  }

  // ---------- Unified Cryptographic Identity Auth (Zero-SPOF Multi-Node) ----------

  private async challenge(nodeId: string, id: LocalIdentityBundle, linkUser?: string) {
    if (!nodeManager.getNode(nodeId)?.serverNodeId) await nodeManager.refreshNodeInfo(nodeId);
    const node = nodeManager.getNode(nodeId);
    if (!node?.serverNodeId) throw new Error("Verify the node before signing in");
    const host = new URL(node.activeUrl || node.url).origin;
    const ch = await nodeApi<{ nonce: string; node_id: string; host: string; expires_at: number }>(
      nodeId, "/auth/key/challenge", "POST", { identity_pubkey: id.identityPublicB64, host });
    const now = Math.floor(Date.now() / 1000);
    if (ch.node_id !== node.serverNodeId || ch.host !== host || !/^[a-zA-Z0-9_-]{32}$/.test(ch.nonce)
      || !Number.isSafeInteger(ch.expires_at) || ch.expires_at < now || ch.expires_at > now + 180) {
      throw new Error("Key challenge does not match the selected node or origin");
    }
    const domain = linkUser ? host + "\nlink:" + linkUser : host;
    const msg = authChallengeMessage(node.serverNodeId, domain, ch.nonce, ch.expires_at);
    return { nonce: ch.nonce, signature: await this.signEd25519(id.identitySecretB64, msg) };
  }

  async authenticateNodeWithKey(nodeId: string, preferredUsername?: string): Promise<AuthResult> {
    const id = await this.ensureIdentity(nodeId, true);
    const { nonce, signature } = await this.challenge(nodeId, id);
    const res = await nodeApi<AuthResult>(nodeId, "/auth/key/verify", "POST", {
      identity_pubkey: id.identityPublicB64,
      nonce, signature,
      preferred_username: preferredUsername?.trim() || undefined,
    });
    localStorage.setItem("tiscord.e2ee.profile." + nodeId + "." + res.user.id, this.profile(nodeId, true));
    nodeManager.setNodeAuth(nodeId, res.token, res.user);
    await this.ensureDeviceRegistered(nodeId, res.user.id);
    return res;
  }

  async linkIdentityToNode(nodeId: string): Promise<void> {
    const id = await this.ensureIdentity(nodeId);
    const node = nodeManager.getNode(nodeId);
    if (!node?.token || !node.user) throw new Error("Sign in first");
    const { nonce, signature } = await this.challenge(nodeId, id, node.user.id);
    await nodeApi(nodeId, "/auth/key/link", "POST", {
      identity_pubkey: id.identityPublicB64,
      nonce,
      signature,
    });
  }

  /** Register this device's Ed25519 + X-Wing PQ public keys on `nodeId` (signed by Master Identity). */
  async ensureDeviceRegistered(nodeId: string, explicitUserId?: string): Promise<void> {
    const node = nodeManager.getNode(nodeId);
    const userId = explicitUserId ?? node?.user?.id;
    if (!node?.token || !userId || userId !== node.user?.id) throw new Error("Missing authenticated session");
    const regKey = `${nodeId}:${userId}`;
    if (this.registeredNodes.has(regKey)) return;

    const pending = this.registrations.get(regKey);
    if (pending) return pending;
    const task = this.register(nodeId, userId, regKey);
    this.registrations.set(regKey, task);
    try { await task; } finally { this.registrations.delete(regKey); }
  }

  private async register(nodeId: string, userId: string, regKey: string) {
    let id = await this.ensureIdentity(nodeId);
    const own = await nodeApi<{identity_pubkey: string | null}>(nodeId, "/e2ee/users/" + userId + "/devices");
    if (!own.identity_pubkey) await this.linkIdentityToNode(nodeId);
    else if (own.identity_pubkey !== id.identityPublicB64) {
      // Migrate the original installation-wide identity only if the node has already linked it.
      const legacy = await this.loadProfile("default");
      if (legacy.identityPublicB64 !== own.identity_pubkey) throw new Error("Restore the identity already linked to this account");
      localStorage.setItem("tiscord.e2ee.profile." + nodeId + "." + userId, "default");
      id = await this.ensureIdentity(nodeId);
    }
    if (regKey !== this.account(nodeId)) throw new Error("Account changed");
    const bindMsg = deviceBindingMessage(userId, id.deviceId, id.deviceSignPublicB64, id.deviceXWingPublicB64);
    const identitySig = await this.signEd25519(id.identitySecretB64, bindMsg);

    await nodeApi(nodeId, "/e2ee/devices", "POST", {
      device_id: id.deviceId,
      label: id.deviceLabel,
      sign_pubkey: id.deviceSignPublicB64,
      xwing_pubkey: id.deviceXWingPublicB64,
      identity_sig: identitySig,
    });

    await this.replenish(nodeId, id, 8);
    this.registeredNodes.add(regKey);
  }

  private async replenish(nodeId: string, id: LocalIdentityBundle, count: number) {
    const packages = [];
    for (let i = 0; i < count; i++) {
      const kpId = makeId();
      const xw = generateXWingKeypair();
      const signature = await this.signEd25519(id.deviceSignSecretB64, keyPackageMessage(kpId, id.deviceId, CIPHERSUITE_ID, xw.publicB64));
      await this.cache(id, "tiscord.prekey." + kpId, xw.seedB64);
      packages.push({ id: kpId, xwing_pubkey: xw.publicB64, signature });
    }
    await nodeApi(nodeId, "/e2ee/key-packages", "POST", { device_id: id.deviceId, packages });
  }

  // ---------- Zero-Knowledge Encrypted Recovery Vault ----------

  async exportVault(nodeId: string, customRecoveryKey?: string): Promise<EncryptedVault> {
    const id = await this.ensureIdentity(nodeId);
    const rk = (customRecoveryKey ?? id.recoveryKey).trim();
    const payload = JSON.stringify({
      v: 2,
      identitySecretB64: id.identitySecretB64,
    });
    return encryptRecoveryVault(rk, payload);
  }

  async backupVaultToNode(nodeId: string, customRecoveryKey?: string): Promise<void> {
    const vault = await this.exportVault(nodeId, customRecoveryKey);
    await nodeApi(nodeId, "/me/vault", "PUT", {
      kdf_params: JSON.stringify(vault.kdf),
      encrypted_vault: vault.ciphertext_b64,
    });
    this.emit({ recoveryKeySaved: true });
  }

  async restoreVaultFromNode(nodeId: string, recoveryKey: string): Promise<void> {
    const res = await nodeApi<{ exists: boolean; kdf_params?: string; encrypted_vault?: string }>(
      nodeId,
      "/me/vault",
    );
    if (!res.exists || !res.kdf_params || !res.encrypted_vault) {
      throw new Error("No encrypted key backup found on this node");
    }
    const vault: EncryptedVault = {
      kdf: JSON.parse(res.kdf_params),
      ciphertext_b64: res.encrypted_vault,
    };
    await this.importVault(nodeId, vault, recoveryKey);
  }

  async importVault(nodeId: string, vault: EncryptedVault, recoveryKey: string) {
    const json = await decryptRecoveryVault(recoveryKey, vault);
    const parsed = JSON.parse(json) as { identitySecretB64: string };
    const master = identityFromSeed(b64uDecode(parsed.identitySecretB64));
    // A restore is a new device. Never reuse the old device's one-time package queue.
    const devSign = generateIdentityKeypair();
    const devXWing = generateXWingKeypair();
    const restored: LocalIdentityBundle = {
      identitySecretB64: master.secretB64,
      identityPublicB64: master.publicB64,
      fingerprint: master.fingerprint,
      recoveryKey: recoveryKey.trim(),
      cacheKey: b64uEncode(randomBytes(32)),
      deviceId: makeId(),
      deviceLabel: detectDeviceLabel(),
      deviceSignSecretB64: devSign.secretB64,
      deviceSignPublicB64: devSign.publicB64,
      deviceXWingSeedB64: devXWing.seedB64,
      deviceXWingPublicB64: devXWing.publicB64,
    };
    const profile = sha256Hex("restored:" + restored.deviceId);
    const node = nodeManager.getNode(nodeId);
    if (node?.user) {
      const own = await nodeApi<{identity_pubkey: string}>(nodeId, "/e2ee/users/" + node.user.id + "/devices");
      if (own.identity_pubkey !== restored.identityPublicB64) throw new Error("Vault belongs to a different account");
    }
    await this.persistBundle(restored, profile);
    this.profiles.set(profile, Promise.resolve(restored));
    localStorage.setItem("tiscord.e2ee.profile." + nodeId, profile);
    if (node?.user) localStorage.setItem("tiscord.e2ee.profile." + nodeId + "." + node.user.id, profile);
    this.clearSession(nodeId);
    this.activate(restored);
    this.registeredNodes.clear();
    this.emit({
      ready: true,
      identityPublicB64: restored.identityPublicB64,
      fingerprint: restored.fingerprint,
      deviceId: restored.deviceId,
      recoveryKeySaved: true,
    });
  }

  // ---------- Anti-Downgrade & TOFU Peer Trust ----------

  observeGuilds(nodeId: string, guilds: Guild[]) {
    const alerts = { ...this.snap.downgradeAlerts };
    let changed = false;
    for (const g of guilds) {
      const key = `${nodeId}:${g.id}`;
      if (g.is_encrypted) {
        if (!this.pinnedEncryptedGuilds[key]) {
          this.pinnedEncryptedGuilds[key] = {
            suite: g.e2ee_suite || CIPHERSUITE_ID,
            pinnedAt: Date.now(),
          };
          changed = true;
        }
        if (alerts[key]) {
          delete alerts[key];
          changed = true;
        }
      } else if (this.pinnedEncryptedGuilds[key]) {
        // CRITICAL: Server flipped is_encrypted from true -> false! Possible active SSH downgrade attack!
        alerts[key] =
          "SECURITY ALERT: This server was pinned as PQ-E2EE encrypted, but the server now reports it unencrypted. Sending blocked!";
        changed = true;
      }
    }
    if (changed) {
      this.savePins();
      this.emit({ downgradeAlerts: alerts });
    }
  }

  getDowngradeAlert(nodeId: string | null | undefined, guildId: string | null | undefined): string | null {
    if (!nodeId || !guildId) return null;
    return this.snap.downgradeAlerts[`${nodeId}:${guildId}`] ?? null;
  }

  observePeerIdentity(nodeId: string, userId: string, identityPubkey: string | null, fingerprint: string | null) {
    if (!identityPubkey || !fingerprint) return;
    const key = this.account(nodeId) + ":" + userId;
    const prev = this.peerTrust[key];
    if (!prev) {
      this.peerTrust[key] = {
        userId,
        nodeId,
        identityPubkey,
        fingerprint,
        verified: false,
        changedWarning: false,
      };
      this.savePins();
    } else if (prev.identityPubkey !== identityPubkey) {
      this.peerTrust[key] = {
        ...prev,
        identityPubkey,
        fingerprint,
        verified: false,
        changedWarning: true,
      };
      this.savePins();
      this.emit({
        peerKeyAlerts: {
          ...this.snap.peerKeyAlerts,
          [key]: "Identity security key changed — verify Safety Number before trusting.",
        },
      });
    }
  }

  markPeerVerified(nodeId: string, userId: string) {
    const key = this.account(nodeId) + ":" + userId;
    if (!this.peerTrust[key]) return;
    this.peerTrust[key] = { ...this.peerTrust[key], verified: true, changedWarning: false };
    const alerts = { ...this.snap.peerKeyAlerts };
    delete alerts[key];
    this.savePins();
    this.emit({ peerKeyAlerts: alerts });
  }

  getPeerTrust(nodeId: string, userId: string): PeerTrustRecord | null {
    return this.peerTrust[this.account(nodeId) + ":" + userId] ?? null;
  }

  getSafetyNumberWith(peerIdentityPubkey: string): string | null {
    if (!this.bundle?.identityPublicB64 || !peerIdentityPubkey) return null;
    return computeSafetyNumber(this.bundle.identityPublicB64, peerIdentityPubkey);
  }

  // ---------- PQ-E2EE Group Epoch Synchronization & Rotation ----------

  private groupKey(nodeId: string, groupId: string) {
    return this.account(nodeId) + ":" + groupId;
  }

  getGroupState(nodeId: string, groupId: string): GroupKeyState | null {
    return this.groups.get(this.groupKey(nodeId, groupId)) ?? null;
  }

  requiresEncryption(nodeId: string, guildId?: string) {
    return !!guildId && !!this.pinnedEncryptedGuilds[nodeId + ":" + guildId];
  }

  async requestGuildAdmission(nodeId: string, guildId: string): Promise<string> {
    await this.ensureDeviceRegistered(nodeId);
    const id = await this.ensureIdentity(nodeId);
    const res = await nodeApi<{status: string}>(nodeId, "/guilds/" + guildId + "/e2ee/admission", "POST", {device_id: id.deviceId});
    const key = "tiscord.e2ee_ticket." + guildId;
    const ticket = sessionStorage.getItem(key);
    if (res.status === "pending" && ticket) {
      sessionStorage.removeItem(key);
      await this.redeemTicket(nodeId, guildId, ticket);
      return "admitted";
    }
    return res.status;
  }

  async redeemTicket(nodeId: string, guildId: string, proof: string) {
    const id = await this.ensureIdentity(nodeId);
    await nodeApi(nodeId, "/guilds/" + guildId + "/e2ee/admissions/" + id.deviceId, "POST", { approve: true, proof });
  }

  private admissionMessage(guildId: string, d: RosterDevice) {
    return ["tiscord-admit-v1", guildId, d.ticket_id, d.user_id, d.device_id, d.identity_pubkey, d.identity_sig].join("\n");
  }

  private checkIdentity(nodeId: string, uid: string, master: string | null, enforce = true) {
    if (!master || b64uDecode(master).length !== 32) throw new Error("Missing master key");
    const fp = sha256Hex(b64uDecode(master)).slice(0, 32);
    this.observePeerIdentity(nodeId, uid, master, fp);
    const trust = this.getPeerTrust(nodeId, uid);
    if (enforce && (!trust || trust.changedWarning || trust.identityPubkey !== master)) {
      throw new Error("Verify the changed identity before sending keys");
    }
  }

  private verifyDevice(nodeId: string, d: RosterDevice, enforce = true) {
    const msg = deviceBindingMessage(d.user_id, d.device_id, d.sign_pubkey, d.xwing_pubkey);
    if (!d.identity_pubkey || !ed25519Verify(d.identity_pubkey, msg, d.identity_sig)) throw new Error("Invalid device binding");
    this.checkIdentity(nodeId, d.user_id, d.identity_pubkey, enforce);
  }

  private async owner(nodeId: string, guildId: string) {
    const node = nodeManager.getNode(nodeId);
    const uid = node?.cachedGuilds.find(g => g.id === guildId)?.owner_id;
    if (!uid) throw new Error("Guild owner identity unavailable");
    const key = "tiscord.owner." + nodeId + "." + guildId;
    const known = localStorage.getItem(key);
    if (known && known !== uid) throw new Error("Guild owner changed. Verify ownership before sharing keys");
    const master = uid === node?.user?.id ? (await this.ensureIdentity(nodeId)).identityPublicB64
      : (await nodeApi<{identity_pubkey: string}>(nodeId, "/e2ee/users/" + uid + "/devices")).identity_pubkey;
    this.checkIdentity(nodeId, uid, master);
    localStorage.setItem(key, uid);
    return { uid, master };
  }

  private verifyRoster(nodeId: string, roster: RosterDevice[], guildId: string | undefined, owner: {uid: string; master: string} | null) {
    if (!roster.length || new Set(roster.map(d => d.device_id)).size !== roster.length) throw new Error("Invalid epoch roster");
    for (const d of roster) {
      this.verifyDevice(nodeId, d);
      if (guildId && (!owner || (d.user_id === owner.uid ? owner.master !== d.identity_pubkey :
          !d.ticket_id || !d.ticket_proof || !ed25519Verify(owner.master, this.admissionMessage(guildId, d), d.ticket_proof)))) {
        throw new Error("Missing or invalid guild owner admission");
      }
    }
  }

  async listGuildDevices(nodeId: string, guildId: string, groupId?: string): Promise<GuildDeviceEntry[]> {
    const query = groupId ? "?group_id=" + encodeURIComponent(groupId) : "";
    const rows = await nodeApi<GuildDeviceEntry[]>(nodeId, "/guilds/" + guildId + "/e2ee/devices" + query);
    for (const r of rows) this.verifyDevice(nodeId, r, !!groupId);
    return rows;
  }

  async signAdmission(nodeId: string, guildId: string, deviceId: string) {
    const target = (await this.listGuildDevices(nodeId, guildId)).find(d => d.device_id === deviceId && d.admission_status === "pending");
    if (!target?.ticket_id) throw new Error("No pending admission");
    this.verifyDevice(nodeId, target);
    const id = await this.ensureIdentity(nodeId);
    return this.signEd25519(id.identitySecretB64, this.admissionMessage(guildId, target));
  }

  async syncGroup(nodeId: string, groupId: string, scope: GroupKeyState["scope"], guildId?: string) {
    const key = this.groupKey(nodeId, groupId);
    const pending = this.syncs.get(key);
    if (pending) return pending;
    const task = this.readGroup(nodeId, groupId, scope, guildId);
    this.syncs.set(key, task);
    try { return await task; } finally { this.syncs.delete(key); }
  }

  private async publishState(id: LocalIdentityBundle, key: string, st: GroupKeyState) {
    if (key !== this.groupKey(st.nodeId, st.groupId)) throw new Error("Account changed");
    const old = this.groups.get(key);
    if (old?.currentEpoch === st.currentEpoch && old.commitHash !== st.commitHash) throw new Error("Conflicting epoch");
    if (old && old.currentEpoch > st.currentEpoch) throw new Error("Stale group state");
    // Retain a bounded encrypted history. A restored device has no access to this cache.
    for (const epoch of Object.keys(st.epochs).map(Number)) {
      if (epoch <= st.currentEpoch - 64) { delete st.epochs[epoch]; delete st.rosters[epoch]; }
    }
    await this.cache(id, "tiscord.epochs." + id.deviceId + "." + key, st);
    this.groups.set(key, st);
    if (old?.currentEpoch !== st.currentEpoch || old.pendingAdmission !== st.pendingAdmission || old.verificationCode !== st.verificationCode) {
      this.emit();
      if (!st.pendingAdmission) this.epochListeners.forEach(fn => fn(st.nodeId, st.groupId, st));
    }
  }

  private async readGroup(
    nodeId: string, groupId: string, scope: GroupKeyState["scope"], guildId?: string, retry = true,
  ): Promise<GroupKeyState> {
    const mapKey = this.groupKey(nodeId, groupId);
    await this.ensureDeviceRegistered(nodeId);
    const id = await this.ensureIdentity(nodeId);
    const previous: GroupKeyState | undefined = this.groups.get(mapKey) ??
      await this.cache(id, "tiscord.epochs." + id.deviceId + "." + mapKey);
    let st: GroupKeyState = previous ?? {
      groupId, nodeId, scope, guildId, currentEpoch: 0, rosterHash: "", commitHash: "", roster: [], rosters: {},
      verificationCode: "", epochs: {}, messagesSinceRotate: 0, lastError: null, pendingAdmission: false,
    };
    if (scope !== "dm" && (!guildId || this.getDowngradeAlert(nodeId, guildId))) throw new Error("Cannot verify guild encryption");
    if (scope !== "dm" && guildId && await this.requestGuildAdmission(nodeId, guildId) !== "admitted") {
      st = { ...st, pendingAdmission: true, lastError: "Waiting for owner approval." };
      await this.publishState(id, mapKey, st);
      return st;
    }
    const res = await nodeApi<{
      exists: boolean; epoch: number; devices: string[];
      commits: Array<{
        epoch: number; committer_user_id: string; committer_device_id: string; prev_epoch_hash: string;
        roster_json: string; roster_hash: string; wraps_hash: string; signature: string;
        xwing_ct: string | null; wrapped_secret: string | null; package_id: string | null; wrap_proofs: string;
      }>;
    }>(nodeId, "/e2ee/groups/" + encodeURIComponent(groupId) + "/state?device_id=" + encodeURIComponent(id.deviceId) + "&since_epoch=" + st.currentEpoch);
    if (res.epoch < st.currentEpoch || (!res.exists && st.currentEpoch)) throw new Error("Epoch rollback detected");
    const owner = guildId && res.commits.length ? await this.owner(nodeId, guildId) : null;
    const consumed: string[] = [];
    for (const c of res.commits) {
      if (c.epoch !== st.currentEpoch + 1 || c.prev_epoch_hash !== st.commitHash ||
          sha256Hex(c.roster_json) !== c.roster_hash || sha256Hex(c.wrap_proofs) !== c.wraps_hash) {
        throw new Error("Invalid epoch chain or key manifest");
      }
      const roster = JSON.parse(c.roster_json) as RosterDevice[];
      this.verifyRoster(nodeId, roster, guildId, owner);
      const signer = roster.find(r => r.device_id === c.committer_device_id && r.user_id === c.committer_user_id);
      const prior = st.roster.find(r => r.device_id === c.committer_device_id);
      const hdr = commitHeaderMessage(groupId, c.epoch, c.prev_epoch_hash, c.roster_hash, c.wraps_hash, c.committer_user_id, c.committer_device_id);
      if (!signer || (prior && prior.sign_pubkey !== signer.sign_pubkey) ||
          (!prior && st.currentEpoch && !guildId && !st.roster.some(r => r.identity_pubkey === signer.identity_pubkey)) ||
          !ed25519Verify(prior?.sign_pubkey ?? signer.sign_pubkey, hdr, c.signature)) {
        throw new Error("Untrusted epoch signer");
      }
      if (groupId.startsWith("dm:") && roster.some(r => !groupId.split(":").slice(1).includes(r.user_id))) throw new Error("Invalid DM participant");
      if (groupId.startsWith("saved:") && roster.some(r => groupId !== "saved:" + r.user_id)) throw new Error("Invalid saved-message participant");
      const mine = roster.find(r => r.device_id === id.deviceId);
      const proofs = c.wrap_proofs.split("\n");
      if (proofs.length !== roster.length || proofs.some((p,i) => p.split(":")[0] !== roster[i].device_id)) throw new Error("Invalid wrap recipients");
      let secret: Uint8Array | undefined;
      if (mine !== undefined) {
        if (mine.identity_pubkey !== id.identityPublicB64 || mine.user_id !== nodeManager.getNode(nodeId)?.user?.id ||
            !c.xwing_ct || !c.wrapped_secret || !proofs.includes([id.deviceId, c.package_id ?? "", sha256Hex(c.xwing_ct + ":" + c.wrapped_secret)].join(":"))) {
          throw new Error("Missing or modified device wrap");
        }
        const seed: string | null = c.package_id ? await this.cache(id, "tiscord.prekey." + c.package_id) : id.deviceXWingSeedB64;
        if (seed) {
          secret = await unwrapEpochSecret(groupId, c.epoch, id.deviceId, seed, c.xwing_ct, c.wrapped_secret);
          if (c.package_id) consumed.push(c.package_id);
        }
      }
      st = { ...st, currentEpoch: c.epoch, commitHash: sha256Hex(c.signature), rosterHash: c.roster_hash, roster,
        verificationCode: secret ? deriveEpochVerificationCode(secret, groupId, c.epoch, c.roster_hash) : "",
        epochs: secret ? { ...st.epochs, [c.epoch]: b64uEncode(secret) } : st.epochs,
        rosters: secret ? { ...st.rosters, [c.epoch]: roster } : st.rosters,
        messagesSinceRotate: 0, pendingAdmission: !secret, lastError: null };
    }
    if (st.currentEpoch !== res.epoch || (res.exists && res.epoch < 1) || (!res.exists && res.commits.length > 0)) throw new Error("Incomplete epoch history");
    if (previous !== st || !this.groups.has(mapKey)) await this.publishState(id, mapKey, st);
    for (const kp of consumed) localStorage.removeItem("tiscord.prekey." + kp);
    if (consumed.length) await this.replenish(nodeId, id, Math.min(8, consumed.length));
    const rosterChanged = !res.exists || JSON.stringify(st.roster.map(d => d.device_id)) !== JSON.stringify(res.devices);
    if (rosterChanged || !st.epochs[st.currentEpoch]) {
      // A new group-DM participant waits for a member of the previous roster to rekey.
      if (st.currentEpoch && !guildId && !st.roster.some(r => r.identity_pubkey === id.identityPublicB64)) return st;
      try { return await this.createEpoch(nodeId, groupId, scope, guildId, true); }
      catch (err) {
        if (retry && (err as {status?: number}).status === 409) return this.readGroup(nodeId, groupId, scope, guildId, false);
        throw err;
      }
    }
    return st;
  }

  async commitNewEpoch(nodeId: string, groupId: string, scope: GroupKeyState["scope"], guildId?: string, reset = false) {
    const st = await this.syncGroup(nodeId, groupId, scope, guildId);
    if (st.pendingAdmission) throw new Error("Device not admitted");
    try { return await this.createEpoch(nodeId, groupId, scope, guildId, reset); }
    catch (err) {
      if ((err as {status?: number}).status === 409) return this.syncGroup(nodeId, groupId, scope, guildId);
      throw err;
    }
  }

  private async createEpoch(nodeId: string, groupId: string, scope: GroupKeyState["scope"], guildId: string | undefined, reset: boolean): Promise<GroupKeyState> {
    const key = this.groupKey(nodeId, groupId);
    const id = await this.ensureIdentity(nodeId);
    const me = nodeManager.getNode(nodeId)?.user?.id;
    const existing = this.groups.get(key);
    if (!existing || !me) throw new Error("Missing session");
    const epoch = existing.currentEpoch + 1;
    let roster: RosterDevice[] = [];
    if (scope === "dm") {
      const users = groupId.startsWith("saved:") ? [me] : groupId.startsWith("gdm:")
        ? (await nodeApi<{members: {id:string}[]}>(nodeId, "/groups/" + groupId.slice(4))).members.map(m => m.id)
        : groupId.split(":").slice(1);
      if (!users.includes(me)) throw new Error("Not a participant");
      for (const uid of users) {
        const res = await nodeApi<{ identity_pubkey: string; devices: Array<RosterDevice & {id: string}> }>(
          nodeId, "/e2ee/users/" + uid + "/devices");
        for (const d of res.devices) {
          if (d.user_id !== uid) throw new Error("Wrong device owner");
          roster.push({ user_id: uid, device_id: d.id, identity_pubkey: res.identity_pubkey, sign_pubkey: d.sign_pubkey,
            xwing_pubkey: d.xwing_pubkey, identity_sig: d.identity_sig });
        }
      }
    } else if (guildId) {
      const dir = await this.listGuildDevices(nodeId, guildId, groupId);
      roster = dir.filter(d => d.admission_status === "admitted").map(d => ({
        user_id: d.user_id, device_id: d.device_id, identity_pubkey: d.identity_pubkey, sign_pubkey: d.sign_pubkey,
        xwing_pubkey: d.xwing_pubkey, identity_sig: d.identity_sig, ticket_id: d.ticket_id, ticket_proof: d.ticket_proof,
      }));
    }
    roster.sort((a,b) => a.device_id < b.device_id ? -1 : a.device_id > b.device_id ? 1 : 0);
    this.verifyRoster(nodeId, roster, guildId, guildId ? await this.owner(nodeId, guildId) : null);
    if (!roster.some(d => d.device_id === id.deviceId && d.user_id === me && d.identity_pubkey === id.identityPublicB64)) {
      throw new Error("This device is not authorized");
    }
    const rosterJson = JSON.stringify(roster);
    const hash = sha256Hex(rosterJson);
    const prev = existing.epochs[existing.currentEpoch];
    const secret = deriveEpochSecret(!reset && prev ? b64uDecode(prev) : null, randomBytes(32), groupId, epoch, hash, existing.commitHash);
    const wraps = await Promise.all(roster.map(async d => {
      const kp = await nodeApi<{one_time: boolean; id: string; device_id: string; xwing_pubkey: string; signature: string; ciphersuite: string}>(
        nodeId, "/e2ee/key-packages/claim", "POST", {device_id: d.device_id});
      if (kp.device_id !== d.device_id || kp.ciphersuite !== CIPHERSUITE_ID ||
        (kp.one_time ? !ed25519Verify(d.sign_pubkey, keyPackageMessage(kp.id, d.device_id, kp.ciphersuite, kp.xwing_pubkey), kp.signature)
                     : kp.xwing_pubkey !== d.xwing_pubkey)) throw new Error("Invalid recipient key package");
      const w = await wrapEpochSecret(groupId, epoch, d.device_id, kp.xwing_pubkey, secret);
      return { target_device_id: d.device_id, package_id: kp.one_time ? kp.id : null, xwing_ct: w.xwingCtB64, wrapped_secret: w.wrappedSecretB64 };
    }));
    const wrapsHash = sha256Hex(wraps.map(w => [w.target_device_id, w.package_id ?? "", sha256Hex(w.xwing_ct + ":" + w.wrapped_secret)].join(":")).join("\n"));
    const header = commitHeaderMessage(groupId, epoch, existing.commitHash, hash, wrapsHash, me, id.deviceId);
    const signature = await this.signEd25519(id.deviceSignSecretB64, header);
    if (this.groupKey(nodeId, groupId) !== key) throw new Error("Account changed");
    await nodeApi(nodeId, "/e2ee/groups/" + encodeURIComponent(groupId) + "/commit", "POST", {
      guild_id: guildId ?? null, scope, epoch, prev_epoch_hash: existing.commitHash, roster_json: rosterJson, roster_hash: hash,
      wraps_hash: wrapsHash, committer_device_id: id.deviceId, signature, wraps,
    });
    const next: GroupKeyState = { ...existing, currentEpoch: epoch, rosterHash: hash, commitHash: sha256Hex(signature),
      roster, rosters: {...existing.rosters, [epoch]: roster}, epochs: {...existing.epochs, [epoch]: b64uEncode(secret)},
      verificationCode: deriveEpochVerificationCode(secret, groupId, epoch, hash), messagesSinceRotate: 0, pendingAdmission: false, lastError: null };
    await this.publishState(id, key, next);
    const used = wraps.find(w => w.target_device_id === id.deviceId)?.package_id;
    if (used) {
      localStorage.removeItem("tiscord.prekey." + used);
      await this.replenish(nodeId, id, 1);
    }
    return next;
  }

  async admitDeviceAndRotate(nodeId: string, guildId: string, deviceId: string, channelIds: string[]) {
    const proof = await this.signAdmission(nodeId, guildId, deviceId);
    await nodeApi(nodeId, "/guilds/" + guildId + "/e2ee/admissions/" + deviceId, "POST", {approve:true, proof});
    await this.rotateGuildPcs(nodeId, guildId, channelIds);
  }

  async rotateGuildPcs(nodeId: string, guildId: string, channelIds: string[]) {
    const groups = new Set(channelIds);
    for (const st of this.groups.values()) {
      if (st.nodeId === nodeId && st.guildId === guildId) groups.add(st.groupId);
    }
    for (const gid of groups) await this.syncGroup(nodeId, gid, gid.startsWith("voice:") ? "voice" : "text", guildId);
  }

  // ---------- Message & Attachment Encryption / Decryption ----------

  async encryptPayloadForGroup(
    nodeId: string,
    groupId: string,
    scope: "text" | "dm",
    payload: InnerMessagePayload,
    guildId?: string,
  ): Promise<{ content: string; encryption_version: 1; e2ee_epoch: number; sender_device_id: string }> {
    if (guildId && this.getDowngradeAlert(nodeId, guildId)) {
      throw new Error("Sending blocked due to E2EE downgrade security alert!");
    }
    const id = await this.ensureIdentity(nodeId);
    const account = this.account(nodeId);
    let st: GroupKeyState = await this.syncGroup(nodeId, groupId, scope, guildId);
    if (st.pendingAdmission || st.currentEpoch === 0 || !st.epochs[st.currentEpoch]) {
      throw new Error("Waiting for device key admission into this encrypted channel");
    }

    // Refresh the epoch after this device sends 50 messages.
    const [lastEpoch, sent] = JSON.parse(localStorage.getItem("tiscord.rotation." + id.deviceId + "." + this.groupKey(nodeId, groupId)) ?? "[]");
    if (lastEpoch === st.currentEpoch) st.messagesSinceRotate = Math.max(st.messagesSinceRotate, sent);
    if (st.messagesSinceRotate >= PQ_AUTO_ROTATE_INTERVAL) {
      st = await this.commitNewEpoch(nodeId, groupId, scope, guildId, false);
    }

    const secret = b64uDecode(st.epochs[st.currentEpoch]);
    const counterKey = `${nodeId}:${groupId}:${st.currentEpoch}`;
    const counter = (this.sendCounters.get(counterKey) ?? 0) + 1;
    this.sendCounters.set(counterKey, counter);

    const env = await encryptGroupMessage(
      secret,
      groupId,
      st.currentEpoch,
      id.deviceId,
      counter,
      JSON.stringify({ ...payload, senderName: nodeManager.getNode(nodeId)?.user?.username }),
    );
    if (account !== this.account(nodeId) || st !== this.getGroupState(nodeId, groupId)) throw new Error("Session or keys changed during send");
    st.messagesSinceRotate += 1;
    localStorage.setItem("tiscord.rotation." + id.deviceId + "." + this.groupKey(nodeId, groupId), JSON.stringify([st.currentEpoch, st.messagesSinceRotate]));
    const author = nodeManager.getNode(nodeId)?.user?.id;
    const sig = await this.signEd25519(id.deviceSignSecretB64, JSON.stringify(["tiscord-message-v1", groupId, author, env.e, env.d, env.c, env.salt, env.n, env.ct]));

    const content = JSON.stringify({ ...env, sig });
    if (content.length > 24_000) throw new Error("The encrypted message is too large. Shorten it or send attachments separately.");
    return {
      content,
      encryption_version: 1,
      e2ee_epoch: st.currentEpoch,
      sender_device_id: id.deviceId,
    };
  }

  async decryptMessageContent(
    nodeId: string,
    groupId: string,
    msgId: string,
    rawContent: string,
    author: string,
    device: string | null | undefined,
    epoch: number | null | undefined,
    scope: "text" | "dm",
    guildId?: string,
    threadId?: string,
  ): Promise<{ ok: true; payload: InnerMessagePayload } | { ok: false; reason: string }> {
    const cacheKey = this.groupKey(nodeId, groupId) + ":" + msgId;
    const digest = sha256Hex(JSON.stringify([rawContent, author, device, epoch, threadId]));
    const cached = this.decryptedCache.get(cacheKey);
    if (cached?.digest === digest) return { ok: true, payload: cached.payload };
    this.decryptedCache.delete(cacheKey);

    let env: EncryptedEnvelope & {sig?: string};
    try {
      env = JSON.parse(rawContent) as EncryptedEnvelope;
      if (env.v !== 1 || env.s !== "XWING" || typeof env.e !== "number") {
        return { ok: false, reason: "Invalid encrypted envelope" };
      }
    } catch {
      return { ok: false, reason: "Malformed encrypted message" };
    }

    let st = this.getGroupState(nodeId, groupId);
    if (!st || env.e > st.currentEpoch) {
      st = await this.syncGroup(nodeId, groupId, scope, guildId).catch(() => st);
    }
    const secretB64 = st?.epochs[env.e];
    if (!secretB64) {
      return {
        ok: false,
        reason: st?.pendingAdmission
          ? "Awaiting key approval from server admin"
          : `Sent in Epoch #${env.e} (key unavailable on this device)`,
      };
    }

    try {
      const signer = st?.rosters[env.e]?.find(d => d.device_id === env.d && d.user_id === author);
      const signed = JSON.stringify(["tiscord-message-v1", groupId, author, env.e, env.d, env.c, env.salt, env.n, env.ct]);
      if (!signer || !env.sig || env.d !== device || env.e !== epoch || !ed25519Verify(signer.sign_pubkey, signed, env.sig)) {
        return {ok:false, reason:"Unverified message author"};
      }
      const pt = await decryptGroupMessage(b64uDecode(secretB64), groupId, env);
      const parsed = JSON.parse(pt) as InnerMessagePayload;
      if (parsed.v !== 1 || typeof parsed.text !== "string" || parsed.threadId !== threadId) {
        return {ok:false,reason:"Invalid message context"};
      }
      this.decryptedCache.set(cacheKey, { digest, payload: parsed });
      return { ok: true, payload: parsed };
    } catch {
      return { ok: false, reason: "Authentication tag mismatch — message tampered or wrong key" };
    }
  }

  getCachedDecrypted(nodeId: string, groupId: string, msgId: string): InnerMessagePayload | null {
    return this.decryptedCache.get(this.groupKey(nodeId, groupId) + ":" + msgId)?.payload ?? null;
  }

  clearSession(nodeId: string) {
    for (const key of this.groups.keys()) if (key.startsWith(nodeId + ":")) this.groups.delete(key);
    for (const key of this.decryptedCache.keys()) if (key.startsWith(nodeId + ":")) this.decryptedCache.delete(key);
    for (const key of this.registeredNodes) if (key.startsWith(nodeId + ":")) this.registeredNodes.delete(key);
    this.bundle = null;
    this.profiles.clear();
    this.emit({ ready: false, keychainBacked: false, recoveryKeySaved: false, identityPublicB64: null, deviceId: null, fingerprint: null });
  }

  async encryptFileForUpload(
    file: File,
    spoiler = false,
  ): Promise<{
    encryptedFile: File;
    meta: Omit<DecryptedAttachmentMeta, "id">;
  }> {
    let raw = new Uint8Array(await file.arrayBuffer());
    let mime = file.type || "application/octet-stream";
    let width: number | null = null;
    let height: number | null = null;
    let thumbhashB64: string | null = null;

    const isGif = mime.toLowerCase() === "image/gif" && String.fromCharCode(...raw.subarray(0, 3)) === "GIF";
    if (/^image\//i.test(mime) || /\.(jpe?g|png|webp|gif|heic|heif|avif|tiff?|bmp|svg)$/i.test(file.name)) {
      if (!/^image\/(png|jpeg|webp|gif)$/i.test(mime) || typeof createImageBitmap !== "function" || typeof document === "undefined") {
        throw new Error("Cannot safely strip image metadata in this browser");
      }
      try {
        const bmp = await createImageBitmap(file);
        try {
          width = bmp.width;
          height = bmp.height;

          // Compute 28-byte ThumbHash locally before encrypting so recipients see instant blur placeholders!
          const scale = Math.min(1, 100 / Math.max(width, height));
          const tw = Math.max(1, Math.min(100, Math.round(width * scale)));
          const th = Math.max(1, Math.min(100, Math.round(height * scale)));
          const thumbCanvas = document.createElement("canvas");
          thumbCanvas.width = tw;
          thumbCanvas.height = th;
          const tctx = thumbCanvas.getContext("2d");
          if (tctx) {
            tctx.drawImage(bmp, 0, 0, tw, th);
            const imgData = tctx.getImageData(0, 0, tw, th);
            const hashBytes = rgbaToThumbHash(tw, th, imgData.data);
            let bin = "";
            for (let i = 0; i < hashBytes.length; i++) bin += String.fromCharCode(hashBytes[i]);
            thumbhashB64 = btoa(bin);
          }

          // Strip EXIF/GPS metadata client-side for static images (keep GIF raw bytes to preserve animation).
          if (!isGif) {
            if (width > 8192 || height > 8192) throw new Error("Image too large");
            const cleanCanvas = document.createElement("canvas");
            cleanCanvas.width = width;
            cleanCanvas.height = height;
            const cctx = cleanCanvas.getContext("2d");
            if (!cctx) throw new Error("Image canvas unavailable");
            cctx.drawImage(bmp, 0, 0);
            const cleanBlob = await new Promise<Blob | null>((resolve) =>
              cleanCanvas.toBlob(resolve, mime, mime === "image/jpeg" ? 0.92 : undefined),
            );
            if (!cleanBlob?.size) throw new Error("Image re-encoding failed");
            raw = new Uint8Array(await cleanBlob.arrayBuffer());
            mime = cleanBlob.type || mime;
          }
        } finally { bmp.close(); }
      } catch {
        throw new Error("Unable to remove image metadata. Upload cancelled.");
      }
    }

    const { ciphertext, keyB64, nonceB64, sha256B64 } = await encryptAttachmentBytes(raw);
    const buf = new ArrayBuffer(ciphertext.byteLength);
    new Uint8Array(buf).set(ciphertext);
    const encryptedFile = new File([buf], "blob.enc", { type: "application/octet-stream" });
    return {
      encryptedFile,
      meta: {
        filename: file.name,
        mime,
        size: raw.byteLength,
        key_b64: keyB64,
        nonce_b64: nonceB64,
        sha256_b64: sha256B64,
        width,
        height,
        thumbhash_b64: thumbhashB64,
        spoiler,
      },
    };
  }

  async decryptAttachmentBlob(encryptedBlob: Blob, meta: DecryptedAttachmentMeta): Promise<Blob> {
    const ct = new Uint8Array(await encryptedBlob.arrayBuffer());
    const pt = await decryptAttachmentBytes(ct, meta.key_b64, meta.nonce_b64, meta.sha256_b64);
    const buf = new ArrayBuffer(pt.byteLength);
    new Uint8Array(buf).set(pt);
    return new Blob([buf], { type: meta.mime || "application/octet-stream" });
  }

  // ---------- LiveKit 256-Bit Voice SFrame Helpers ----------

  async deriveVoiceKeysForChannel(
    nodeId: string,
    channelId: string,
    guildId: string,
    participantUserIds: string[],
  ): Promise<{ epoch: number; verificationCode: string; keys: Map<string, Uint8Array> } | null> {
    const groupId = `voice:${channelId}`;
    const st = await this.syncGroup(nodeId, groupId, "voice", guildId);
    if (st.pendingAdmission || !st.epochs[st.currentEpoch]) return null;
    const secret = b64uDecode(st.epochs[st.currentEpoch]);
    const keys = new Map<string, Uint8Array>();
    const allIds = new Set<string>(st.roster.map((r) => r.user_id));
    if (participantUserIds.some(uid => !allIds.has(uid))) return null;
    for (const uid of allIds) {
      keys.set(uid, deriveVoiceSframeKey(secret, channelId, st.currentEpoch, uid));
    }
    return {
      epoch: st.currentEpoch,
      verificationCode: st.verificationCode,
      keys,
    };
  }
}

export const e2eeManager = new E2eeManager();
export const useE2ee = () => useSyncExternalStore(e2eeManager.subscribe, e2eeManager.getSnapshot);
