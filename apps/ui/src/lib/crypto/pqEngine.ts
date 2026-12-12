// Tiscord Post-Quantum E2EE & Unified Cryptographic Identity Engine (TypeScript / WebCrypto + @noble/post-quantum).
// 100% wire-compatible with Rust `crates/crypto` (`TISCORD_PQ_XWING_AES256GCM_SHA256_ED25519`).
//
// Primitives:
// - Hybrid Post-Quantum KEM: X-Wing (`ML-KEM-768` FIPS 203 + `X25519` + `SHA3-256`, IETF draft-06)
// - Digital Signatures: Ed25519 (RFC 8032)
// - Authenticated Encryption: AES-256-GCM (WebCrypto hardware-accelerated, 256-bit key = 128-bit PQ security)
// - Key Derivation: HKDF-SHA256 (RFC 5869) & Argon2id (RFC 9106)
import { ed25519 } from "@noble/curves/ed25519.js";
import { argon2id } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";

export const CIPHERSUITE_ID = "TISCORD_PQ_XWING_AES256GCM_SHA256_ED25519";
export const PADDING_BLOCK_BYTES = 256;
export const XWING_PK_LEN = 1216;
export const XWING_CT_LEN = 1120;
export const XWING_SEED_LEN = 32;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function b64uDecode(s: string): Uint8Array {
  const clean = s.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hexEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len);
  crypto.getRandomValues(out);
  return out;
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return sha256(data);
}

export function sha256Hex(data: string | Uint8Array): string {
  return hexEncode(sha256(typeof data === "string" ? enc.encode(data) : data));
}

export function hkdfSha256(ikm: Uint8Array, salt: Uint8Array | string, info: Uint8Array | string, length = 32): Uint8Array {
  const saltBytes = typeof salt === "string" ? enc.encode(salt) : salt;
  const infoBytes = typeof info === "string" ? enc.encode(info) : info;
  return hkdf(sha256, ikm, saltBytes, infoBytes, length);
}

function asBuffer(bytes: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}

// ---------- Ed25519 Identity & Device Signatures ----------

export interface IdentityKeypair {
  secretB64: string;
  publicB64: string;
  fingerprint: string;
}

export function identityFingerprint(pubkeyBytes: Uint8Array): string {
  const prefix = enc.encode("tiscord-id-v1:");
  const buf = new Uint8Array(prefix.length + pubkeyBytes.length);
  buf.set(prefix, 0);
  buf.set(pubkeyBytes, prefix.length);
  return hexEncode(sha256(buf).subarray(0, 16));
}

export function identityFromSeed(seed: Uint8Array): IdentityKeypair {
  if (seed.length !== 32) throw new Error("Ed25519 seed must be 32 bytes");
  const pub = ed25519.getPublicKey(seed);
  return {
    secretB64: b64uEncode(seed),
    publicB64: b64uEncode(pub),
    fingerprint: identityFingerprint(pub),
  };
}

export function generateIdentityKeypair(): IdentityKeypair {
  return identityFromSeed(randomBytes(32));
}

export function ed25519Sign(secretB64: string, message: Uint8Array | string): string {
  const sk = b64uDecode(secretB64);
  const msg = typeof message === "string" ? enc.encode(message) : message;
  const sig = ed25519.sign(msg, sk);
  return b64uEncode(sig);
}

export function ed25519Verify(publicB64: string, message: Uint8Array | string, signatureB64: string): boolean {
  try {
    const pk = b64uDecode(publicB64);
    const sig = b64uDecode(signatureB64);
    const msg = typeof message === "string" ? enc.encode(message) : message;
    return ed25519.verify(sig, msg, pk);
  } catch {
    return false;
  }
}

export function authChallengeMessage(nodeId: string, host: string, nonce: string, expiresAt: number): string {
  return `tiscord-auth-v1\n${nodeId}\n${host}\n${nonce}\n${expiresAt}`;
}

export function deviceBindingMessage(
  userId: string,
  deviceId: string,
  signPubkey: string,
  xwingPubkey: string,
): string {
  return `tiscord-device-v1\n${userId}\n${deviceId}\n${signPubkey}\n${xwingPubkey}`;
}

export function keyPackageMessage(id: string, deviceId: string, ciphersuite: string, xwingPubkey: string): string {
  return `tiscord-kp-v1\n${id}\n${deviceId}\n${ciphersuite}\n${xwingPubkey}`;
}

export function commitHeaderMessage(
  groupId: string,
  epoch: number,
  prevEpochHash: string,
  rosterHash: string,
  wrapsHash: string,
  committerUserId: string,
  committerDeviceId: string,
): string {
  return `tiscord-commit-v1\n${groupId}\n${epoch}\n${prevEpochHash}\n${rosterHash}\n${wrapsHash}\n${committerUserId}\n${committerDeviceId}`;
}

