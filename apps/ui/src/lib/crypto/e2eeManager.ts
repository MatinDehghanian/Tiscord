// Sovereign PQ-E2EE State Manager & Unified Cryptographic Identity Controller.
// - On Tauri Desktop: stores secret keys in OS Native Keychain (Windows Credential Manager / macOS Keychain / Linux Secret Service)
//   and runs X-Wing / Ed25519 natively in Rust (`crates/crypto`).
// - On Web: runs byte-for-byte compatible `@noble/post-quantum` (`ml_kem768_x25519`) + WebCrypto `AES-256-GCM`.
import { useSyncExternalStore } from "react";
import { rgbaToThumbHash } from "thumbhash";

import { type AuthResult, type Guild, nodeApi } from "../api";
import { onAnyNode } from "../events";
import { hostLabelOf, nodeManager } from "../nodes";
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
  text: string;
  attachment?: DecryptedAttachmentMeta | null;
  attachments?: DecryptedAttachmentMeta[];
  mentions?: string[];
}

export interface GroupKeyState {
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
const GROUPS_LS_KEY = "tiscord.e2ee.groups.v1";
const PINNED_GUILDS_LS_KEY = "tiscord.e2ee.pinned_guilds.v1";
const TRUST_LS_KEY = "tiscord.e2ee.trust.v1";
const PQ_AUTO_ROTATE_INTERVAL = 50; // PQ3-style automatic X-Wing ratchet every 50 messages!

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

function canonicalRosterJson(devices: RosterDevice[]): string {
  const sorted = [...devices].sort((a, b) => a.device_id.localeCompare(b.device_id));
  return JSON.stringify(
    sorted.map((d) => ({
      device_id: d.device_id,
      identity_pubkey: d.identity_pubkey ?? null,
      sign_pubkey: d.sign_pubkey,
      user_id: d.user_id,
    })),
  );
}

function computeWrapsHash(wraps: Array<{ target_device_id: string; xwing_ct: string; wrapped_secret: string }>): string {
  const sorted = [...wraps].sort((a, b) => a.target_device_id.localeCompare(b.target_device_id));
  const canonical = sorted.map((w) => `${w.target_device_id}:${w.xwing_ct}:${w.wrapped_secret}`).join("\n");
  return sha256Hex(canonical);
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
  private decryptedCache = new Map<string, InnerMessagePayload>(); // `${nodeId}:${msgId}` -> plaintext payload
  private listeners = new Set<() => void>();
  private epochListeners = new Set<(nodeId: string, groupId: string, state: GroupKeyState) => void>();
  private initPromise: Promise<LocalIdentityBundle> | null = null;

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

    onAnyNode("e2ee.admission_updated", (d: { guild_id: string; device_id: string; status: string }, nodeId: string) => {
      if (d?.status === "admitted" && this.bundle?.deviceId === d.device_id) {
        // Re-sync any cached groups in this guild now that we were admitted.
        for (const st of this.groups.values()) {
          if (st.nodeId === nodeId && st.pendingAdmission) {
            void this.syncGroup(nodeId, st.groupId, st.scope, d.guild_id).catch(() => {});
          }
        }
      }
    });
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
      const gRaw = localStorage.getItem(GROUPS_LS_KEY);
      if (gRaw) {
        const parsed = JSON.parse(gRaw) as Record<string, GroupKeyState>;
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v.groupId === "string") this.groups.set(k, v);
        }
      }
      const pRaw = localStorage.getItem(PINNED_GUILDS_LS_KEY);
      if (pRaw) this.pinnedEncryptedGuilds = JSON.parse(pRaw);
      const tRaw = localStorage.getItem(TRUST_LS_KEY);
      if (tRaw) this.peerTrust = JSON.parse(tRaw);
    } catch {
      /* ignore corrupt local caches */
    }
  }

  private saveGroups() {
    try {
      const obj: Record<string, GroupKeyState> = {};
      for (const [k, v] of this.groups.entries()) obj[k] = v;
      localStorage.setItem(GROUPS_LS_KEY, JSON.stringify(obj));
    } catch {
      /* ignore quota */
    }
  }

  private savePins() {
    try {
      localStorage.setItem(PINNED_GUILDS_LS_KEY, JSON.stringify(this.pinnedEncryptedGuilds));
      localStorage.setItem(TRUST_LS_KEY, JSON.stringify(this.peerTrust));
    } catch {
      /* ignore */
    }
  }

  /** Load or generate local Master Identity + Device PQ keys (OS Keychain on Tauri Desktop). */
  async ensureIdentity(): Promise<LocalIdentityBundle> {
    if (this.bundle) return this.bundle;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._loadOrCreateIdentity();
    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async _loadOrCreateIdentity(): Promise<LocalIdentityBundle> {
    let nativeCrypto = false;
    let keychainBacked = false;
    const t = tauri();

    if (t) {
      try {
        const st = await t.core.invoke<{ native_crypto: boolean; keychain_available: boolean }>("crypto_native_status");
        nativeCrypto = Boolean(st?.native_crypto);
        keychainBacked = Boolean(st?.keychain_available);
        if (keychainBacked) {
          const saved = await t.core.invoke<string | null>("crypto_keychain_get", { key: KEYCHAIN_ENTRY_ID });
          if (saved) {
            const parsed = JSON.parse(saved) as LocalIdentityBundle;
            if (parsed?.identitySecretB64 && parsed?.deviceXWingSeedB64) {
              this.bundle = parsed;
              this.emit({
                ready: true,
                nativeCrypto,
                keychainBacked,
                identityPublicB64: parsed.identityPublicB64,
                fingerprint: parsed.fingerprint,
                deviceId: parsed.deviceId,
              });
              return parsed;
            }
          }
        }
      } catch {
        /* fallback to local storage if OS keychain unavailable */
      }
    }

    try {
      const raw = localStorage.getItem(IDENTITY_LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as LocalIdentityBundle;
        if (parsed?.identitySecretB64 && parsed?.deviceXWingSeedB64) {
          this.bundle = parsed;
          this.emit({
            ready: true,
            nativeCrypto,
            keychainBacked,
            identityPublicB64: parsed.identityPublicB64,
            fingerprint: parsed.fingerprint,
            deviceId: parsed.deviceId,
          });
          return parsed;
        }
      }
    } catch {
      /* regenerate below */
    }

    // Generate brand-new Master Identity (Ed25519) + Device Signing Key + X-Wing PQ KEM keypair.
    let master: { secretB64: string; publicB64: string; fingerprint: string };
    let devSign: { secretB64: string; publicB64: string };
    let devXWing: { seedB64: string; publicB64: string };

    if (t && nativeCrypto) {
      const m = await t.core.invoke<{ secret_b64: string; public_b64: string; fingerprint: string }>("crypto_generate_identity");
      const ds = await t.core.invoke<{ secret_b64: string; public_b64: string }>("crypto_generate_identity");
      const dx = await t.core.invoke<{ seed_b64: string; public_b64: string }>("crypto_generate_xwing");
      master = { secretB64: m.secret_b64, publicB64: m.public_b64, fingerprint: m.fingerprint };
      devSign = { secretB64: ds.secret_b64, publicB64: ds.public_b64 };
      devXWing = { seedB64: dx.seed_b64, publicB64: dx.public_b64 };
    } else {
      master = generateIdentityKeypair();
      devSign = generateIdentityKeypair();
      devXWing = generateXWingKeypair();
    }

    const bundle: LocalIdentityBundle = {
      identitySecretB64: master.secretB64,
      identityPublicB64: master.publicB64,
      fingerprint: master.fingerprint,
      recoveryKey: generateRecoveryKey(),
      deviceId: makeId(),
      deviceLabel: detectDeviceLabel(),
      deviceSignSecretB64: devSign.secretB64,
      deviceSignPublicB64: devSign.publicB64,
      deviceXWingSeedB64: devXWing.seedB64,
      deviceXWingPublicB64: devXWing.publicB64,
    };

    await this.persistBundle(bundle, keychainBacked);
    this.bundle = bundle;
    this.emit({
      ready: true,
      nativeCrypto,
      keychainBacked,
      identityPublicB64: bundle.identityPublicB64,
      fingerprint: bundle.fingerprint,
      deviceId: bundle.deviceId,
    });
    return bundle;
  }

  private async persistBundle(bundle: LocalIdentityBundle, useKeychain: boolean) {
    const serialized = JSON.stringify(bundle);
    const t = tauri();
    if (t && useKeychain) {
      try {
        await t.core.invoke("crypto_keychain_set", { key: KEYCHAIN_ENTRY_ID, value: serialized });
        localStorage.removeItem(IDENTITY_LS_KEY);
        return;
      } catch {
        /* fallback */
      }
    }
    localStorage.setItem(IDENTITY_LS_KEY, serialized);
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

  async authenticateNodeWithKey(nodeId: string, preferredUsername?: string): Promise<AuthResult> {
    const id = await this.ensureIdentity();
    const node = nodeManager.getNode(nodeId);
    if (!node) throw new Error("Node not found");
    const host = hostLabelOf(node.url);

    const ch = await nodeApi<{ nonce: string; node_id: string; host: string; expires_at: number }>(
      nodeId,
      "/auth/key/challenge",
      "POST",
      { identity_pubkey: id.identityPublicB64, host },
    );
    const msg = authChallengeMessage(ch.node_id, ch.host, ch.nonce, ch.expires_at);
    const signature = await this.signEd25519(id.identitySecretB64, msg);
    const res = await nodeApi<AuthResult>(nodeId, "/auth/key/verify", "POST", {
      identity_pubkey: id.identityPublicB64,
      nonce: ch.nonce,
      signature,
      preferred_username: preferredUsername?.trim() || undefined,
    });
    nodeManager.setNodeAuth(nodeId, res.token, res.user);
    await this.ensureDeviceRegistered(nodeId, res.user.id).catch(() => {});
    return res;
  }

  async linkIdentityToNode(nodeId: string): Promise<void> {
    const id = await this.ensureIdentity();
    const node = nodeManager.getNode(nodeId);
    if (!node?.token || !node.user) return;
    const host = hostLabelOf(node.url);

    const ch = await nodeApi<{ nonce: string; node_id: string; host: string; expires_at: number }>(
      nodeId,
      "/auth/key/challenge",
      "POST",
      { identity_pubkey: id.identityPublicB64, host },
    );
    const msg = authChallengeMessage(ch.node_id, ch.host, ch.nonce, ch.expires_at);
    const signature = await this.signEd25519(id.identitySecretB64, msg);
    await nodeApi(nodeId, "/auth/key/link", "POST", {
      identity_pubkey: id.identityPublicB64,
      nonce: ch.nonce,
      signature,
    });
  }

  /** Register this device's Ed25519 + X-Wing PQ public keys on `nodeId` (signed by Master Identity). */
  async ensureDeviceRegistered(nodeId: string, explicitUserId?: string): Promise<void> {
    const node = nodeManager.getNode(nodeId);
    const userId = explicitUserId ?? node?.user?.id;
    if (!node?.token || !userId) return;
    const regKey = `${nodeId}:${userId}`;
    if (this.registeredNodes.has(regKey)) return;

    const id = await this.ensureIdentity();
    // Try linking Master Identity silently if not already linked (ignore 409 if account already has another key).
    await this.linkIdentityToNode(nodeId).catch(() => {});

    const bindMsg = deviceBindingMessage(userId, id.deviceId, id.deviceSignPublicB64, id.deviceXWingPublicB64);
    const identitySig = await this.signEd25519(id.identitySecretB64, bindMsg);

    await nodeApi(nodeId, "/e2ee/devices", "POST", {
      device_id: id.deviceId,
      label: id.deviceLabel,
      sign_pubkey: id.deviceSignPublicB64,
      xwing_pubkey: id.deviceXWingPublicB64,
      identity_sig: identitySig,
    });

    // Upload a small pool of one-time signed X-Wing KeyPackages.
    const packages = [];
    for (let i = 0; i < 5; i++) {
      const kpId = makeId();
      const xw = generateXWingKeypair();
      const sig = await this.signEd25519(
        id.deviceSignSecretB64,
        keyPackageMessage(kpId, id.deviceId, CIPHERSUITE_ID, xw.publicB64),
      );
      packages.push({ id: kpId, xwing_pubkey: xw.publicB64, signature: sig });
    }
    await nodeApi(nodeId, "/e2ee/key-packages", "POST", { device_id: id.deviceId, packages }).catch(() => {});
    this.registeredNodes.add(regKey);
  }

  // ---------- Zero-Knowledge Encrypted Recovery Vault ----------

  async backupVaultToNode(nodeId: string, customRecoveryKey?: string): Promise<void> {
    const id = await this.ensureIdentity();
    const rk = (customRecoveryKey ?? id.recoveryKey).trim();
    const payload = JSON.stringify({
      v: 1,
      identitySecretB64: id.identitySecretB64,
      deviceId: id.deviceId,
      deviceSignSecretB64: id.deviceSignSecretB64,
      deviceXWingSeedB64: id.deviceXWingSeedB64,
    });
    const vault = await encryptRecoveryVault(rk, payload);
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
    const json = await decryptRecoveryVault(recoveryKey, vault);
    const parsed = JSON.parse(json) as {
      identitySecretB64: string;
      deviceId: string;
      deviceSignSecretB64: string;
      deviceXWingSeedB64: string;
    };
    const master = identityFromSeed(b64uDecode(parsed.identitySecretB64));
    const devSign = identityFromSeed(b64uDecode(parsed.deviceSignSecretB64));
    const devXWing = xwingFromSeed(b64uDecode(parsed.deviceXWingSeedB64));
    const restored: LocalIdentityBundle = {
      identitySecretB64: master.secretB64,
      identityPublicB64: master.publicB64,
      fingerprint: master.fingerprint,
      recoveryKey: recoveryKey.trim(),
      deviceId: parsed.deviceId,
      deviceLabel: detectDeviceLabel(),
      deviceSignSecretB64: devSign.secretB64,
      deviceSignPublicB64: devSign.publicB64,
      deviceXWingSeedB64: devXWing.seedB64,
      deviceXWingPublicB64: devXWing.publicB64,
    };
    await this.persistBundle(restored, this.snap.keychainBacked);
    this.bundle = restored;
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
    const key = `${nodeId}:${userId}`;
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
    const key = `${nodeId}:${userId}`;
    if (!this.peerTrust[key]) return;
    this.peerTrust[key] = { ...this.peerTrust[key], verified: true, changedWarning: false };
    const alerts = { ...this.snap.peerKeyAlerts };
    delete alerts[key];
    this.savePins();
    this.emit({ peerKeyAlerts: alerts });
  }

  getPeerTrust(nodeId: string, userId: string): PeerTrustRecord | null {
    return this.peerTrust[`${nodeId}:${userId}`] ?? null;
  }

  getSafetyNumberWith(peerIdentityPubkey: string): string | null {
    if (!this.bundle?.identityPublicB64 || !peerIdentityPubkey) return null;
    return computeSafetyNumber(this.bundle.identityPublicB64, peerIdentityPubkey);
  }

  // ---------- PQ-E2EE Group Epoch Synchronization & Rotation ----------

  getGroupState(nodeId: string, groupId: string): GroupKeyState | null {
    return this.groups.get(`${nodeId}:${groupId}`) ?? null;
  }

  async requestGuildAdmission(nodeId: string, guildId: string): Promise<string> {
    await this.ensureDeviceRegistered(nodeId);
    const id = await this.ensureIdentity();
    let ticket: string | null = null;
    try {
      ticket = sessionStorage.getItem(`tiscord.e2ee_ticket.${guildId}`);
    } catch { /* ignore */ }
    const res = await nodeApi<{ status: string }>(nodeId, `/guilds/${guildId}/e2ee/admission`, "POST", {
      device_id: id.deviceId,
      ticket_proof: ticket ?? undefined,
    });
    return res.status;
  }

  async listGuildDevices(nodeId: string, guildId: string): Promise<GuildDeviceEntry[]> {
    const rows = await nodeApi<GuildDeviceEntry[]>(nodeId, `/guilds/${guildId}/e2ee/devices`);
    for (const r of rows) {
      this.observePeerIdentity(nodeId, r.user_id, r.identity_pubkey, r.fingerprint);
    }
    return rows;
  }

  /** Sync all commits for `groupId`, verify Ed25519 signatures, and decapsulate X-Wing epoch secrets. */
  async syncGroup(
    nodeId: string,
    groupId: string,
    scope: "text" | "voice" | "dm",
    guildId?: string,
  ): Promise<GroupKeyState> {
    await this.ensureDeviceRegistered(nodeId);
    const id = await this.ensureIdentity();
    const mapKey = `${nodeId}:${groupId}`;
    let st: GroupKeyState = this.groups.get(mapKey) ?? {
      groupId,
      nodeId,
      scope,
      currentEpoch: 0,
      rosterHash: "",
      roster: [],
      verificationCode: "",
      epochs: {},
      messagesSinceRotate: 0,
      lastError: null,
      pendingAdmission: false,
    };

    const res = await nodeApi<{
      exists: boolean;
      epoch: number;
      roster_hash?: string;
      commits: Array<{
        id: string;
        epoch: number;
        committer_user_id: string;
        committer_device_id: string;
        prev_epoch_hash: string;
        roster_json: string;
        roster_hash: string;
        wraps_hash: string;
        signature: string;
        xwing_ct: string | null;
        wrapped_secret: string | null;
      }>;
    }>(nodeId, `/e2ee/groups/${encodeURIComponent(groupId)}/state?device_id=${encodeURIComponent(id.deviceId)}&since_epoch=${st.currentEpoch}`);

    if (!res.exists) {
      // Brand-new encrypted group! Try initializing Epoch 1 if we are admitted (e.g. Owner or DM peer).
      if (scope === "dm" || (guildId && (await this.requestGuildAdmission(nodeId, guildId)) === "admitted")) {
        return this.commitNewEpoch(nodeId, groupId, scope, guildId, false);
      }
      st = { ...st, pendingAdmission: true, lastError: "Waiting for an admin to verify and admit your device key." };
      this.groups.set(mapKey, st);
      this.emit();
      return st;
    }

    let updated = false;
    for (const c of res.commits) {
      // 1. Verify roster integrity.
      const computedRosterHash = sha256Hex(c.roster_json);
      if (computedRosterHash !== c.roster_hash) {
        st = { ...st, lastError: `Commit epoch ${c.epoch} failed roster integrity check` };
        continue;
      }
      let roster: RosterDevice[] = [];
      try {
        roster = JSON.parse(c.roster_json) as RosterDevice[];
      } catch {
        continue;
      }

      // 2. Verify committer's Ed25519 signature using their public key from the roster (or prior roster).
      const committerDev =
        roster.find((r) => r.device_id === c.committer_device_id) ??
        st.roster.find((r) => r.device_id === c.committer_device_id);
      if (committerDev) {
        const hdr = commitHeaderMessage(
          groupId,
          c.epoch,
          c.prev_epoch_hash,
          c.roster_hash,
          c.wraps_hash,
          c.committer_user_id,
          c.committer_device_id,
        );
        if (!ed25519Verify(committerDev.sign_pubkey, hdr, c.signature)) {
          st = { ...st, lastError: `SECURITY ALERT: Epoch ${c.epoch} has an invalid Ed25519 commit signature!` };
          continue;
        }
      }

      // 3. Unwrap our device's X-Wing (ML-KEM-768 + X25519) encrypted epoch secret!
      if (c.xwing_ct && c.wrapped_secret) {
        try {
          const epochSecret = await unwrapEpochSecret(
            groupId,
            c.epoch,
            id.deviceId,
            id.deviceXWingSeedB64,
            c.xwing_ct,
            c.wrapped_secret,
          );
          const nextEpochs = { ...st.epochs, [c.epoch]: b64uEncode(epochSecret) };
          const code = deriveEpochVerificationCode(epochSecret, groupId, c.epoch, c.roster_hash);
          st = {
            ...st,
            currentEpoch: Math.max(st.currentEpoch, c.epoch),
            rosterHash: c.roster_hash,
            roster,
            verificationCode: code,
            epochs: nextEpochs,
            pendingAdmission: false,
            lastError: null,
          };
          updated = true;
        } catch (e) {
          st = { ...st, lastError: e instanceof Error ? e.message : "Failed to unwrap X-Wing epoch key" };
        }
      } else {
        // Server has commits, none addressed to our device -> request Zero-Trust admission!
        if (guildId) {
          await this.requestGuildAdmission(nodeId, guildId).catch(() => {});
        }
        st = {
          ...st,
          pendingAdmission: true,
          lastError: "Your device is awaiting key admission from an existing verified member/admin.",
        };
      }
    }

    this.groups.set(mapKey, st);
    if (updated) {
      this.saveGroups();
      this.epochListeners.forEach((fn) => fn(nodeId, groupId, st));
    }
    this.emit();
    return st;
  }

  /**
   * Create & sign the next PQ-E2EE Epoch Commit using X-Wing (`ML-KEM-768 + X25519`) encapsulation
   * for every admitted device. Set `pcsReset = true` when removing/kicking/revoking a device!
   */
  async commitNewEpoch(
    nodeId: string,
    groupId: string,
    scope: "text" | "voice" | "dm",
    guildId?: string,
    pcsReset = false,
  ): Promise<GroupKeyState> {
    await this.ensureDeviceRegistered(nodeId);
    const id = await this.ensureIdentity();
    const node = nodeManager.getNode(nodeId);
    const me = node?.user?.id;
    if (!me) throw new Error("Not authenticated on node");

    const mapKey = `${nodeId}:${groupId}`;
    const existing = this.groups.get(mapKey);
    const nextEpoch = (existing?.currentEpoch ?? 0) + 1;
    const prevEpochSecret =
      !pcsReset && existing && existing.currentEpoch > 0 && existing.epochs[existing.currentEpoch]
        ? b64uDecode(existing.epochs[existing.currentEpoch])
        : null;
    const prevEpochHash = existing?.rosterHash ?? "";

    // Gather authorized target devices (ONLY admitted devices for guilds, or both friends' devices for DM!).
    type TargetDev = {
      user_id: string;
      device_id: string;
      sign_pubkey: string;
      xwing_pubkey: string;
      identity_pubkey: string | null;
    };
    const targets: TargetDev[] = [];

    if (scope === "dm") {
      const seenDevIds = new Set<string>();
      const pushUserDevices = async (uid: string) => {
        const res = await nodeApi<{
          identity_pubkey: string | null;
          fingerprint?: string | null;
          devices: Array<{ id: string; user_id: string; sign_pubkey: string; xwing_pubkey: string }>;
        }>(nodeId, `/e2ee/users/${uid}/devices`);
        if (uid !== me) {
          this.observePeerIdentity(nodeId, uid, res.identity_pubkey, res.fingerprint ?? null);
        }
        for (const d of res.devices) {
          if (seenDevIds.has(d.id)) continue;
          seenDevIds.add(d.id);
          targets.push({
            user_id: d.user_id,
            device_id: d.id,
            sign_pubkey: d.sign_pubkey,
            xwing_pubkey: d.xwing_pubkey,
            identity_pubkey: res.identity_pubkey,
          });
        }
      };

      if (groupId.startsWith("saved:")) {
        await pushUserDevices(me);
      } else if (groupId.startsWith("gdm:")) {
        const gdmId = groupId.slice(4);
        const grp = await nodeApi<{ members: Array<{ id: string }> }>(nodeId, `/groups/${gdmId}`);
        const uids = Array.from(new Set([me, ...(grp.members ?? []).map((m) => m.id)]));
        await Promise.all(uids.map((uid) => pushUserDevices(uid)));
      } else {
        const parts = groupId.split(":");
        const peerId = parts[1] === me ? parts[2] : parts[1];
        await pushUserDevices(me);
        if (peerId && peerId !== me) {
          await pushUserDevices(peerId);
        }
      }
    } else if (guildId) {
      const dir = await this.listGuildDevices(nodeId, guildId);
      for (const d of dir) {
        if (d.admission_status === "admitted" || d.device_id === id.deviceId) {
          targets.push({
            user_id: d.user_id,
            device_id: d.device_id,
            sign_pubkey: d.sign_pubkey,
            xwing_pubkey: d.xwing_pubkey,
            identity_pubkey: d.identity_pubkey,
          });
        }
      }
    }

    // Always ensure our own current device is included.
    if (!targets.some((t) => t.device_id === id.deviceId)) {
      targets.push({
        user_id: me,
        device_id: id.deviceId,
        sign_pubkey: id.deviceSignPublicB64,
        xwing_pubkey: id.deviceXWingPublicB64,
        identity_pubkey: id.identityPublicB64,
      });
    }

    const roster: RosterDevice[] = targets.map((t) => ({
      user_id: t.user_id,
      device_id: t.device_id,
      sign_pubkey: t.sign_pubkey,
      identity_pubkey: t.identity_pubkey,
    }));
    const rosterJson = canonicalRosterJson(roster);
    const rosterHash = sha256Hex(rosterJson);
    const freshEntropy = randomBytes(32);
    const nextSecret = deriveEpochSecret(prevEpochSecret, freshEntropy, groupId, nextEpoch, rosterHash, prevEpochHash);

    // X-Wing (ML-KEM-768 + X25519) wrap next epoch secret individually for every admitted device!
    const wraps = await Promise.all(
      targets.map(async (t) => {
        const w = await wrapEpochSecret(groupId, nextEpoch, t.device_id, t.xwing_pubkey, nextSecret);
        return {
          target_device_id: t.device_id,
          xwing_ct: w.xwingCtB64,
          wrapped_secret: w.wrappedSecretB64,
        };
      }),
    );
    const wrapsHash = computeWrapsHash(wraps);
    const headerMsg = commitHeaderMessage(groupId, nextEpoch, prevEpochHash, rosterHash, wrapsHash, me, id.deviceId);
    const signature = await this.signEd25519(id.deviceSignSecretB64, headerMsg);

    try {
      await nodeApi(nodeId, `/e2ee/groups/${encodeURIComponent(groupId)}/commit`, "POST", {
        guild_id: guildId ?? null,
        scope,
        epoch: nextEpoch,
        prev_epoch_hash: prevEpochHash,
        roster_json: rosterJson,
        roster_hash: rosterHash,
        wraps_hash: wrapsHash,
        committer_device_id: id.deviceId,
        signature,
        wraps,
      });
    } catch (e) {
      const status = (e as { status?: number })?.status;
      if (status === 409) {
        // Another member committed concurrently; sync latest and return.
        return this.syncGroup(nodeId, groupId, scope, guildId);
      }
      throw e;
    }

    const verificationCode = deriveEpochVerificationCode(nextSecret, groupId, nextEpoch, rosterHash);
    const nextState: GroupKeyState = {
      groupId,
      nodeId,
      scope,
      currentEpoch: nextEpoch,
      rosterHash,
      roster,
      verificationCode,
      epochs: { ...(existing?.epochs ?? {}), [nextEpoch]: b64uEncode(nextSecret) },
      messagesSinceRotate: 0,
      lastError: null,
      pendingAdmission: false,
    };
    this.groups.set(mapKey, nextState);
    this.saveGroups();
    this.epochListeners.forEach((fn) => fn(nodeId, groupId, nextState));
    this.emit();
    return nextState;
  }

  /** Approve a pending member/device in an encrypted guild and rotate all active channel epochs so they receive keys! */
  async admitDeviceAndRotate(
    nodeId: string,
    guildId: string,
    targetDeviceId: string,
    channelIds: string[],
  ): Promise<void> {
    await nodeApi(nodeId, `/guilds/${guildId}/e2ee/admissions/${encodeURIComponent(targetDeviceId)}`, "POST", {
      approve: true,
    });
    for (const cid of channelIds) {
      await this.syncGroup(nodeId, cid, "text", guildId).catch(() => {});
      await this.commitNewEpoch(nodeId, cid, "text", guildId, false).catch(() => {});
    }
  }

  /** Reject or kick/ban PCS key rotation across all channels in an encrypted guild. */
  async rotateGuildPcs(nodeId: string, guildId: string, channelIds: string[]): Promise<void> {
    for (const cid of channelIds) {
      await this.syncGroup(nodeId, cid, "text", guildId).catch(() => {});
      await this.commitNewEpoch(nodeId, cid, "text", guildId, true).catch(() => {});
    }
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
    const id = await this.ensureIdentity();
    let st = this.groups.get(`${nodeId}:${groupId}`);
    if (!st || st.currentEpoch === 0 || !st.epochs[st.currentEpoch]) {
      st = await this.syncGroup(nodeId, groupId, scope, guildId);
    }
    if (st.pendingAdmission || st.currentEpoch === 0 || !st.epochs[st.currentEpoch]) {
      throw new Error("Waiting for device key admission into this encrypted channel");
    }

    // PQ3-style continuous post-quantum rekeying every PQ_AUTO_ROTATE_INTERVAL messages!
    if (st.messagesSinceRotate >= PQ_AUTO_ROTATE_INTERVAL) {
      st = await this.commitNewEpoch(nodeId, groupId, scope, guildId, false).catch(() => st!);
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
      JSON.stringify(payload),
    );
    st.messagesSinceRotate += 1;
    this.groups.set(`${nodeId}:${groupId}`, st);

    return {
      content: JSON.stringify(env),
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
    scope: "text" | "dm",
    guildId?: string,
  ): Promise<{ ok: true; payload: InnerMessagePayload } | { ok: false; reason: string }> {
    const cacheKey = `${nodeId}:${msgId}:${rawContent.length}`;
    const cached = this.decryptedCache.get(cacheKey);
    if (cached) return { ok: true, payload: cached };

    let env: EncryptedEnvelope;
    try {
      env = JSON.parse(rawContent) as EncryptedEnvelope;
      if (env.v !== 1 || env.s !== "XWING" || typeof env.e !== "number") {
        return { ok: false, reason: "Invalid encrypted envelope" };
      }
    } catch {
      return { ok: false, reason: "Malformed encrypted message" };
    }

    let st = this.groups.get(`${nodeId}:${groupId}`);
    if (!st || !st.epochs[env.e]) {
      st = await this.syncGroup(nodeId, groupId, scope, guildId).catch(() => st);
    }
    const secretB64 = st?.epochs[env.e];
    if (!secretB64) {
      return {
        ok: false,
        reason: st?.pendingAdmission
          ? "Awaiting key approval from server admin"
          : `Sent in Epoch #${env.e} (before this device joined — Forward Secret)`,
      };
    }

    try {
      const pt = await decryptGroupMessage(b64uDecode(secretB64), groupId, env);
      const parsed = JSON.parse(pt) as InnerMessagePayload;
      this.decryptedCache.set(cacheKey, parsed);
      return { ok: true, payload: parsed };
    } catch {
      return { ok: false, reason: "Authentication tag mismatch — message tampered or wrong key" };
    }
  }

  getCachedDecrypted(nodeId: string, msgId: string): InnerMessagePayload | null {
    for (const [k, v] of this.decryptedCache.entries()) {
      if (k.startsWith(`${nodeId}:${msgId}:`)) return v;
    }
    return null;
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

    if (/^image\/(png|jpeg|webp|gif)$/i.test(mime) && typeof createImageBitmap === "function" && typeof document !== "undefined") {
      try {
        const bmp = await createImageBitmap(file);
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
        if (!/^image\/gif$/i.test(mime) && width <= 8192 && height <= 8192) {
          const cleanCanvas = document.createElement("canvas");
          cleanCanvas.width = width;
          cleanCanvas.height = height;
          const cctx = cleanCanvas.getContext("2d");
          if (cctx) {
            cctx.drawImage(bmp, 0, 0);
            const cleanBlob = await new Promise<Blob | null>((resolve) =>
              cleanCanvas.toBlob(resolve, mime, mime === "image/jpeg" ? 0.92 : undefined),
            );
            if (cleanBlob && cleanBlob.size > 0) {
              raw = new Uint8Array(await cleanBlob.arrayBuffer());
              mime = cleanBlob.type || mime;
            }
          }
        }
        bmp.close();
      } catch {
        /* fallback to raw file bytes if browser image decode fails */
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
    let st = await this.syncGroup(nodeId, groupId, "voice", guildId).catch(() => null);
    if (!st || st.currentEpoch === 0 || !st.epochs[st.currentEpoch]) {
      st = await this.commitNewEpoch(nodeId, groupId, "voice", guildId, false).catch(() => null);
    }
    if (!st || st.currentEpoch === 0 || !st.epochs[st.currentEpoch]) return null;

    const secret = b64uDecode(st.epochs[st.currentEpoch]);
    const keys = new Map<string, Uint8Array>();
    const allIds = new Set<string>([...participantUserIds, ...st.roster.map((r) => r.user_id)]);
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
