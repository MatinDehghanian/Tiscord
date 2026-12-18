//! Native Rust Post-Quantum Crypto + OS Keychain storage for Tiscord Desktop (Tauri 2).
//! Secrets are stored in Windows Credential Manager / macOS Keychain / Linux Secret Service.
use keyring::Entry;
use serde::Serialize;
use tiscord_crypto::{
    CIPHERSUITE_ID, b64u_encode, ed25519_sign, generate_identity_keypair, generate_xwing_keypair,
    xwing_decapsulate, xwing_encapsulate,
};

const SERVICE: &str = "tiscord-pq-e2ee";

#[derive(Serialize)]
pub struct NativeCryptoStatus {
    pub native_crypto: bool,
    pub keychain_available: bool,
    pub ciphersuite: &'static str,
}

pub fn status() -> NativeCryptoStatus {
    NativeCryptoStatus {
        native_crypto: true,
        keychain_available: Entry::store_status().is_ok(),
        ciphersuite: CIPHERSUITE_ID,
    }
}

pub fn keychain_get(key: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE, key).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn keychain_set(key: &str, value: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE, key).map_err(|e| e.to_string())?;
    entry.set_password(value).map_err(|e| e.to_string())
}

pub fn keychain_delete(key: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE, key).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(Serialize)]
pub struct NativeIdentityOut {
    pub secret_b64: String,
    pub public_b64: String,
    pub fingerprint: String,
}

pub fn native_generate_identity() -> Result<NativeIdentityOut, String> {
    let kp = generate_identity_keypair().map_err(|e| e.to_string())?;
    Ok(NativeIdentityOut {
        secret_b64: kp.secret_b64.clone(),
        public_b64: kp.public_b64.clone(),
        fingerprint: kp.fingerprint.clone(),
    })
}

#[derive(Serialize)]
pub struct NativeXWingOut {
    pub seed_b64: String,
    pub public_b64: String,
}

pub fn native_generate_xwing() -> Result<NativeXWingOut, String> {
    let kp = generate_xwing_keypair().map_err(|e| e.to_string())?;
    Ok(NativeXWingOut {
        seed_b64: kp.seed_b64.clone(),
        public_b64: kp.public_b64.clone(),
    })
}

#[derive(Serialize)]
pub struct NativeEncapOut {
    pub ciphertext_b64: String,
    pub shared_secret_b64: String,
}

pub fn native_xwing_encapsulate(public_b64: &str) -> Result<NativeEncapOut, String> {
    let (ct, ss) = xwing_encapsulate(public_b64).map_err(|e| e.to_string())?;
    Ok(NativeEncapOut {
        ciphertext_b64: ct,
        shared_secret_b64: b64u_encode(&*ss),
    })
}

pub fn native_xwing_decapsulate(seed_b64: &str, ciphertext_b64: &str) -> Result<String, String> {
    let ss = xwing_decapsulate(seed_b64, ciphertext_b64).map_err(|e| e.to_string())?;
    Ok(b64u_encode(&*ss))
}

pub fn native_ed25519_sign(secret_b64: &str, message: &str) -> Result<String, String> {
    ed25519_sign(secret_b64, message.as_bytes()).map_err(|e| e.to_string())
}

#[cfg(all(test, target_os = "windows"))]
#[test]
fn compact_credential_round_trip() {
    // Isolate the fixture from real account entries.
    let key = format!(
        "roundtrip-{}",
        b64u_encode(&tiscord_crypto::random_bytes::<16>().unwrap())
    );
    let value = "x".repeat(1024);
    keychain_set(&key, &value).unwrap();
    let result = keychain_get(&key);
    keychain_delete(&key).unwrap();
    assert_eq!(result.unwrap(), Some(value));
}
