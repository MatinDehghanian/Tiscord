use std::{
    collections::HashMap,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicI64, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Body,
    extract::{MatchedPath, State},
    http::{HeaderMap, HeaderName, HeaderValue, Request, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;
use tokio::sync::{RwLock, mpsc};

use crate::{AppState, auth::ClientIp};

pub static HEADER_REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");

type RequestCountsMap = HashMap<(String, String, u16), u64>;

struct OtelSpanTask {
    url: String,
    payload: String,
}

#[derive(Clone)]
pub struct Observability {
    counts: Arc<RwLock<RequestCountsMap>>,
    duration_ms_sum: Arc<AtomicU64>,
    duration_ms_count: Arc<AtomicU64>,
    in_flight: Arc<AtomicI64>,
    otel_failures: Arc<AtomicU64>,
    otel_endpoint: Arc<std::sync::RwLock<Option<String>>>,
    metrics_token: Arc<std::sync::RwLock<Option<String>>>,
    http: reqwest::Client,
    otel_tx: Arc<OnceLock<mpsc::Sender<OtelSpanTask>>>,
}

impl Default for Observability {
    fn default() -> Self {
        let otel_endpoint = std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        let metrics_token = std::env::var("TISCORD_METRICS_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let http = reqwest::Client::builder()
            .use_preconfigured_tls(crate::config::outbound_tls_config())
            .timeout(Duration::from_secs(2))
            .build()
            .expect("otel reqwest client");
        Self {
            counts: Arc::new(RwLock::new(HashMap::new())),
            duration_ms_sum: Arc::new(AtomicU64::new(0)),
            duration_ms_count: Arc::new(AtomicU64::new(0)),
            in_flight: Arc::new(AtomicI64::new(0)),
            otel_failures: Arc::new(AtomicU64::new(0)),
            otel_endpoint: Arc::new(std::sync::RwLock::new(otel_endpoint)),
            metrics_token: Arc::new(std::sync::RwLock::new(metrics_token)),
            http,
            otel_tx: Arc::new(OnceLock::new()),
        }
    }
}

fn escape_prom_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            _ => out.push(ch),
        }
    }
    out
}