// ---------- X-Wing Hybrid Post-Quantum KEM (ML-KEM-768 + X25519 + SHA3-256) ----------

export interface XWingKeypair {
  seedB64: string;
  publicB64: string;
}

export function xwingFromSeed(seed: Uint8Array): XWingKeypair {
  if (seed.length !== XWING_SEED_LEN) throw new Error("X-Wing seed must be 32 bytes");
  const { publicKey } = ml_kem768_x25519.keygen(seed);
  return {
    seedB64: b64uEncode(seed),
    publicB64: b64uEncode(publicKey),
  };
}

export function generateXWingKeypair(): XWingKeypair {
  return xwingFromSeed(randomBytes(XWING_SEED_LEN));
}

export function xwingEncapsulate(publicB64: string): { ciphertextB64: string; sharedSecret: Uint8Array } {
  const pk = b64uDecode(publicB64);
  if (pk.length !== XWING_PK_LEN) throw new Error("X-Wing public key must be 1216 bytes");
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(pk);
  return { ciphertextB64: b64uEncode(cipherText), sharedSecret };
}

export function xwingDecapsulate(seedB64: string, ciphertextB64: string): Uint8Array {
  const seed = b64uDecode(seedB64);
  const ct = b64uDecode(ciphertextB64);
  if (seed.length !== XWING_SEED_LEN) throw new Error("X-Wing seed must be 32 bytes");
  if (ct.length !== XWING_CT_LEN) throw new Error("X-Wing ciphertext must be 1120 bytes");
  const { secretKey } = ml_kem768_x25519.keygen(seed);
  return ml_kem768_x25519.decapsulate(ct, secretKey);
}

// ---------- AES-256-GCM AEAD + Epoch Wrapping + Message Envelope ----------

export async function aes256GcmEncrypt(
  keyBytes: Uint8Array,
  nonce: Uint8Array,
  aad: Uint8Array | string,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", asBuffer(keyBytes), { name: "AES-GCM" }, false, ["encrypt"]);
  const aadBytes = typeof aad === "string" ? enc.encode(aad) : aad;
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: asBuffer(nonce), additionalData: asBuffer(aadBytes) },
    key,
    asBuffer(plaintext),
  );
  return new Uint8Array(ct);
}

export async function aes256GcmDecrypt(
  keyBytes: Uint8Array,
  nonce: Uint8Array,
  aad: Uint8Array | string,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", asBuffer(keyBytes), { name: "AES-GCM" }, false, ["decrypt"]);
  const aadBytes = typeof aad === "string" ? enc.encode(aad) : aad;
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: asBuffer(nonce), additionalData: asBuffer(aadBytes) },
    key,
    asBuffer(ciphertext),
  );
  return new Uint8Array(pt);
}

export function padPlaintext(plaintext: Uint8Array): Uint8Array {
  const rawLen = 4 + plaintext.length;
  const targetLen = Math.max(1, Math.ceil(rawLen / PADDING_BLOCK_BYTES)) * PADDING_BLOCK_BYTES;
  const out = new Uint8Array(targetLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, plaintext.length, false);
  out.set(plaintext, 4);
  return out;
}

export function unpadPlaintext(padded: Uint8Array): Uint8Array {
  if (padded.length < 4) throw new Error("Invalid message padding");
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const len = view.getUint32(0, false);
  if (4 + len > padded.length) throw new Error("Invalid message padding length");
  return padded.subarray(4, 4 + len);
}

export function deriveEpochSecret(
  prevEpoch: Uint8Array | null,
  freshEntropy: Uint8Array,
  groupId: string,
  epoch: number,
  rosterHash: string,
  prevEpochHash: string,
): Uint8Array {
  let ikm: Uint8Array;
  let salt: string;
  if (prevEpoch) {
    ikm = new Uint8Array(prevEpoch.length + freshEntropy.length);
    ikm.set(prevEpoch, 0);
    ikm.set(freshEntropy, prevEpoch.length);
    salt = prevEpochHash;
  } else {
    ikm = freshEntropy;
    salt = "tiscord-pcs-reset";
  }
  const info = `tiscord-pq-v1-epoch:${groupId}:${epoch}:${rosterHash}`;
  return hkdfSha256(ikm, salt, info, 32);
}

