//! Tiscord Post-Quantum E2EE & Unified Cryptographic Identity engine (`tiscord-crypto`).
//!
//! Standards-compliant primitives (zero custom math):
//! - Hybrid Post-Quantum KEM: **X-Wing** (`ML-KEM-768` FIPS 203 + `X25519` + `SHA3-256`, IETF draft-06)
//! - Digital Signatures: **Ed25519** (RFC 8032)
//! - Authenticated Encryption: **AES-256-GCM** (256-bit keys → 128-bit post-quantum Grover resistance)
//! - Key Derivation: **HKDF-SHA256** (RFC 5869) & **Argon2id** (RFC 9106 for Zero-Knowledge Recovery Vault)

use aes_gcm::{
    Aes256Gcm, Key, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x_wing::{
    Ciphertext as XWingCiphertext, Decapsulate, DecapsulationKey, Decapsulator, Encapsulate,
    EncapsulationKey, KeyExport,
};
use zeroize::{Zeroize, Zeroizing};

pub const CIPHERSUITE_ID: &str = "TISCORD_PQ_XWING_AES256GCM_SHA256_ED25519";
pub const PADDING_BLOCK_BYTES: usize = 256;
pub const XWING_PK_LEN: usize = 1216;
pub const XWING_CT_LEN: usize = 1120;
pub const XWING_SEED_LEN: usize = 32;
pub const KEY_LEN: usize = 32;
pub const NONCE_LEN: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CryptoError {
    InvalidBase64,
    InvalidLength(&'static str),
    InvalidSignature,
    DecryptionFailed,
    InvalidPadding,
    KeyDerivationFailed,
    RngFailed,
}

impl std::fmt::Display for CryptoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidBase64 => write!(f, "invalid base64url encoding"),
            Self::InvalidLength(m) => write!(f, "invalid length: {m}"),
            Self::InvalidSignature => write!(f, "cryptographic signature verification failed"),
            Self::DecryptionFailed => write!(f, "AEAD authentication/decryption failed"),
            Self::InvalidPadding => write!(f, "invalid message padding"),
            Self::KeyDerivationFailed => write!(f, "key derivation failed"),
            Self::RngFailed => write!(f, "OS CSPRNG failure"),
        }
    }
}

impl std::error::Error for CryptoError {}

pub type CryptoResult<T> = Result<T, CryptoError>;

pub fn b64u_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn b64u_decode(s: &str) -> CryptoResult<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(s.trim())
        .map_err(|_| CryptoError::InvalidBase64)
}

pub fn random_bytes<const N: usize>() -> CryptoResult<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|_| CryptoError::RngFailed)?;
    Ok(buf)
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(data);
    let out = h.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn hkdf_sha256_32(ikm: &[u8], salt: &[u8], info: &[u8]) -> CryptoResult<[u8; 32]> {
    let hk = Hkdf::<Sha256>::new(Some(salt), ikm);
    let mut okm = [0u8; 32];
    hk.expand(info, &mut okm)
        .map_err(|_| CryptoError::KeyDerivationFailed)?;
    Ok(okm)
}

// ---------- Ed25519 Identity & Device Signatures ----------

#[derive(Serialize, Deserialize, Clone)]
pub struct IdentityKeypair {
    pub secret_b64: String,
    pub public_b64: String,
    pub fingerprint: String,
}

impl Drop for IdentityKeypair {
    fn drop(&mut self) {
        self.secret_b64.zeroize();
    }
}

pub fn identity_fingerprint(pubkey_bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(b"tiscord-id-v1:");
    h.update(pubkey_bytes);
    let digest = h.finalize();
    hex_encode(&digest[..16])
}

/// Strictly validates a base64url-encoded 32-byte Ed25519 public key (no whitespace, valid curve point).
pub fn ed25519_validate_public_key(public_b64: &str) -> CryptoResult<()> {
    if public_b64.trim() != public_b64 || public_b64.len() != 43 {
        return Err(CryptoError::InvalidLength("ed25519 public key"));
    }
    let bytes: [u8; 32] = b64u_decode(public_b64)?
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("ed25519 public key"))?;
    VerifyingKey::from_bytes(&bytes)
        .map_err(|_| CryptoError::InvalidLength("ed25519 public key"))?;
    Ok(())
}

pub fn generate_identity_keypair() -> CryptoResult<IdentityKeypair> {
    let seed = Zeroizing::new(random_bytes::<32>()?);
    identity_from_seed(&seed)
}

pub fn identity_from_seed(seed: &[u8; 32]) -> CryptoResult<IdentityKeypair> {
    let sk = SigningKey::from_bytes(seed);
    let pk = sk.verifying_key().to_bytes();
    Ok(IdentityKeypair {
        secret_b64: b64u_encode(seed),
        public_b64: b64u_encode(&pk),
        fingerprint: identity_fingerprint(&pk),
    })
}

