use std::{
    fs::OpenOptions,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const LOG_FILE: &str = "tiscord.log";
const LOG_BACKUP: &str = "tiscord.log.1";
const MAX_LOG_BYTES: u64 = 256 * 1024;

static LOG_LOCK: Mutex<()> = Mutex::new(());

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Redacts JWTs, bot tokens, auth headers, URL secrets, PEM private keys, JSON/KV secrets,
/// recovery codes, and message bodies before writing or exporting logs.
pub fn redact_sensitive(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_pem_key = false;
    for line in input.lines() {
        if !out.is_empty() {
            out.push('\n');
        }
        let upper = line.to_ascii_uppercase();
        if upper.contains("-----BEGIN ") && upper.contains("PRIVATE KEY-----") {
            in_pem_key = true;
            out.push_str("[REDACTED_PRIVATE_KEY]");
            continue;
        }
        if in_pem_key {
            if upper.contains("-----END ") && upper.contains("PRIVATE KEY-----") {
                in_pem_key = false;
            }
            continue;
        }
        out.push_str(&redact_line(line));
    }
    if input.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn is_b64url_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+' | b'/' | b'=')
}

fn redact_embedded_patterns(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < bytes.len() {
        // Embedded JWT anywhere (including inside quotes): eyJ<b64>.<b64>.<b64>
        if bytes[i..].starts_with(b"eyJ") {
            let mut j = i;
            let mut dots = 0usize;
            while j < bytes.len() && (is_b64url_char(bytes[j]) || bytes[j] == b'.') {
                if bytes[j] == b'.' {
                    dots += 1;
                }
                j += 1;
            }
            if dots >= 2 && j - i >= 16 {
                out.push_str("[REDACTED_JWT]");
                i = j;
                continue;
            }
        }
        // Embedded bot token anywhere: tbot_<chars>
        if bytes[i..].starts_with(b"tbot_") {
            let mut j = i + 5;
            while j < bytes.len() && is_token_char(bytes[j]) {
                j += 1;
            }
            if j > i + 5 {
                out.push_str("[REDACTED_BOT_TOKEN]");
                i = j;
                continue;
            }
        }
        let ch = line[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_auth_schemes(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < bytes.len() {
        let rest = &line[i..];
        let lower_prefix: String = rest
            .chars()
            .take(8)
            .map(|c| c.to_ascii_lowercase())
            .collect();
        let scheme_len = if lower_prefix.starts_with("bearer ") {
            Some(6)
        } else if lower_prefix.starts_with("basic ") {
            Some(5)
        } else if lower_prefix.starts_with("digest ") {
            Some(6)
        } else if lower_prefix.starts_with("bot ") {
            Some(3)
        } else {
            None
        };
        let boundary_ok = i == 0
            || !bytes[i - 1].is_ascii_alphanumeric()
                && bytes[i - 1] != b'_'
                && bytes[i - 1] != b'-';
        if boundary_ok && let Some(slen) = scheme_len {
            out.push_str(&line[i..i + slen]);
            out.push(' ');
            let mut j = i + slen + 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            while j < bytes.len()
                && !bytes[j].is_ascii_whitespace()
                && !matches!(bytes[j], b'"' | b'\'' | b',' | b'}' | b']' | b';')
            {
                j += 1;
            }
            out.push_str("[REDACTED]");
            i = j;
            continue;
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_kv_and_json(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;

    while i < bytes.len() {
        // Detect start of a potential key: either quoted ("key") or bare identifier
        let (key_start, key_end, raw_key_end, is_quoted) = if bytes[i] == b'"' || bytes[i] == b'\''
        {
            let quote = bytes[i];
            let mut j = i + 1;
            while j < bytes.len()
                && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_' || bytes[j] == b'-')
            {
                j += 1;
            }
            if j > i + 1 && j < bytes.len() && bytes[j] == quote {
                (i + 1, j, j + 1, true)
            } else {
                let ch = line[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
                continue;
            }
        } else if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            let prev_ok = i == 0
                || !bytes[i - 1].is_ascii_alphanumeric()
                    && bytes[i - 1] != b'_'
                    && bytes[i - 1] != b'-';
            if !prev_ok {
                let ch = line[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
                continue;
            }
            let mut j = i;
            while j < bytes.len()
                && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_' || bytes[j] == b'-')
            {
                j += 1;
            }
            (i, j, j, false)
        } else {
            let ch = line[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
            continue;
        };

        let key_lower = line[key_start..key_end].to_ascii_lowercase();
        let mut sep = raw_key_end;
        if is_quoted {
            while sep < bytes.len() && bytes[sep].is_ascii_whitespace() {
                sep += 1;
            }
        }
        if is_sensitive_key(&key_lower)
            && sep < bytes.len()
            && (bytes[sep] == b'=' || bytes[sep] == b':')
        {
            // Preserve key + separator + spaces
            let mut val_start = sep + 1;
            while val_start < bytes.len() && (bytes[val_start] == b' ' || bytes[val_start] == b'\t')
            {
                val_start += 1;
            }
            out.push_str(&line[i..val_start]);

            if val_start < bytes.len() && (bytes[val_start] == b'"' || bytes[val_start] == b'\'') {
                let q = bytes[val_start];
                let mut k = val_start + 1;
                while k < bytes.len() {
                    if bytes[k] == b'\\' && k + 1 < bytes.len() {
                        k += 2;
                        continue;
                    }
                    if bytes[k] == q {
                        k += 1;
                        break;
                    }
                    k += 1;
                }
                out.push(q as char);
                out.push_str("[REDACTED]");
                out.push(q as char);
                i = k;
                continue;
            } else {
                // Unquoted value: redact until delimiter (also covers URL ?token=abc&foo=bar)
                let mut k = val_start;
                while k < bytes.len()
                    && !bytes[k].is_ascii_whitespace()
                    && !matches!(
                        bytes[k],
                        b'&' | b',' | b'}' | b']' | b';' | b')' | b'"' | b'\''
                    )
                {
                    k += 1;
                }
                // For headers like `Authorization: Bearer ...` or `Cookie: a=1; b=2`
                if matches!(
                    key_lower.as_str(),
                    "authorization" | "proxy-authorization" | "cookie" | "set-cookie"
                ) {
                    while k < bytes.len() && !matches!(bytes[k], b',' | b'}' | b']' | b'"' | b'\'')
                    {
                        k += 1;
                    }
                }
                out.push_str("[REDACTED]");
                i = k;
                continue;
            }
        }

        out.push_str(&line[i..raw_key_end]);
        i = raw_key_end;
    }
    out
}

fn redact_line(line: &str) -> String {
    let step1 = redact_embedded_patterns(line);
    let step2 = redact_kv_and_json(&step1);
    redact_auth_schemes(&step2)
}

fn is_sensitive_key(key: &str) -> bool {
    matches!(
        key,
        "token"
            | "access_token"
            | "refresh_token"
            | "id_token"
            | "jwt"
            | "authorization"
            | "proxy-authorization"
            | "cookie"
            | "set-cookie"
            | "session"
            | "session_id"
            | "password"
            | "current_password"
            | "new_password"
            | "passwd"
            | "secret"
            | "secret_b64"
            | "client_secret"
            | "private_key"
            | "recovery_key"
            | "recovery_code"
            | "recovery_codes"
            | "totp"
            | "totp_code"
            | "otp"
            | "api_key"
            | "apikey"
            | "seed"
            | "seed_b64"
            | "xwing_seed"
            | "device_xwing_seed"
            | "passkey"
            | "credential"
            | "message"
            | "content"
            | "plaintext"
            | "ciphertext"
            | "ticket"
            | "sig"
            | "signature"
            | "code"
    )
}

fn write_log_unlocked(dir: &Path, level: &str, message: &str) {
    let _ = std::fs::create_dir_all(dir);
    let path = dir.join(LOG_FILE);
    if let Ok(meta) = std::fs::metadata(&path)
        && meta.len() >= MAX_LOG_BYTES
    {
        let backup = dir.join(LOG_BACKUP);
        let _ = std::fs::remove_file(&backup);
        let _ = std::fs::rename(&path, &backup);
    }
    let clean = redact_sensitive(message);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "[{}] [{}] {}", now_secs(), level, clean);
    }
}

pub fn append_log(dir: &Path, level: &str, message: &str) {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    write_log_unlocked(dir, level, message);
}

fn append_log_nonblocking(dir: &Path, level: &str, message: &str) {
    // Avoid self-deadlocking if a panic occurs while LOG_LOCK is already held on this thread.
    if let Ok(_guard) = LOG_LOCK.try_lock() {
        write_log_unlocked(dir, level, message);
    }
}

pub fn read_diagnostics(dir: &Path, version: &str) -> String {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut report = format!(
        "Tiscord Diagnostics Report\nVersion: {version}\nOS: {} ({})\nTimestamp: {}\n---\n",
        std::env::consts::OS,
        std::env::consts::ARCH,
        now_secs()
    );
    for name in [LOG_BACKUP, LOG_FILE] {
        let p = dir.join(name);
        if let Ok(content) = std::fs::read_to_string(&p) {
            report.push_str(&format!("# {name}\n"));
            report.push_str(&redact_sensitive(&content));
            if !report.ends_with('\n') {
                report.push('\n');
            }
        }
    }
    report
}

pub fn install_panic_hook(log_dir: PathBuf) {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .unwrap_or("non-string panic payload");
        append_log_nonblocking(&log_dir, "PANIC", &format!("at {loc}: {payload}"));
        prev(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_keys_and_message_content() {
        let sample = "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig token=abc123 content:secret_chat tbot_xyz999";
        let redacted = redact_sensitive(sample);
        assert!(!redacted.contains("eyJhbGci"));
        assert!(!redacted.contains("abc123"));
        assert!(!redacted.contains("secret_chat"));
        assert!(!redacted.contains("tbot_xyz999"));
        assert!(redacted.contains("[REDACTED]"));
    }

    #[test]
    fn redacts_json_with_spaces_urls_basic_auth_quoted_jwts_and_pem() {
        let json_line = r#"{"token": "my secret token", "content": "private multi word message", "ok": "visible"}"#;
        let r_json = redact_sensitive(json_line);
        assert!(!r_json.contains("my secret token"), "{r_json}");
        assert!(!r_json.contains("private multi word message"), "{r_json}");
        assert!(r_json.contains("\"ok\": \"visible\""), "{r_json}");

        let url_line = "GET wss://example.com/ws?ticket=tick_secret_99&token=tok_88&v=2 Authorization: Basic dXNlcjpwYXNz";
        let r_url = redact_sensitive(url_line);
        assert!(!r_url.contains("tick_secret_99"), "{r_url}");
        assert!(!r_url.contains("tok_88"), "{r_url}");
        assert!(!r_url.contains("dXNlcjpwYXNz"), "{r_url}");
        assert!(r_url.contains("&v=2"), "{r_url}");

        let quoted =
            r#"auth="eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature" bot="tbot_secret123""#;
        let r_q = redact_sensitive(quoted);
        assert!(!r_q.contains("eyJhbGci"), "{r_q}");
        assert!(!r_q.contains("tbot_secret123"), "{r_q}");

        let pem = "before\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n-----END PRIVATE KEY-----\nafter";
        let r_pem = redact_sensitive(pem);
        assert!(!r_pem.contains("MIIEvQIBADANBgkqhkiG"), "{r_pem}");
        assert!(r_pem.contains("[REDACTED_PRIVATE_KEY]"), "{r_pem}");
        assert!(r_pem.contains("after"), "{r_pem}");
    }

    #[test]
    fn rotates_logs_and_keeps_errors_traceable() {
        let dir = std::env::temp_dir().join(format!("tiscord-diag-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let big = "x".repeat(6000);
        for _ in 0..50 {
            append_log(&dir, "INFO", &big);
        }
        append_log(&dir, "ERROR", "simulated-diagnostic-error token=secret99");
        assert!(
            dir.join(LOG_BACKUP).exists(),
            "log should rotate once >256KB"
        );
        let report = read_diagnostics(&dir, "0.4.0");
        assert!(report.contains("simulated-diagnostic-error"));
        assert!(!report.contains("secret99"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