struct InFlightGuard(Arc<AtomicI64>);

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Observability {
    #[cfg(test)]
    pub fn with_otel_endpoint(self, endpoint: Option<String>) -> Self {
        *self
            .otel_endpoint
            .write()
            .unwrap_or_else(|e| e.into_inner()) = endpoint;
        self
    }

    pub fn apply_runtime_config(
        &self,
        otel_endpoint: Option<String>,
        metrics_token: Option<String>,
    ) {
        *self
            .otel_endpoint
            .write()
            .unwrap_or_else(|e| e.into_inner()) = otel_endpoint
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        *self
            .metrics_token
            .write()
            .unwrap_or_else(|e| e.into_inner()) = metrics_token
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }

    pub async fn record(&self, method: &str, path_group: &str, status: u16, elapsed_ms: u64) {
        self.duration_ms_sum
            .fetch_add(elapsed_ms, Ordering::Relaxed);
        self.duration_ms_count.fetch_add(1, Ordering::Relaxed);
        let mut map = self.counts.write().await;
        let key = (method.to_string(), path_group.to_string(), status);
        if let Some(cnt) = map.get_mut(&key) {
            *cnt += 1;
        } else if map.len() < 1024 {
            map.insert(key, 1);
        }
    }

    fn otel_sender(&self) -> &mpsc::Sender<OtelSpanTask> {
        self.otel_tx.get_or_init(|| {
            let (tx, mut rx) = mpsc::channel::<OtelSpanTask>(256);
            let client = self.http.clone();
            let failures = self.otel_failures.clone();
            tokio::spawn(async move {
                while let Some(task) = rx.recv().await {
                    let res = client
                        .post(&task.url)
                        .header("content-type", "application/json")
                        .body(task.payload)
                        .send()
                        .await;
                    if !matches!(res, Ok(r) if r.status().is_success()) {
                        failures.fetch_add(1, Ordering::Relaxed);
                    }
                }
            });
            tx
        })
    }

    pub fn enqueue_otel_span(
        &self,
        request_id: String,
        method: String,
        path: String,
        status: u16,
        start_nanos: u128,
        end_nanos: u128,
    ) {
        let Some(base) = self
            .otel_endpoint
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        else {
            return;
        };
        let url = if base.ends_with("/v1/traces") {
            base
        } else {
            format!("{base}/v1/traces")
        };
        let trace_id = uuid::Uuid::new_v4().simple().to_string();
        let span_id = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
        let payload = json!({
            "resourceSpans": [{
                "resource": {
                    "attributes": [{
                        "key": "service.name",
                        "value": { "stringValue": "tiscord-server" }
                    }]
                },
                "scopeSpans": [{
                    "scope": { "name": "tiscord.http" },
                    "spans": [{
                        "traceId": trace_id,
                        "spanId": span_id,
                        "name": format!("{method} {path}"),
                        "kind": 2,
                        "startTimeUnixNano": start_nanos.to_string(),
                        "endTimeUnixNano": end_nanos.to_string(),
                        "attributes": [
                            { "key": "http.request.id", "value": { "stringValue": request_id } },
                            { "key": "http.request.method", "value": { "stringValue": method } },
                            { "key": "url.path", "value": { "stringValue": path } },
                            { "key": "http.response.status_code", "value": { "intValue": status.to_string() } }
                        ]
                    }]
                }]
            }]
        })
        .to_string();
        if self
            .otel_sender()
            .try_send(OtelSpanTask { url, payload })
            .is_err()
        {
            self.otel_failures.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub async fn render_prometheus(&self) -> String {
        let mut out = String::new();
        out.push_str("# HELP tiscord_http_requests_total Total HTTP requests handled.\n");
        out.push_str("# TYPE tiscord_http_requests_total counter\n");
        let map = self.counts.read().await;
        let mut entries: Vec<_> = map.iter().collect();
        entries.sort_by(|a, b| a.0.cmp(b.0));
        for ((method, path, status), count) in entries {
            let m = escape_prom_label(method);
            let p = escape_prom_label(path);
            out.push_str(&format!(
                "tiscord_http_requests_total{{method=\"{m}\",path=\"{p}\",status=\"{status}\"}} {count}\n"
            ));
        }
        out.push_str("# HELP tiscord_http_requests_in_flight Current in-flight HTTP requests.\n");
        out.push_str("# TYPE tiscord_http_requests_in_flight gauge\n");
        out.push_str(&format!(
            "tiscord_http_requests_in_flight {}\n",
            self.in_flight.load(Ordering::Relaxed)
        ));
        out.push_str(
            "# HELP tiscord_http_request_duration_ms_sum Sum of HTTP request durations in ms.\n",
        );
        out.push_str("# TYPE tiscord_http_request_duration_ms_sum counter\n");
        out.push_str(&format!(
            "tiscord_http_request_duration_ms_sum {}\n",
            self.duration_ms_sum.load(Ordering::Relaxed)
        ));
        out.push_str(
            "# HELP tiscord_http_request_duration_ms_count Count of timed HTTP requests.\n",
        );
        out.push_str("# TYPE tiscord_http_request_duration_ms_count counter\n");
        out.push_str(&format!(
            "tiscord_http_request_duration_ms_count {}\n",
            self.duration_ms_count.load(Ordering::Relaxed)
        ));
        out.push_str(
            "# HELP tiscord_otel_export_failures_total Failed OpenTelemetry span exports.\n",
        );
        out.push_str("# TYPE tiscord_otel_export_failures_total counter\n");
        out.push_str(&format!(
            "tiscord_otel_export_failures_total {}\n",
            self.otel_failures.load(Ordering::Relaxed)
        ));
        out
    }
}

fn sanitize_request_id(raw: Option<&str>) -> String {
    if let Some(s) = raw {
        let trimmed = s.trim();
        if !trimmed.is_empty()
            && trimmed.len() <= 64
            && trimmed
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return trimmed.to_string();
        }
    }
    uuid::Uuid::new_v4().to_string()
}

/// Normalizes dynamic IDs in paths to `:id` so Prometheus label cardinality stays bounded.
pub fn normalize_path_group(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for seg in path.split('/').filter(|s| !s.is_empty()) {
        out.push('/');
        if uuid::Uuid::parse_str(seg).is_ok()
            || (seg.len() >= 16
                && seg
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() || b == b'-' || b == b'_'))
        {
            out.push_str(":id");
        } else {
            out.push_str(seg);
        }
    }
    if out.is_empty() { "/".to_string() } else { out }
}