pub fn ed25519_sign(secret_b64: &str, message: &[u8]) -> CryptoResult<String> {
    let raw = Zeroizing::new(b64u_decode(secret_b64)?);
    let seed: [u8; 32] = raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("ed25519 secret must be 32 bytes"))?;
    let sk = SigningKey::from_bytes(&seed);
    let sig = sk.sign(message);
    Ok(b64u_encode(&sig.to_bytes()))
}

pub fn ed25519_verify(public_b64: &str, message: &[u8], signature_b64: &str) -> CryptoResult<()> {
    verify_signature(public_b64, message, signature_b64, false)
}

/// Peer keys are persisted as unique credential IDs. Reject aliases and weak keys.
pub fn ed25519_verify_strict(
    public_b64: &str,
    message: &[u8],
    signature_b64: &str,
) -> CryptoResult<()> {
    if public_b64.trim() != public_b64 {
        return Err(CryptoError::InvalidSignature);
    }
    verify_signature(public_b64, message, signature_b64, true)
}

fn verify_signature(
    public_b64: &str,
    message: &[u8],
    signature_b64: &str,
    strict: bool,
) -> CryptoResult<()> {
    let pk_raw = b64u_decode(public_b64)?;
    let pk_arr: [u8; 32] = pk_raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("ed25519 public key must be 32 bytes"))?;
    let vk = VerifyingKey::from_bytes(&pk_arr).map_err(|_| CryptoError::InvalidSignature)?;

    let sig_raw = b64u_decode(signature_b64)?;
    let sig_arr: [u8; 64] = sig_raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("ed25519 signature must be 64 bytes"))?;
    let sig = Signature::from_bytes(&sig_arr);
    if strict {
        vk.verify_strict(message, &sig)
    } else {
        vk.verify(message, &sig)
    }
    .map_err(|_| CryptoError::InvalidSignature)
}

/// Canonical domain-bound auth challenge payload (prevents cross-node signature replay).
pub fn auth_challenge_message(node_id: &str, host: &str, nonce: &str, expires_at: i64) -> String {
    format!("tiscord-auth-v1\n{node_id}\n{host}\n{nonce}\n{expires_at}")
}

/// Canonical device-to-master-identity binding message.
pub fn device_binding_message(
    user_id: &str,
    device_id: &str,
    sign_pubkey: &str,
    xwing_pubkey: &str,
) -> String {
    format!("tiscord-device-v1\n{user_id}\n{device_id}\n{sign_pubkey}\n{xwing_pubkey}")
}

/// Canonical signed PQ KeyPackage message.
pub fn key_package_message(
    id: &str,
    device_id: &str,
    ciphersuite: &str,
    xwing_pubkey: &str,
) -> String {
    format!("tiscord-kp-v1\n{id}\n{device_id}\n{ciphersuite}\n{xwing_pubkey}")
}

/// Canonical commit header signed by the committing device.
pub fn commit_header_message(
    group_id: &str,
    epoch: u64,
    prev_epoch_hash: &str,
    roster_hash: &str,
    wraps_hash: &str,
    committer_user_id: &str,
    committer_device_id: &str,
) -> String {
    format!(
        "tiscord-commit-v1\n{group_id}\n{epoch}\n{prev_epoch_hash}\n{roster_hash}\n{wraps_hash}\n{committer_user_id}\n{committer_device_id}"
    )
}

// ---------- X-Wing Hybrid Post-Quantum KEM (ML-KEM-768 + X25519 + SHA3-256) ----------

#[derive(Serialize, Deserialize, Clone)]
pub struct XWingKeypair {
    pub seed_b64: String,
    pub public_b64: String,
}

impl Drop for XWingKeypair {
    fn drop(&mut self) {
        self.seed_b64.zeroize();
    }
}

pub fn generate_xwing_keypair() -> CryptoResult<XWingKeypair> {
    let seed = Zeroizing::new(random_bytes::<XWING_SEED_LEN>()?);
    xwing_from_seed(&seed)
}

pub fn xwing_from_seed(seed: &[u8; XWING_SEED_LEN]) -> CryptoResult<XWingKeypair> {
    let dk = DecapsulationKey::from(*seed);
    let ek = dk.encapsulation_key();
    let pk_bytes = ek.to_bytes();
    Ok(XWingKeypair {
        seed_b64: b64u_encode(seed),
        public_b64: b64u_encode(&pk_bytes),
    })
}

