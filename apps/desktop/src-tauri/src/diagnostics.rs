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

/// Redacts JWTs, bot tokens, secrets, recovery keys, and message bodies before writing or exporting logs.
pub fn redact_sensitive(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for line in input.lines() {
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&redact_line(line));
    }
    if input.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn redact_line(line: &str) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let mut redact_next = false;

    for raw in line.split_whitespace() {
        let lower = raw.to_ascii_lowercase();
        if redact_next {
            tokens.push("[REDACTED]".to_string());
            redact_next = false;
            continue;
        }
        if lower == "bearer" || lower == "bot" {
            tokens.push(raw.to_string());
            redact_next = true;
            continue;
        }
        // JWTs (three base64url segments starting with eyJ) or bot tokens (tbot_...)
        if raw.starts_with("eyJ") && raw.matches('.').count() >= 2 {
            tokens.push("[REDACTED_JWT]".to_string());
            continue;
        }
        if raw.starts_with("tbot_") {
            tokens.push("[REDACTED_BOT_TOKEN]".to_string());
            continue;
        }
        // Key=Value or "key":"value" sensitive fields
        if let Some((k, _v)) = raw.split_once('=') {
            let kl = k.to_ascii_lowercase();
            if is_sensitive_key(&kl) {
                tokens.push(format!("{k}=[REDACTED]"));
                continue;
            }
        }
        if let Some((k, _v)) = raw.split_once(':') {
            let kl = k
                .trim_matches(|c| c == '"' || c == '\'' || c == '{')
                .to_ascii_lowercase();
            if is_sensitive_key(&kl) {
                tokens.push(format!("{k}:[REDACTED]"));
                continue;
            }
        }
        tokens.push(raw.to_string());
    }
    tokens.join(" ")
}

fn is_sensitive_key(key: &str) -> bool {
    matches!(
        key,
        "token"
            | "jwt"
            | "authorization"
            | "password"
            | "secret"
            | "private_key"
            | "recovery_key"
            | "seed"
            | "xwing_seed"
            | "message"
            | "content"
            | "plaintext"
    )
}

pub fn append_log(dir: &Path, level: &str, message: &str) {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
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
        append_log(&log_dir, "PANIC", &format!("at {loc}: {payload}"));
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
        let report = read_diagnostics(&dir, "0.3.8");
        assert!(report.contains("simulated-diagnostic-error"));
        assert!(!report.contains("secret99"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
