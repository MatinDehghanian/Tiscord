//! Custom networking configuration (D12): HTTP proxy, SOCKS5 proxy, and custom Root CA
//! certificates with explicit scope documentation across HTTP, WebSocket, and WebRTC media.

use std::{path::Path, time::Duration};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CustomNetworkConfig {
    /// Optional HTTP/HTTPS proxy URL (e.g. `http://127.0.0.1:8080`).
    pub http_proxy: Option<String>,
    /// Optional SOCKS5 proxy URL (e.g. `socks5h://127.0.0.1:1080`).
    pub socks5_proxy: Option<String>,
    /// Optional PEM-encoded custom Root CA certificate(s) appended to the trust store.
    pub custom_ca_pem: Option<String>,
    /// Hostnames or CIDRs that bypass the configured proxy.
    #[serde(default)]
    pub bypass_hosts: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NetworkScopeReport {
    pub http: &'static str,
    pub websocket: &'static str,
    pub media: &'static str,
    pub active_proxy: Option<String>,
    pub custom_ca_loaded: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkTestResult {
    pub ok: bool,
    pub status: Option<u16>,
    pub error: Option<String>,
    pub scope: NetworkScopeReport,
}

fn clean_opt(v: Option<String>) -> Option<String> {
    v.and_then(|s| {
        let trimmed = s.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

pub fn validate_proxy_url(raw: &str, allowed_schemes: &[&str]) -> Result<url::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("invalid proxy URL length".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("invalid proxy URL: {e}"))?;
    if !allowed_schemes.contains(&parsed.scheme()) {
        return Err(format!(
            "unsupported proxy scheme '{}' (expected one of: {})",
            parsed.scheme(),
            allowed_schemes.join(", ")
        ));
    }
    if parsed.host_str().is_none() {
        return Err("proxy URL must include a host".to_string());
    }
    Ok(parsed)
}

pub fn normalize_config(cfg: CustomNetworkConfig) -> Result<CustomNetworkConfig, String> {
    let http_proxy = match clean_opt(cfg.http_proxy) {
        Some(raw) => Some(validate_proxy_url(&raw, &["http", "https"])?.to_string()),
        None => None,
    };
    let socks5_proxy = match clean_opt(cfg.socks5_proxy) {
        Some(raw) => Some(validate_proxy_url(&raw, &["socks5", "socks5h"])?.to_string()),
        None => None,
    };
    let custom_ca_pem = clean_opt(cfg.custom_ca_pem);
    if let Some(ref pem) = custom_ca_pem {
        let certs = reqwest::Certificate::from_pem_bundle(pem.as_bytes())
            .map_err(|e| format!("invalid custom CA PEM certificate: {e}"))?;
        if certs.is_empty() {
            return Err("invalid custom CA PEM certificate: no certificates found".to_string());
        }
    }
    let bypass_hosts = cfg
        .bypass_hosts
        .into_iter()
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty())
        .collect();
    Ok(CustomNetworkConfig {
        http_proxy,
        socks5_proxy,
        custom_ca_pem,
        bypass_hosts,
    })
}

fn redact_proxy_credentials(raw: &str) -> String {
    if let Ok(mut parsed) = url::Url::parse(raw) {
        if !parsed.username().is_empty() || parsed.password().is_some() {
            let _ = parsed.set_username("");
            let _ = parsed.set_password(None);
        }
        parsed.to_string()
    } else {
        raw.to_string()
    }
}

pub fn scope_report(cfg: &CustomNetworkConfig) -> NetworkScopeReport {
    let active_proxy = cfg
        .socks5_proxy
        .as_deref()
        .or(cfg.http_proxy.as_deref())
        .map(redact_proxy_credentials);
    NetworkScopeReport {
        http: "Applies to desktop diagnostic HTTP/HTTPS probes using the Rust client. Main WebView fetch/API traffic and the auto-updater currently use the OS system proxy and trust store.",
        websocket: "Main WebView WSS signaling currently uses the OS system proxy and trust store rather than this custom config.",
        media: "WebRTC UDP media bypasses HTTP proxies; in restricted networks configure LiveKit TURN/TLS (TCP 443) or a SOCKS5 UDP-capable relay.",
        active_proxy,
        custom_ca_loaded: cfg.custom_ca_pem.is_some(),
    }
}

pub fn build_http_client(cfg: &CustomNetworkConfig) -> Result<reqwest::Client, String> {
    let normalized = normalize_config(cfg.clone())?;
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(5));

    // SOCKS5 takes precedence when both are specified; otherwise use HTTP/HTTPS proxy.
    let proxy_url = normalized
        .socks5_proxy
        .as_deref()
        .or(normalized.http_proxy.as_deref());
    if let Some(url) = proxy_url {
        let mut proxy =
            reqwest::Proxy::all(url).map_err(|e| format!("failed to configure proxy: {e}"))?;
        if !normalized.bypass_hosts.is_empty() {
            let no_proxy = reqwest::NoProxy::from_string(&normalized.bypass_hosts.join(","));
            proxy = proxy.no_proxy(no_proxy);
        }
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }

    if let Some(ref pem) = normalized.custom_ca_pem {
        let certs = reqwest::Certificate::from_pem_bundle(pem.as_bytes())
            .map_err(|e| format!("invalid custom CA PEM certificate: {e}"))?;
        if certs.is_empty() {
            return Err("invalid custom CA PEM certificate: no certificates found".to_string());
        }
        for cert in certs {
            builder = builder.add_root_certificate(cert);
        }
    }

    builder
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))
}