/// Encapsulate a fresh 32-byte post-quantum hybrid shared secret to `public_b64` (1216 bytes).
/// Returns `(ciphertext_b64 (1120 bytes), shared_secret_32)`.
pub fn xwing_encapsulate(public_b64: &str) -> CryptoResult<(String, Zeroizing<[u8; 32]>)> {
    let raw = b64u_decode(public_b64)?;
    if raw.len() != XWING_PK_LEN {
        return Err(CryptoError::InvalidLength(
            "x-wing public key must be 1216 bytes",
        ));
    }
    let ek = EncapsulationKey::try_from(raw.as_slice())
        .map_err(|_| CryptoError::InvalidLength("invalid x-wing public key"))?;
    let (ct, ss) = ek.encapsulate();
    let mut ss_arr = Zeroizing::new([0u8; 32]);
    ss_arr.copy_from_slice(&ss);
    Ok((b64u_encode(&ct), ss_arr))
}

/// Decapsulate a 1120-byte X-Wing ciphertext with the device's 32-byte seed.
pub fn xwing_decapsulate(
    seed_b64: &str,
    ciphertext_b64: &str,
) -> CryptoResult<Zeroizing<[u8; 32]>> {
    let seed_raw = Zeroizing::new(b64u_decode(seed_b64)?);
    let seed: [u8; XWING_SEED_LEN] = seed_raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("x-wing seed must be 32 bytes"))?;
    let ct_raw = b64u_decode(ciphertext_b64)?;
    let ct_arr: [u8; XWING_CT_LEN] = ct_raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("x-wing ciphertext must be 1120 bytes"))?;

    let dk = DecapsulationKey::from(seed);
    let ct = <&XWingCiphertext>::from(&ct_arr);
    let ss = dk.decapsulate(ct);
    let mut ss_arr = Zeroizing::new([0u8; 32]);
    ss_arr.copy_from_slice(&ss);
    Ok(ss_arr)
}

// ---------- AES-256-GCM AEAD + Epoch Wrapping + Message Envelope ----------