pub async fn middleware(State(state): State<AppState>, req: Request<Body>, next: Next) -> Response {
    let req_id = sanitize_request_id(
        req.headers()
            .get(&HEADER_REQUEST_ID)
            .and_then(|v| v.to_str().ok()),
    );
    let method = req.method().as_str().to_string();
    let path = req.uri().path().to_string();
    let matched_template = req
        .extensions()
        .get::<MatchedPath>()
        .map(|m| m.as_str().to_string());
    let started = Instant::now();
    let start_nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();

    state.obs.in_flight.fetch_add(1, Ordering::Relaxed);
    let _in_flight_guard = InFlightGuard(state.obs.in_flight.clone());
    let mut res = next.run(req).await;
    drop(_in_flight_guard);

    let elapsed_ms = started.elapsed().as_millis() as u64;
    let end_nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let status = res.status().as_u16();
    // Use matched Axum route template when available; collapse unmatched 404s to prevent cardinality poisoning.
    let path_group = match matched_template {
        Some(tpl) => tpl,
        None if status == StatusCode::NOT_FOUND.as_u16() => "/:unmatched".to_string(),
        None => normalize_path_group(&path),
    };

    if let Ok(val) = HeaderValue::from_str(&req_id) {
        res.headers_mut().insert(HEADER_REQUEST_ID.clone(), val);
    }

    state
        .obs
        .record(&method, &path_group, status, elapsed_ms)
        .await;
    if path != "/metrics" {
        state.obs.enqueue_otel_span(
            req_id.clone(),
            method.clone(),
            path_group.clone(),
            status,
            start_nanos,
            end_nanos,
        );
    }

    // Structured JSON log line (never includes query params, Authorization headers, or request bodies).
    let log_json = json!({
        "request_id": req_id,
        "method": method,
        "path": path,
        "status": status,
        "duration_ms": elapsed_ms,
    });
    if status >= 500 {
        tracing::error!(target: "tiscord_http_json", "{log_json}");
    } else if status >= 400 {
        tracing::warn!(target: "tiscord_http_json", "{log_json}");
    } else {
        tracing::info!(target: "tiscord_http_json", "{log_json}");
    }

    res
}

fn is_loopback_client(ip: &str) -> bool {
    ip == "local"
        || ip == "127.0.0.1"
        || ip == "::1"
        || ip
            .parse::<std::net::IpAddr>()
            .is_ok_and(|addr| addr.is_loopback())
}

fn ct_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub async fn metrics_handler(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> impl IntoResponse {
    let metrics_token = state
        .obs
        .metrics_token
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let authorized = if let Some(ref expected) = metrics_token {
        headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|h| {
                h.strip_prefix("Bearer ")
                    .or_else(|| h.strip_prefix("bearer "))
            })
            .is_some_and(|tok| ct_eq_bytes(tok.trim().as_bytes(), expected.as_bytes()))
    } else {
        is_loopback_client(&ip)
    };
    if !authorized {
        return (
            StatusCode::FORBIDDEN,
            [(
                axum::http::header::CONTENT_TYPE,
                "text/plain; charset=utf-8",
            )],
            "metrics endpoint restricted to loopback or configured TISCORD_METRICS_TOKEN\n"
                .to_string(),
        );
    }
    let body = state.obs.render_prometheus().await;
    (
        StatusCode::OK,
        [(
            axum::http::header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        body,
    )
}