export async function wrapEpochSecret(
  groupId: string,
  epoch: number,
  targetDeviceId: string,
  targetXWingPkB64: string,
  epochSecret: Uint8Array,
): Promise<{ xwingCtB64: string; wrappedSecretB64: string }> {
  const { ciphertextB64, sharedSecret } = xwingEncapsulate(targetXWingPkB64);
  const info = `wrap:${groupId}:${epoch}:${targetDeviceId}`;
  const wrapKey = hkdfSha256(sharedSecret, "tiscord-pq-v1-wrap-salt", info, 32);
  const nonce = randomBytes(12);
  const aad = `tiscord-wrap-v1:${groupId}:${epoch}:${targetDeviceId}`;
  const ct = await aes256GcmEncrypt(wrapKey, nonce, aad, epochSecret);
  const combined = new Uint8Array(12 + ct.length);
  combined.set(nonce, 0);
  combined.set(ct, 12);
  return { xwingCtB64: ciphertextB64, wrappedSecretB64: b64uEncode(combined) };
}

export async function unwrapEpochSecret(
  groupId: string,
  epoch: number,
  myDeviceId: string,
  myXWingSeedB64: string,
  xwingCtB64: string,
  wrappedSecretB64: string,
): Promise<Uint8Array> {
  const ss = xwingDecapsulate(myXWingSeedB64, xwingCtB64);
  const info = `wrap:${groupId}:${epoch}:${myDeviceId}`;
  const wrapKey = hkdfSha256(ss, "tiscord-pq-v1-wrap-salt", info, 32);
  const raw = b64uDecode(wrappedSecretB64);
  if (raw.length <= 12) throw new Error("Wrapped epoch secret too short");
  const nonce = raw.subarray(0, 12);
  const ct = raw.subarray(12);
  const aad = `tiscord-wrap-v1:${groupId}:${epoch}:${myDeviceId}`;
  const pt = await aes256GcmDecrypt(wrapKey, nonce, aad, ct);
  if (pt.length !== 32) throw new Error("Invalid unwrapped epoch secret length");
  return pt;
}

export interface EncryptedEnvelope {
  v: 1;
  s: "XWING";
  e: number;
  d: string;
  c: number;
  salt: string;
  n: string;
  ct: string;
}

function deriveMessageKey(
  epochSecret: Uint8Array,
  groupId: string,
  epoch: number,
  senderDeviceId: string,
  counter: number,
  msgSalt: Uint8Array,
): Uint8Array {
  const chainKey = hkdfSha256(epochSecret, "tiscord-pq-v1-chain", `${groupId}:${epoch}:${senderDeviceId}`, 32);
  return hkdfSha256(chainKey, msgSalt, `tiscord-pq-v1-msg:${groupId}:${epoch}:${senderDeviceId}:${counter}`, 32);
}

export async function encryptGroupMessage(
  epochSecret: Uint8Array,
  groupId: string,
  epoch: number,
  senderDeviceId: string,
  counter: number,
  plaintextUtf8: string,
): Promise<EncryptedEnvelope> {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = deriveMessageKey(epochSecret, groupId, epoch, senderDeviceId, counter, salt);
  const padded = padPlaintext(enc.encode(plaintextUtf8));
  const aad = `tiscord-msg-v1:${groupId}:${epoch}:${senderDeviceId}:${counter}`;
  const ct = await aes256GcmEncrypt(key, nonce, aad, padded);
  return {
    v: 1,
    s: "XWING",
    e: epoch,
    d: senderDeviceId,
    c: counter,
    salt: b64uEncode(salt),
    n: b64uEncode(nonce),
    ct: b64uEncode(ct),
  };
}

export async function decryptGroupMessage(
  epochSecret: Uint8Array,
  groupId: string,
  env: EncryptedEnvelope,
): Promise<string> {
  if (env.v !== 1 || env.s !== "XWING") throw new Error("Unsupported encryption envelope");
  const salt = b64uDecode(env.salt);
  const nonce = b64uDecode(env.n);
  const ct = b64uDecode(env.ct);
  const key = deriveMessageKey(epochSecret, groupId, env.e, env.d, env.c, salt);
  const aad = `tiscord-msg-v1:${groupId}:${env.e}:${env.d}:${env.c}`;
  const padded = await aes256GcmDecrypt(key, nonce, aad, ct);
  return dec.decode(unpadPlaintext(padded));
}

// ---------- Attachment Encryption (AES-256-GCM + SHA-256) ----------

export async function encryptAttachmentBytes(plaintext: Uint8Array): Promise<{
  ciphertext: Uint8Array;
  keyB64: string;
  nonceB64: string;
  sha256B64: string;
}> {
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const hash = sha256(plaintext);
  const ciphertext = await aes256GcmEncrypt(key, nonce, "tiscord-file-v1", plaintext);
  return {
    ciphertext,
    keyB64: b64uEncode(key),
    nonceB64: b64uEncode(nonce),
    sha256B64: b64uEncode(hash),
  };
}