pub fn aes256gcm_encrypt(
    key: &[u8; 32],
    nonce: &[u8; 12],
    aad: &[u8],
    plaintext: &[u8],
) -> CryptoResult<Vec<u8>> {
    let cipher = Aes256Gcm::new(&Key::<Aes256Gcm>::from(*key));
    cipher
        .encrypt(
            &Nonce::from(*nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| CryptoError::DecryptionFailed)
}

pub fn aes256gcm_decrypt(
    key: &[u8; 32],
    nonce: &[u8; 12],
    aad: &[u8],
    ciphertext: &[u8],
) -> CryptoResult<Vec<u8>> {
    let cipher = Aes256Gcm::new(&Key::<Aes256Gcm>::from(*key));
    cipher
        .decrypt(
            &Nonce::from(*nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| CryptoError::DecryptionFailed)
}

/// Bucket-pad plaintext as `[u32_be real_len][plaintext][0x00...]` to a multiple of 256 bytes
/// so database ciphertext sizes don't leak exact message lengths.
pub fn pad_plaintext(plaintext: &[u8]) -> Vec<u8> {
    let raw_len = 4 + plaintext.len();
    let target_len = raw_len.div_ceil(PADDING_BLOCK_BYTES).max(1) * PADDING_BLOCK_BYTES;
    let mut out = vec![0u8; target_len];
    out[..4].copy_from_slice(&(plaintext.len() as u32).to_be_bytes());
    out[4..4 + plaintext.len()].copy_from_slice(plaintext);
    out
}

pub fn unpad_plaintext(padded: &[u8]) -> CryptoResult<Vec<u8>> {
    if padded.len() < 4 {
        return Err(CryptoError::InvalidPadding);
    }
    let len = u32::from_be_bytes([padded[0], padded[1], padded[2], padded[3]]) as usize;
    if 4 + len > padded.len() {
        return Err(CryptoError::InvalidPadding);
    }
    Ok(padded[4..4 + len].to_vec())
}

/// Derive the next 256-bit epoch secret.
/// Pass `prev_epoch = None` when removing a member so removed devices get zero advantage (PCS).
pub fn derive_epoch_secret(
    prev_epoch: Option<&[u8; 32]>,
    fresh_entropy: &[u8; 32],
    group_id: &str,
    epoch: u64,
    roster_hash: &str,
    prev_epoch_hash: &str,
) -> CryptoResult<Zeroizing<[u8; 32]>> {
    let mut ikm = Zeroizing::new(Vec::with_capacity(64));
    let salt: &[u8] = if let Some(prev) = prev_epoch {
        ikm.extend_from_slice(prev);
        ikm.extend_from_slice(fresh_entropy);
        prev_epoch_hash.as_bytes()
    } else {
        ikm.extend_from_slice(fresh_entropy);
        b"tiscord-pcs-reset"
    };
    let info = format!("tiscord-pq-v1-epoch:{group_id}:{epoch}:{roster_hash}");
    let derived = hkdf_sha256_32(&ikm, salt, info.as_bytes())?;
    Ok(Zeroizing::new(derived))
}

/// Wrap an epoch secret for a target device using X-Wing + HKDF-SHA256 + AES-256-GCM.
pub fn wrap_epoch_secret(
    group_id: &str,
    epoch: u64,
    target_device_id: &str,
    target_xwing_pk_b64: &str,
    epoch_secret: &[u8; 32],
) -> CryptoResult<(String, String)> {
    let (xwing_ct_b64, ss) = xwing_encapsulate(target_xwing_pk_b64)?;
    let info = format!("wrap:{group_id}:{epoch}:{target_device_id}");
    let wrap_key = Zeroizing::new(hkdf_sha256_32(
        &*ss,
        b"tiscord-pq-v1-wrap-salt",
        info.as_bytes(),
    )?);
    let nonce = random_bytes::<NONCE_LEN>()?;
    let aad = format!("tiscord-wrap-v1:{group_id}:{epoch}:{target_device_id}");
    let ct = aes256gcm_encrypt(&wrap_key, &nonce, aad.as_bytes(), epoch_secret)?;
    let mut combined = Vec::with_capacity(NONCE_LEN + ct.len());
    combined.extend_from_slice(&nonce);
    combined.extend_from_slice(&ct);
    Ok((xwing_ct_b64, b64u_encode(&combined)))
}

/// Unwrap an epoch secret received in an epoch commit using this device's X-Wing seed.
pub fn unwrap_epoch_secret(
    group_id: &str,
    epoch: u64,
    my_device_id: &str,
    my_xwing_seed_b64: &str,
    xwing_ct_b64: &str,
    wrapped_secret_b64: &str,
) -> CryptoResult<Zeroizing<[u8; 32]>> {
    let ss = xwing_decapsulate(my_xwing_seed_b64, xwing_ct_b64)?;
    let info = format!("wrap:{group_id}:{epoch}:{my_device_id}");
    let wrap_key = Zeroizing::new(hkdf_sha256_32(
        &*ss,
        b"tiscord-pq-v1-wrap-salt",
        info.as_bytes(),
    )?);
    let raw = b64u_decode(wrapped_secret_b64)?;
    if raw.len() <= NONCE_LEN {
        return Err(CryptoError::InvalidLength("wrapped secret too short"));
    }
    let nonce: [u8; NONCE_LEN] = raw[..NONCE_LEN]
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("nonce must be 12 bytes"))?;
    let aad = format!("tiscord-wrap-v1:{group_id}:{epoch}:{my_device_id}");
    let pt = Zeroizing::new(aes256gcm_decrypt(
        &wrap_key,
        &nonce,
        aad.as_bytes(),
        &raw[NONCE_LEN..],
    )?);
    let secret: [u8; 32] = pt
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("unwrapped epoch secret must be 32 bytes"))?;
    Ok(Zeroizing::new(secret))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct EncryptedEnvelope {
    pub v: u8,
    pub s: String,
    pub e: u64,
    pub d: String,
    pub c: u64,
    pub salt: String,
    pub n: String,
    pub ct: String,
}

fn derive_message_key(
    epoch_secret: &[u8; 32],
    group_id: &str,
    epoch: u64,
    sender_device_id: &str,
    counter: u64,
    msg_salt: &[u8],
) -> CryptoResult<Zeroizing<[u8; 32]>> {
    let chain_info = format!("{group_id}:{epoch}:{sender_device_id}");
    let chain_key = Zeroizing::new(hkdf_sha256_32(
        epoch_secret,
        b"tiscord-pq-v1-chain",
        chain_info.as_bytes(),
    )?);
    let msg_info = format!("tiscord-pq-v1-msg:{group_id}:{epoch}:{sender_device_id}:{counter}");
    let key = hkdf_sha256_32(&*chain_key, msg_salt, msg_info.as_bytes())?;
    Ok(Zeroizing::new(key))
}

pub fn encrypt_group_message(
    epoch_secret: &[u8; 32],
    group_id: &str,
    epoch: u64,
    sender_device_id: &str,
    counter: u64,
    plaintext_utf8: &[u8],
) -> CryptoResult<EncryptedEnvelope> {
    let salt = random_bytes::<16>()?;
    let nonce = random_bytes::<NONCE_LEN>()?;
    let key = derive_message_key(
        epoch_secret,
        group_id,
        epoch,
        sender_device_id,
        counter,
        &salt,
    )?;
    let padded = Zeroizing::new(pad_plaintext(plaintext_utf8));
    let aad = format!("tiscord-msg-v1:{group_id}:{epoch}:{sender_device_id}:{counter}");
    let ct = aes256gcm_encrypt(&key, &nonce, aad.as_bytes(), &padded)?;
    Ok(EncryptedEnvelope {
        v: 1,
        s: "XWING".to_string(),
        e: epoch,
        d: sender_device_id.to_string(),
        c: counter,
        salt: b64u_encode(&salt),
        n: b64u_encode(&nonce),
        ct: b64u_encode(&ct),
    })
}

pub fn decrypt_group_message(
    epoch_secret: &[u8; 32],
    group_id: &str,
    env: &EncryptedEnvelope,
) -> CryptoResult<Vec<u8>> {
    if env.v != 1 || env.s != "XWING" {
        return Err(CryptoError::DecryptionFailed);
    }
    let salt = b64u_decode(&env.salt)?;
    let nonce_raw = b64u_decode(&env.n)?;
    let nonce: [u8; NONCE_LEN] = nonce_raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("nonce must be 12 bytes"))?;
    let ct = b64u_decode(&env.ct)?;
    let key = derive_message_key(epoch_secret, group_id, env.e, &env.d, env.c, &salt)?;
    let aad = format!("tiscord-msg-v1:{group_id}:{}:{}:{}", env.e, env.d, env.c);
    let padded = Zeroizing::new(aes256gcm_decrypt(&key, &nonce, aad.as_bytes(), &ct)?);
    unpad_plaintext(&padded)
}

