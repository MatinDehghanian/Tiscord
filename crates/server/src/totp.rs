//! RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30-second period) with AES-256-GCM at-rest encryption.
use tiscord_crypto::{
    aes256gcm_decrypt, aes256gcm_encrypt, b64u_decode, b64u_encode, hkdf_sha256_32, random_bytes,
};

pub const PERIOD: u64 = 30;
const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// RFC 3174 SHA-1 (used strictly inside HMAC-SHA1 for RFC 6238 TOTP compatibility).
fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h = [
        0x67452301u32,
        0xEFCDAB89,
        0x98BADCFE,
        0x10325476,
        0xC3D2E1F0,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn hmac_sha1(key: &[u8], msg: &[u8]) -> [u8; 20] {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..20].copy_from_slice(&sha1(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    for b in block {
        inner.push(b ^ 0x36);
    }
    inner.extend_from_slice(msg);
    let inner_hash = sha1(&inner);

    let mut outer = [0u8; 84];
    for i in 0..64 {
        outer[i] = block[i] ^ 0x5c;
    }
    outer[64..].copy_from_slice(&inner_hash);
    sha1(&outer)
}

pub fn hotp(secret: &[u8], counter: u64) -> u32 {
    let mac = hmac_sha1(secret, &counter.to_be_bytes());
    let offset = (mac[19] & 0x0f) as usize;
    let bin = ((u32::from(mac[offset]) & 0x7f) << 24)
        | (u32::from(mac[offset + 1]) << 16)
        | (u32::from(mac[offset + 2]) << 8)
        | u32::from(mac[offset + 3]);
    bin % 1_000_000
}

fn ct_eq_6(a: &[u8], b: &[u8]) -> bool {
    if a.len() != 6 || b.len() != 6 {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..6 {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

/// Verifies a 6-digit TOTP code within ±1 time step, rejecting replayed or older steps.
pub fn verify_code(secret: &[u8], code: &str, unix_now: i64, last_step: i64) -> Option<i64> {
    let clean: String = code
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    if clean.len() != 6 || !clean.bytes().all(|b| b.is_ascii_digit()) || unix_now < 0 {
        return None;
    }
    let current = (unix_now as u64) / PERIOD;
    let mut matched = None;
    for delta in [-1i64, 0, 1] {
        let step = (current as i64) + delta;
        if step <= 0 || step <= last_step {
            continue;
        }
        let expected = format!("{:06}", hotp(secret, step as u64));
        if ct_eq_6(clean.as_bytes(), expected.as_bytes()) {
            matched = Some(step);
        }
    }
    matched
}

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() * 8).div_ceil(5));
    let mut buf = 0u32;
    let mut bits = 0u32;
    for &b in data {
        buf = (buf << 8) | u32::from(b);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(BASE32[((buf >> bits) & 0x1f) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(BASE32[((buf << (5 - bits)) & 0x1f) as usize] as char);
    }
    out
}

pub fn otpauth_uri(issuer: &str, account: &str, secret_base32: &str) -> String {
    let enc = |s: &str| {
        url::form_urlencoded::byte_serialize(s.as_bytes())
            .collect::<String>()
            .replace('+', "%20")
    };
    format!(
        "otpauth://totp/{}:{}?secret={}&issuer={}&algorithm=SHA1&digits=6&period=30",
        enc(issuer),
        enc(account),
        secret_base32,
        enc(issuer)
    )
}

fn wrap_key(jwt_secret: &str) -> Result<[u8; 32], &'static str> {
    hkdf_sha256_32(
        jwt_secret.as_bytes(),
        b"tiscord-admin-totp-salt-v1",
        b"tiscord-admin-totp-aes256gcm-v1",
    )
    .map_err(|_| "failed to derive totp wrap key")
}

pub fn seal_secret(
    jwt_secret: &str,
    user_id: &str,
    raw_secret: &[u8; 20],
) -> Result<(String, String), &'static str> {
    let key = wrap_key(jwt_secret)?;
    let nonce = random_bytes::<12>().map_err(|_| "rng failed")?;
    let ct = aes256gcm_encrypt(&key, &nonce, user_id.as_bytes(), raw_secret)
        .map_err(|_| "totp encrypt failed")?;
    Ok((b64u_encode(&ct), b64u_encode(&nonce)))
}

pub fn open_secret(
    jwt_secret: &str,
    user_id: &str,
    ct_b64: &str,
    nonce_b64: &str,
) -> Result<Vec<u8>, &'static str> {
    let key = wrap_key(jwt_secret)?;
    let ct = b64u_decode(ct_b64).map_err(|_| "invalid totp ciphertext")?;
    let nonce_vec = b64u_decode(nonce_b64).map_err(|_| "invalid totp nonce")?;
    let nonce: [u8; 12] = nonce_vec.try_into().map_err(|_| "invalid nonce len")?;
    aes256gcm_decrypt(&key, &nonce, user_id.as_bytes(), &ct).map_err(|_| "totp decrypt failed")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc4226_hotp_and_rfc6238_totp_vectors() {
        let secret = b"12345678901234567890";
        let expected = [
            755224, 287082, 359152, 969429, 338314, 254676, 287922, 162583, 399871, 520489,
        ];
        for (i, &want) in expected.iter().enumerate() {
            assert_eq!(hotp(secret, i as u64), want, "counter {i}");
        }
        assert_eq!(base32_encode(secret), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");

        // Verify ±1 step tolerance and replay rejection.
        let code_step_2 = format!("{:06}", hotp(secret, 2));
        assert_eq!(verify_code(secret, &code_step_2, 65, 0), Some(2));
        assert_eq!(verify_code(secret, &code_step_2, 65, 2), None); // replay blocked!
        assert_eq!(verify_code(secret, &code_step_2, 95, 0), Some(2)); // previous step accepted
        assert_eq!(verify_code(secret, &code_step_2, 150, 0), None); // too old
    }

    #[test]
    fn seal_and_open_bind_user_id_aad() {
        let raw = [0x42u8; 20];
        let (ct, nonce) = seal_secret("jwt-secret", "user-1", &raw).unwrap();
        assert_eq!(
            open_secret("jwt-secret", "user-1", &ct, &nonce).unwrap(),
            raw
        );
        assert!(open_secret("jwt-secret", "user-2", &ct, &nonce).is_err());
        assert!(open_secret("other-secret", "user-1", &ct, &nonce).is_err());
    }
}