pub fn load_config(dir: &Path) -> CustomNetworkConfig {
    let path = dir.join("network.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<CustomNetworkConfig>(&s).ok())
        .unwrap_or_default()
}

pub fn save_config(dir: &Path, cfg: &CustomNetworkConfig) -> Result<CustomNetworkConfig, String> {
    let normalized = normalize_config(cfg.clone())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("failed to create config dir: {e}"))?;
    let json = serde_json::to_string_pretty(&normalized)
        .map_err(|e| format!("failed to serialize network config: {e}"))?;
    std::fs::write(dir.join("network.json"), json)
        .map_err(|e| format!("failed to write network config: {e}"))?;
    Ok(normalized)
}

#[tauri::command]
pub fn network_config_get(
    app: AppHandle,
) -> Result<(CustomNetworkConfig, NetworkScopeReport), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let cfg = load_config(&dir);
    let scope = scope_report(&cfg);
    Ok((cfg, scope))
}

#[tauri::command]
pub fn network_config_set(
    app: AppHandle,
    config: CustomNetworkConfig,
) -> Result<(CustomNetworkConfig, NetworkScopeReport), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let saved = save_config(&dir, &config)?;
    let scope = scope_report(&saved);
    Ok((saved, scope))
}

#[tauri::command]
pub async fn network_test_connection(
    app: AppHandle,
    url: String,
    override_config: Option<CustomNetworkConfig>,
) -> Result<NetworkTestResult, String> {
    let parsed = url::Url::parse(url.trim()).map_err(|_| "invalid test URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("test URL must use http or https".to_string());
    }
    let cfg = match override_config {
        Some(c) => normalize_config(c)?,
        None => {
            let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
            load_config(&dir)
        }
    };
    let scope = scope_report(&cfg);
    let client = build_http_client(&cfg)?;
    match client.get(parsed).send().await {
        Ok(resp) => Ok(NetworkTestResult {
            ok: resp.status().is_success(),
            status: Some(resp.status().as_u16()),
            error: None,
            scope,
        }),
        Err(err) => Ok(NetworkTestResult {
            ok: false,
            status: None,
            error: Some(err.to_string()),
            scope,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::SocketAddr;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
    };

    async fn spawn_http_origin(body: &'static str) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = sock.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });
        addr
    }

    async fn spawn_http_proxy(
        target: SocketAddr,
    ) -> (SocketAddr, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hits_bg = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                hits_bg.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let mut buf = vec![0u8; 4096];
                let n = client.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    continue;
                }
                if let Ok(mut upstream) = TcpStream::connect(target).await {
                    let _ = upstream.write_all(&buf[..n]).await;
                    let mut resp = Vec::new();
                    let _ = upstream.read_to_end(&mut resp).await;
                    let _ = client.write_all(&resp).await;
                }
            }
        });
        (addr, hits)
    }

    async fn spawn_socks5_proxy() -> (SocketAddr, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hits_bg = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                let hits_inner = hits_bg.clone();
                tokio::spawn(async move {
                    // RFC 1928 greeting: VER, NMETHODS, METHODS...
                    let mut head = [0u8; 2];
                    if client.read_exact(&mut head).await.is_err() || head[0] != 0x05 {
                        return;
                    }
                    let mut methods = vec![0u8; head[1] as usize];
                    if client.read_exact(&mut methods).await.is_err() {
                        return;
                    }
                    // Reply: VER=5, METHOD=0 (no auth)
                    if client.write_all(&[0x05, 0x00]).await.is_err() {
                        return;
                    }
                    // Request: VER, CMD, RSV, ATYP
                    let mut req = [0u8; 4];
                    if client.read_exact(&mut req).await.is_err()
                        || req[0] != 0x05
                        || req[1] != 0x01
                    {
                        return;
                    }
                    let dest = match req[3] {
                        0x01 => {
                            let mut ip = [0u8; 4];
                            if client.read_exact(&mut ip).await.is_err() {
                                return;
                            }
                            let mut port = [0u8; 2];
                            if client.read_exact(&mut port).await.is_err() {
                                return;
                            }
                            format!(
                                "{}.{}.{}.{}:{}",
                                ip[0],
                                ip[1],
                                ip[2],
                                ip[3],
                                u16::from_be_bytes(port)
                            )
                        }
                        0x03 => {
                            let mut len = [0u8; 1];
                            if client.read_exact(&mut len).await.is_err() {
                                return;
                            }
                            let mut host = vec![0u8; len[0] as usize];
                            if client.read_exact(&mut host).await.is_err() {
                                return;
                            }
                            let mut port = [0u8; 2];
                            if client.read_exact(&mut port).await.is_err() {
                                return;
                            }
                            format!(
                                "{}:{}",
                                String::from_utf8_lossy(&host),
                                u16::from_be_bytes(port)
                            )
                        }
                        _ => return,
                    };
                    let Ok(mut upstream) = TcpStream::connect(&dest).await else {
                        let _ = client
                            .write_all(&[0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                            .await;
                        return;
                    };
                    hits_inner.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let _ = client
                        .write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0])
                        .await;
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                });
            }
        });
        (addr, hits)
    }

    #[tokio::test]
    async fn http_proxy_and_socks5_proxy_route_requests() {
        let origin = spawn_http_origin("hello-tiscord").await;

        // 1. HTTP Proxy
        let (http_proxy, http_hits) = spawn_http_proxy(origin).await;
        let http_cfg = CustomNetworkConfig {
            http_proxy: Some(format!("http://{http_proxy}")),
            ..Default::default()
        };
        let client = build_http_client(&http_cfg).unwrap();
        let body = client
            .get(format!("http://{origin}/healthz"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body, "hello-tiscord");
        assert!(http_hits.load(std::sync::atomic::Ordering::SeqCst) >= 1);

        // 2. SOCKS5 Proxy
        let (socks_proxy, socks_hits) = spawn_socks5_proxy().await;
        let socks_cfg = CustomNetworkConfig {
            socks5_proxy: Some(format!("socks5h://{socks_proxy}")),
            ..Default::default()
        };
        let socks_client = build_http_client(&socks_cfg).unwrap();
        let socks_body = socks_client
            .get(format!("http://{origin}/readyz"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(socks_body, "hello-tiscord");
        assert!(socks_hits.load(std::sync::atomic::Ordering::SeqCst) >= 1);

        // 3. Scope report & validation
        let scope = scope_report(&socks_cfg);
        assert_eq!(
            scope.active_proxy.as_deref(),
            Some(format!("socks5h://{socks_proxy}").as_str())
        );
        assert!(validate_proxy_url("ftp://127.0.0.1:21", &["http", "https"]).is_err());
    }

    #[tokio::test]
    async fn custom_ca_accepts_signed_cert_and_rejects_untrusted_cert() {
        use std::io::BufRead;
        use std::process::{Command, Stdio};

        let has_openssl = Command::new("openssl").arg("version").output().is_ok();
        let has_python = Command::new("python3").arg("--version").output().is_ok();
        if !has_openssl || !has_python {
            // Skip only in minimal environments without openssl/python3.
            return;
        }

        let dir = std::env::temp_dir().join(format!("tiscord-d12-ca-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let ca_key = dir.join("ca.key");
        let ca_pem = dir.join("ca.pem");
        let srv_key = dir.join("srv.key");
        let srv_csr = dir.join("srv.csr");
        let srv_pem = dir.join("srv.pem");
        let ext_cnf = dir.join("ext.cnf");
        let bad_key = dir.join("bad.key");
        let bad_pem = dir.join("bad.pem");

        std::fs::write(&ext_cnf, "subjectAltName=DNS:localhost,IP:127.0.0.1\n").unwrap();

        assert!(
            Command::new("openssl")
                .args([
                    "req",
                    "-x509",
                    "-newkey",
                    "rsa:2048",
                    "-nodes",
                    "-keyout",
                    ca_key.to_str().unwrap(),
                    "-out",
                    ca_pem.to_str().unwrap(),
                    "-days",
                    "1",
                    "-subj",
                    "/CN=TiscordTestCA",
                ])
                .status()
                .unwrap()
                .success()
        );

        assert!(
            Command::new("openssl")
                .args([
                    "req",
                    "-newkey",
                    "rsa:2048",
                    "-nodes",
                    "-keyout",
                    srv_key.to_str().unwrap(),
                    "-out",
                    srv_csr.to_str().unwrap(),
                    "-subj",
                    "/CN=localhost",
                ])
                .status()
                .unwrap()
                .success()
        );

        assert!(
            Command::new("openssl")
                .args([
                    "x509",
                    "-req",
                    "-in",
                    srv_csr.to_str().unwrap(),
                    "-CA",
                    ca_pem.to_str().unwrap(),
                    "-CAkey",
                    ca_key.to_str().unwrap(),
                    "-CAcreateserial",
                    "-out",
                    srv_pem.to_str().unwrap(),
                    "-days",
                    "1",
                    "-extfile",
                    ext_cnf.to_str().unwrap(),
                ])
                .status()
                .unwrap()
                .success()
        );

        // Separate untrusted self-signed cert
        assert!(
            Command::new("openssl")
                .args([
                    "req",
                    "-x509",
                    "-newkey",
                    "rsa:2048",
                    "-nodes",
                    "-keyout",
                    bad_key.to_str().unwrap(),
                    "-out",
                    bad_pem.to_str().unwrap(),
                    "-days",
                    "1",
                    "-subj",
                    "/CN=localhost",
                    "-addext",
                    "subjectAltName=DNS:localhost,IP:127.0.0.1",
                ])
                .status()
                .unwrap()
                .success()
        );

        let py_script = r#"
import http.server, ssl, sys
cert, key = sys.argv[1], sys.argv[2]
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Length", "6")
        self.end_headers()
        self.wfile.write(b"ok-tls")
    def log_message(self, *args):
        pass
srv = http.server.HTTPServer(("127.0.0.1", 0), H)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(certfile=cert, keyfile=key)
srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
print(srv.server_address[1], flush=True)
srv.handle_request()
"#;

        let spawn_tls = |cert: &Path, key: &Path| {
            let mut child = Command::new("python3")
                .args([
                    "-c",
                    py_script,
                    cert.to_str().unwrap(),
                    key.to_str().unwrap(),
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let mut reader = std::io::BufReader::new(child.stdout.take().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let port: u16 = line.trim().parse().unwrap();
            (child, port)
        };

        let ca_pem_text = std::fs::read_to_string(&ca_pem).unwrap();
        let cfg = CustomNetworkConfig {
            custom_ca_pem: Some(ca_pem_text),
            ..Default::default()
        };
        let client = build_http_client(&cfg).unwrap();

        // 1. Trusted by custom CA -> succeeds
        let (mut good_srv, good_port) = spawn_tls(&srv_pem, &srv_key);
        let ok_body = client
            .get(format!("https://127.0.0.1:{good_port}/"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(ok_body, "ok-tls");
        let _ = good_srv.wait();

        // 2. Untrusted cert -> MUST be rejected with TLS error
        let (mut bad_srv, bad_port) = spawn_tls(&bad_pem, &bad_key);
        let err = client
            .get(format!("https://127.0.0.1:{bad_port}/"))
            .send()
            .await;
        assert!(err.is_err(), "untrusted certificate must be rejected");
        let _ = bad_srv.kill();
        let _ = bad_srv.wait();

        let _ = std::fs::remove_dir_all(&dir);
    }
}