// ---------- LiveKit 256-bit SFrame Key & Safety Numbers ----------

/// Derive a 256-bit AES-GCM SFrame media key for a specific voice participant in an epoch.
pub fn derive_voice_sframe_key(
    epoch_secret: &[u8; 32],
    channel_id: &str,
    epoch: u64,
    participant_user_id: &str,
) -> CryptoResult<Zeroizing<[u8; 32]>> {
    let info = format!("voice:{channel_id}:{epoch}:{participant_user_id}");
    let k = hkdf_sha256_32(epoch_secret, b"tiscord-pq-v1-sframe", info.as_bytes())?;
    Ok(Zeroizing::new(k))
}

/// Format 32 bytes as 6 groups of 5 numeric digits (30 digits) for human out-of-band verification.
fn format_digits_30(bytes: &[u8; 32]) -> String {
    let mut groups = Vec::with_capacity(6);
    for chunk in bytes.as_chunks::<5>().0.iter().take(6) {
        let mut val: u64 = 0;
        for &b in chunk {
            val = (val << 8) | (b as u64);
        }
        groups.push(format!("{:05}", val % 100_000));
    }
    groups.join(" ")
}

/// Encrypt a binary file/attachment with a fresh 256-bit AES-GCM key and return `(ciphertext, key_b64, nonce_b64, sha256_b64)`.
pub fn encrypt_attachment_bytes(
    plaintext: &[u8],
) -> CryptoResult<(Vec<u8>, String, String, String)> {
    let key = Zeroizing::new(random_bytes::<KEY_LEN>()?);
    let nonce = random_bytes::<NONCE_LEN>()?;
    let hash = sha256(plaintext);
    let ct = aes256gcm_encrypt(&key, &nonce, b"tiscord-file-v1", plaintext)?;
    Ok((
        ct,
        b64u_encode(&*key),
        b64u_encode(&nonce),
        b64u_encode(&hash),
    ))
}

/// Decrypt an encrypted attachment blob and verify its SHA-256 plaintext hash.
pub fn decrypt_attachment_bytes(
    ciphertext: &[u8],
    key_b64: &str,
    nonce_b64: &str,
    expected_sha256_b64: &str,
) -> CryptoResult<Vec<u8>> {
    let key_raw = Zeroizing::new(b64u_decode(key_b64)?);
    let key: [u8; KEY_LEN] = key_raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("file key must be 32 bytes"))?;
    let nonce_raw = b64u_decode(nonce_b64)?;
    let nonce: [u8; NONCE_LEN] = nonce_raw
        .as_slice()
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("file nonce must be 12 bytes"))?;
    let pt = aes256gcm_decrypt(&key, &nonce, b"tiscord-file-v1", ciphertext)?;
    let actual = b64u_encode(&sha256(&pt));
    if actual != expected_sha256_b64 {
        return Err(CryptoError::DecryptionFailed);
    }
    Ok(pt)
}

/// Epoch Verification Code (analogous to Discord DAVE voice verification code).
pub fn derive_epoch_verification_code(
    epoch_secret: &[u8; 32],
    group_id: &str,
    epoch: u64,
    roster_hash: &str,
) -> CryptoResult<String> {
    let info = format!("{group_id}:{epoch}:{roster_hash}");
    let bytes = hkdf_sha256_32(epoch_secret, b"tiscord-pq-v1-verify", info.as_bytes())?;
    Ok(format_digits_30(&bytes))
}