export async function decryptAttachmentBytes(
  ciphertext: Uint8Array,
  keyB64: string,
  nonceB64: string,
  expectedSha256B64: string,
): Promise<Uint8Array> {
  const key = b64uDecode(keyB64);
  const nonce = b64uDecode(nonceB64);
  const pt = await aes256GcmDecrypt(key, nonce, "tiscord-file-v1", ciphertext);
  const actual = b64uEncode(sha256(pt));
  if (actual !== expectedSha256B64) throw new Error("Attachment SHA-256 integrity check failed");
  return pt;
}

// ---------- LiveKit 256-bit SFrame Key & Safety Numbers ----------

export function deriveVoiceSframeKey(
  epochSecret: Uint8Array,
  channelId: string,
  epoch: number,
  participantUserId: string,
): Uint8Array {
  return hkdfSha256(epochSecret, "tiscord-pq-v1-sframe", `voice:${channelId}:${epoch}:${participantUserId}`, 32);
}

function formatDigits30(bytes: Uint8Array): string {
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) {
    let val = 0n;
    for (let j = 0; j < 5; j++) {
      val = (val << 8n) | BigInt(bytes[i * 5 + j]);
    }
    groups.push((val % 100_000n).toString().padStart(5, "0"));
  }
  return groups.join(" ");
}

export function deriveEpochVerificationCode(
  epochSecret: Uint8Array,
  groupId: string,
  epoch: number,
  rosterHash: string,
): string {
  const bytes = hkdfSha256(epochSecret, "tiscord-pq-v1-verify", `${groupId}:${epoch}:${rosterHash}`, 32);
  return formatDigits30(bytes);
}

export function computeSafetyNumber(pubkeyAB64: string, pubkeyBB64: string): string {
  const a = b64uDecode(pubkeyAB64);
  const b = b64uDecode(pubkeyBB64);
  let cmp = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      cmp = a[i] - b[i];
      break;
    }
  }
  if (cmp === 0) cmp = a.length - b.length;
  const lo = cmp <= 0 ? a : b;
  const hi = cmp <= 0 ? b : a;
  const prefix = enc.encode("tiscord-safety-v1:");
  const buf = new Uint8Array(prefix.length + lo.length + hi.length);
  buf.set(prefix, 0);
  buf.set(lo, prefix.length);
  buf.set(hi, prefix.length + lo.length);
  return formatDigits30(sha256(buf));
}

// ---------- Zero-Knowledge Recovery Vault (Argon2id + AES-256-GCM) ----------

export interface VaultKdfParams {
  alg: "argon2id";
  m_cost_kib: number;
  t_cost: number;
  p_cost: number;
  salt_b64: string;
}

export interface EncryptedVault {
  kdf: VaultKdfParams;
  ciphertext_b64: string;
}

export function generateRecoveryKey(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const raw = randomBytes(48);
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (i > 0 && i % 6 === 0) out += "-";
    out += alphabet[raw[i] % alphabet.length];
  }
  return out;
}

export async function encryptRecoveryVault(recoveryKey: string, plaintextJson: string): Promise<EncryptedVault> {
  const salt = randomBytes(16);
  const m_cost_kib = 32_768;
  const t_cost = 3;
  const p_cost = 1;
  const key = argon2id(enc.encode(recoveryKey.trim()), salt, { m: m_cost_kib, t: t_cost, p: p_cost, dkLen: 32 });
  const nonce = randomBytes(12);
  const ct = await aes256GcmEncrypt(key, nonce, "tiscord-vault-v1", enc.encode(plaintextJson));
  const blob = new Uint8Array(12 + ct.length);
  blob.set(nonce, 0);
  blob.set(ct, 12);
  return {
    kdf: { alg: "argon2id", m_cost_kib, t_cost, p_cost, salt_b64: b64uEncode(salt) },
    ciphertext_b64: b64uEncode(blob),
  };
}

export async function decryptRecoveryVault(recoveryKey: string, vault: EncryptedVault): Promise<string> {
  if (vault.kdf.alg !== "argon2id") throw new Error("Unsupported vault KDF");
  const salt = b64uDecode(vault.kdf.salt_b64);
  const m = Math.min(262_144, Math.max(8192, vault.kdf.m_cost_kib));
  const t = Math.min(10, Math.max(1, vault.kdf.t_cost));
  const p = Math.min(4, Math.max(1, vault.kdf.p_cost));
  const key = argon2id(enc.encode(recoveryKey.trim()), salt, { m, t, p, dkLen: 32 });
  const blob = b64uDecode(vault.ciphertext_b64);
  if (blob.length <= 12) throw new Error("Vault ciphertext too short");
  const pt = await aes256GcmDecrypt(key, blob.subarray(0, 12), "tiscord-vault-v1", blob.subarray(12));
  return dec.decode(pt);
}