/// Symmetric peer-to-peer Safety Number (identical regardless of who computes it).
pub fn compute_safety_number(pubkey_a_b64: &str, pubkey_b_b64: &str) -> CryptoResult<String> {
    let a = b64u_decode(pubkey_a_b64)?;
    let b = b64u_decode(pubkey_b_b64)?;
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    let mut h = Sha256::new();
    h.update(b"tiscord-safety-v1:");
    h.update(&lo);
    h.update(&hi);
    let d1 = h.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&d1);
    Ok(format_digits_30(&arr))
}

// ---------- Zero-Knowledge Encrypted Recovery Vault (Argon2id + AES-256-GCM) ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct VaultKdfParams {
    pub alg: String,
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    pub salt_b64: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct EncryptedVault {
    pub kdf: VaultKdfParams,
    pub ciphertext_b64: String,
}

/// Generate a human-readable 256-bit recovery key (8 groups of 6 uppercase Base32-like chars).
pub fn generate_recovery_key() -> CryptoResult<String> {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Crockford-like (no 0/O/1/I)
    let raw = Zeroizing::new(random_bytes::<48>()?);
    let mut out = String::with_capacity(48 + 7);
    for (i, &b) in raw.iter().enumerate() {
        if i > 0 && i % 6 == 0 {
            out.push('-');
        }
        out.push(ALPHABET[(b as usize) % ALPHABET.len()] as char);
    }
    Ok(out)
}

pub fn encrypt_recovery_vault(
    recovery_key: &str,
    plaintext_json: &[u8],
) -> CryptoResult<EncryptedVault> {
    let salt = random_bytes::<16>()?;
    let m_cost_kib = 32_768; // 32 MiB (strong & fast across Desktop/Web)
    let t_cost = 3;
    let p_cost = 1;
    let params = Params::new(m_cost_kib, t_cost, p_cost, Some(32))
        .map_err(|_| CryptoError::KeyDerivationFailed)?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon
        .hash_password_into(recovery_key.trim().as_bytes(), &salt, &mut *key)
        .map_err(|_| CryptoError::KeyDerivationFailed)?;

    let nonce = random_bytes::<NONCE_LEN>()?;
    let ct = aes256gcm_encrypt(&key, &nonce, b"tiscord-vault-v1", plaintext_json)?;
    let mut blob = Vec::with_capacity(NONCE_LEN + ct.len());
    blob.extend_from_slice(&nonce);
    blob.extend_from_slice(&ct);
    Ok(EncryptedVault {
        kdf: VaultKdfParams {
            alg: "argon2id".to_string(),
            m_cost_kib,
            t_cost,
            p_cost,
            salt_b64: b64u_encode(&salt),
        },
        ciphertext_b64: b64u_encode(&blob),
    })
}

pub fn decrypt_recovery_vault(recovery_key: &str, vault: &EncryptedVault) -> CryptoResult<Vec<u8>> {
    if vault.kdf.alg != "argon2id" {
        return Err(CryptoError::KeyDerivationFailed);
    }
    let salt = b64u_decode(&vault.kdf.salt_b64)?;
    let params = Params::new(
        vault.kdf.m_cost_kib.clamp(8192, 262_144),
        vault.kdf.t_cost.clamp(1, 10),
        vault.kdf.p_cost.clamp(1, 4),
        Some(32),
    )
    .map_err(|_| CryptoError::KeyDerivationFailed)?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon
        .hash_password_into(recovery_key.trim().as_bytes(), &salt, &mut *key)
        .map_err(|_| CryptoError::KeyDerivationFailed)?;

    let blob = b64u_decode(&vault.ciphertext_b64)?;
    if blob.len() <= NONCE_LEN {
        return Err(CryptoError::InvalidLength("vault blob too short"));
    }
    let nonce: [u8; NONCE_LEN] = blob[..NONCE_LEN]
        .try_into()
        .map_err(|_| CryptoError::InvalidLength("vault nonce must be 12 bytes"))?;
    aes256gcm_decrypt(&key, &nonce, b"tiscord-vault-v1", &blob[NONCE_LEN..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xwing_hybrid_kem_roundtrip_and_tamper_resistance() {
        let alice = generate_xwing_keypair().unwrap();
        assert_eq!(b64u_decode(&alice.public_b64).unwrap().len(), XWING_PK_LEN);

        let (ct, ss_sender) = xwing_encapsulate(&alice.public_b64).unwrap();
        assert_eq!(b64u_decode(&ct).unwrap().len(), XWING_CT_LEN);

        let ss_receiver = xwing_decapsulate(&alice.seed_b64, &ct).unwrap();
        assert_eq!(*ss_sender, *ss_receiver);

        // Wrong receiver key yields an unrelated implicit-rejection shared secret.
        let eve = generate_xwing_keypair().unwrap();
        let ss_eve = xwing_decapsulate(&eve.seed_b64, &ct).unwrap();
        assert_ne!(*ss_sender, *ss_eve);
    }

    #[test]
    fn epoch_wrap_message_padding_and_sframe_keys() {
        let bob_xwing = generate_xwing_keypair().unwrap();
        let entropy = random_bytes::<32>().unwrap();
        let epoch_secret =
            derive_epoch_secret(None, &entropy, "chan-1", 1, "rosterhash", "").unwrap();

        let (xct, wrapped) =
            wrap_epoch_secret("chan-1", 1, "dev-bob", &bob_xwing.public_b64, &epoch_secret)
                .unwrap();
        let unwrapped =
            unwrap_epoch_secret("chan-1", 1, "dev-bob", &bob_xwing.seed_b64, &xct, &wrapped)
                .unwrap();
        assert_eq!(*epoch_secret, *unwrapped);

        // Cross-channel replay of wrapped secret must fail AAD check.
        assert!(
            unwrap_epoch_secret(
                "chan-OTHER",
                1,
                "dev-bob",
                &bob_xwing.seed_b64,
                &xct,
                &wrapped
            )
            .is_err()
        );

        // Short & medium messages pad to the exact same 256-byte bucket.
        let env_short =
            encrypt_group_message(&epoch_secret, "chan-1", 1, "dev-alice", 0, b"ok").unwrap();
        let env_med = encrypt_group_message(
            &epoch_secret,
            "chan-1",
            1,
            "dev-alice",
            1,
            b"meet at 9pm tonight in Tehran",
        )
        .unwrap();
        assert_eq!(
            b64u_decode(&env_short.ct).unwrap().len(),
            b64u_decode(&env_med.ct).unwrap().len()
        );

        let pt = decrypt_group_message(&unwrapped, "chan-1", &env_med).unwrap();
        assert_eq!(pt, b"meet at 9pm tonight in Tehran");

        // Cross-channel message replay fails AAD check.
        assert!(decrypt_group_message(&unwrapped, "chan-2", &env_med).is_err());

        // Voice SFrame keys are 256-bit and distinct per user.
        let k_alice = derive_voice_sframe_key(&epoch_secret, "vchan-1", 1, "u-alice").unwrap();
        let k_bob = derive_voice_sframe_key(&epoch_secret, "vchan-1", 1, "u-bob").unwrap();
        assert_ne!(*k_alice, *k_bob);

        let code1 =
            derive_epoch_verification_code(&epoch_secret, "chan-1", 1, "rosterhash").unwrap();
        let code2 = derive_epoch_verification_code(&unwrapped, "chan-1", 1, "rosterhash").unwrap();
        assert_eq!(code1, code2);
        assert_eq!(code1.split(' ').count(), 6);
    }

    #[test]
    fn ed25519_auth_device_binding_safety_number_and_vault() {
        let alice = generate_identity_keypair().unwrap();
        let bob = generate_identity_keypair().unwrap();

        let msg = auth_challenge_message("node-ir", "ir.example.ir", "nonce123", 1999999999);
        let sig = ed25519_sign(&alice.secret_b64, msg.as_bytes()).unwrap();
        ed25519_verify(&alice.public_b64, msg.as_bytes(), &sig).unwrap();
        // Domain binding prevents replay on another node!
        let replay = auth_challenge_message("node-de", "de.example.com", "nonce123", 1999999999);
        assert!(ed25519_verify(&alice.public_b64, replay.as_bytes(), &sig).is_err());

        // Safety numbers are symmetric.
        assert_eq!(
            compute_safety_number(&alice.public_b64, &bob.public_b64).unwrap(),
            compute_safety_number(&bob.public_b64, &alice.public_b64).unwrap()
        );

        // Zero-knowledge recovery vault roundtrip.
        let rk = generate_recovery_key().unwrap();
        let vault = encrypt_recovery_vault(&rk, b"{\"secret\":\"value\"}").unwrap();
        let pt = decrypt_recovery_vault(&rk, &vault).unwrap();
        assert_eq!(pt, b"{\"secret\":\"value\"}");
        assert!(decrypt_recovery_vault("WRONG-KEY-000000", &vault).is_err());
    }

    #[test]
    fn rust_js_noble_xwing_and_ed25519_byte_for_byte_interop() {
        // Golden vector generated by `@noble/post-quantum` (`ml_kem768_x25519`) + `@noble/curves` (`ed25519`) + `@noble/hashes`.
        let seed = [0x42u8; 32];
        let xw = xwing_from_seed(&seed).unwrap();
        let pk_bytes = b64u_decode(&xw.public_b64).unwrap();
        assert_eq!(pk_bytes.len(), 1216);
        assert_eq!(
            hex_encode(&sha256(&pk_bytes)),
            "7d710330a772125b75ce0175d359fb345afef6fa87a47596ccd75116ffb61056"
        );

        let id = identity_from_seed(&seed).unwrap();
        assert_eq!(
            hex_encode(&b64u_decode(&id.public_b64).unwrap()),
            "2152f8d19b791d24453242e15f2eab6cb7cffa7b6a5ed30097960e069881db12"
        );

        // Decapsulate a live X-Wing ciphertext produced by JS `@noble/post-quantum`:
        let js_ct = "pyUn6xhEisMgkkFtEK6f9BP1XDUUcOWLwD-9CIwIAydKhQYR-2XFEV-ASYj21VDlVBdz4p8dYAimZGNzsdQCNlD3cYUeUkXRFR94P7ePJxfKMPYvg3pYOFOvnuzdpo_rg9DAOFeS3y_i6IbIw6Wv_JDqcQtIizgX6YZgRoofj-16lT1vSGH-8ykJF7cG-iSeDkHVlRDFaqS7Jc0AtLPsXI7IUHbyOVEtO2zfCXf5r7KR6XMENHuhaj2iid6NNPRkSp4sVWEJH2hs0scXT_QHoy5OSUBwbPD1EJ6z1bjqZHrEsK9DaojNk7zLTUMwn31zjg5zO4PHmir72Oiu-AU7Kno410y_Aw2bg3oM-uTM0ApI-9-O_VA8HmFr22Xcjhp-cA5fe5rjKD4kKwGCjQ3JL7s0JDI1PSteWHmXjl-KaaWyGF8cAX3BHLG395-5ZUcNec3eY2yqUVgnD-sv-B4WvcMHfL0fWa3pwv55qshzRJ7DB1u4pUKPtS6p18ltNsimTMEx3dQdE_MqgRBSO1EO-vYfvFtjYOTLqLNahFO4-qjf58MBvlWKch5hdCQufeRV04mDeDmGVWNytN3BSM3Mj3_cj1E9IW8DeMrXYF54kvHZsO8tYv5P1-K-oobaZfZL5qLiLQXZG89o5jFOTlpD3_lbQ42RE3vvy6RJPUs7GzUniH0mV0lv_prYoQtHoa4tBZ6edhb-341DUg6xnQHbm3B9iV9faiIfmiz8rcfZeNrW75zgF8gkwrZ0ihFv87dtLWFQgeB5l_49r3rZbPQj_nokAnOoUZS9hB-03xfiECx205w6iKsclfZVeD9DSNKjCqKQKHUBdfXmhx7SxzrBdLHE6fIP4g6DHvhDc76nEPGaNxotlkVTFEuP6BMPR8fj2ZtRkijPCotCvTjjAfikJHrH5lEUTaK_OhwjiGOkwtnPxIq6FvwU5wFpDl3hXj6Ehk1Yq-o-Sr_xz0dDWBgcF00VHxE0-FVqAhbG9SSuFW9RLRqCH3O0ORdIMTDcJwIijJsqLG5EC_um9GwpBVuxdFCLuDVTNBgdzG0ljSee4OeWt_MLFdE-Cpo3DgxEtGFQ6Gj-9qJ1bG_a5ZfQD4om9Pmg8BlbyEZgOuOPOZDG2s-kplJ-fDQPhEkhzlOy3UAr2uTk78LaUALRh9ONzsLwEvVRg_MHQbqsvgFy8JrWtuFASnSWLDJxhF9DLUuNbW1haunhuWV4tPoYLSADNhZBdEnY_DWLo1qq1RYeAdSToOqZv0YruoBW3Dfx3fiboEOim2VwBvbM05DG25H8liMxhD9tq3mIETxG3aEOu-1ErMms6P0YvfQm8faM8BpmOLqUDWcOb78Gg2_kLncJobQJM3_r4MsMDJq8WuCF2n-g0TWQuPe5wzZwOwqEMEhQ0CFXtr1ZGLKOp_5AeDgVdRCLLfzO1z-5zk5_dV_ttJpD3SEj1hlC8DDhk_opuS2EZTH3q0E1WAzvf4NXtVRoJeaeQA";
        let ss = xwing_decapsulate(&xw.seed_b64, js_ct).unwrap();
        assert_eq!(
            hex_encode(&*ss),
            "d72bda978f1dc8d61b764fa9847e301e056268c7229f4ebe9baabe7c21b9727a"
        );

        let sf = derive_voice_sframe_key(&seed, "ch1", 1, "u1").unwrap();
        assert_eq!(
            hex_encode(&*sf),
            "52086731bdad5c7d1a9e939efaf4de5a6f432d7ffa9a43dfd5dd8db480d38a65"
        );
    }
}
