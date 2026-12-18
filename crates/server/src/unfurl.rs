//! SSRF-safe website link preview (OpenGraph / Twitter Card / HTML title) and image proxy.
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, header},
    response::IntoResponse,
};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
};

const MAX_HTML_BYTES: usize = 512 * 1024; // 512 KiB (covers large <head> blocks)
const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024; // 5 MiB
const MAX_REDIRECTS: usize = 5;
const CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_CACHE_ENTRIES: usize = 512;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct LinkPreview {
    pub url: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site_name: Option<String>,
    pub image: Option<String>,
    pub icon: Option<String>,
}

type CacheMap = HashMap<String, (Instant, Option<LinkPreview>)>;

#[derive(Clone, Default)]
pub struct UnfurlCache {
    inner: Arc<Mutex<CacheMap>>,
}

impl UnfurlCache {
    fn ttl_for(val: &Option<LinkPreview>) -> Duration {
        if val.is_some() {
            CACHE_TTL
        } else {
            NEGATIVE_CACHE_TTL
        }
    }

    fn get(&self, url: &str) -> Option<Option<LinkPreview>> {
        let map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (ts, val) = map.get(url)?;
        if ts.elapsed() < Self::ttl_for(val) {
            Some(val.clone())
        } else {
            None
        }
    }

    fn set(&self, url: String, val: Option<LinkPreview>) {
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() >= MAX_CACHE_ENTRIES {
            let now = Instant::now();
            map.retain(|_, (ts, v)| now.duration_since(*ts) < Self::ttl_for(v));
            if map.len() >= MAX_CACHE_ENTRIES {
                map.clear();
            }
        }
        map.insert(url, (Instant::now(), val));
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    let is_cgnat = o[0] == 100 && (o[1] & 0b1100_0000) == 64; // 100.64.0.0/10
    let is_bench = o[0] == 198 && (o[1] == 18 || o[1] == 19); // 198.18.0.0/15
    let is_ietf = o[0] == 192 && o[1] == 0 && o[2] == 0; // 192.0.0.0/24
    let is_reserved = o[0] >= 240;
    !ip.is_private()
        && !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_broadcast()
        && !ip.is_documentation()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && !is_cgnat
        && !is_bench
        && !is_ietf
        && !is_reserved
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_v4(v4);
    }
    let seg = ip.segments();
    let is_unique_local = (seg[0] & 0xfe00) == 0xfc00; // fc00::/7
    let is_link_local = (seg[0] & 0xffc0) == 0xfe80; // fe80::/10
    let is_doc = seg[0] == 0x2001 && seg[1] == 0x0db8; // 2001:db8::/32
    !ip.is_loopback()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && !is_unique_local
        && !is_link_local
        && !is_doc
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

fn validate_url(raw: &str) -> Result<Url, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err(ApiError::BadRequest("invalid url"));
    }
    let normalized = if !trimmed.contains("://") && !trimmed.contains(' ') {
        // Allow bare domain inputs like "example.ir" or "www.example.ir"
        // as long as they don't look like another scheme (e.g. "javascript:...").
        let first_seg = trimmed.split('/').next().unwrap_or("");
        let has_non_port_colon = first_seg.split_once(':').is_some_and(|(_, after)| {
            after.is_empty() || !after.chars().all(|c| c.is_ascii_digit())
        });
        if has_non_port_colon || !first_seg.contains('.') {
            return Err(ApiError::BadRequest(
                "only http and https urls are supported",
            ));
        }
        format!("https://{trimmed}")
    } else {
        trimmed.to_string()
    };
    let url = Url::parse(&normalized).map_err(|_| ApiError::BadRequest("invalid url"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(ApiError::BadRequest(
            "only http and https urls are supported",
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ApiError::BadRequest(
            "urls with credentials are not allowed",
        ));
    }
    if url.host_str().is_none() {
        return Err(ApiError::BadRequest("missing host"));
    }
    Ok(url)
}

async fn resolve_public(url: &Url) -> Result<(String, Vec<SocketAddr>), ApiError> {
    let host = url
        .host_str()
        .ok_or(ApiError::BadRequest("missing host"))?
        .to_string();
    let port = url
        .port_or_known_default()
        .ok_or(ApiError::BadRequest("invalid port"))?;
    let mut addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|_| ApiError::BadRequest("could not resolve host"))?
        .collect();
    if addrs.is_empty() {
        return Err(ApiError::BadRequest("could not resolve host"));
    }
    if !addrs.iter().all(|a| is_public_ip(a.ip())) {
        return Err(ApiError::Forbidden(
            "private or internal addresses are blocked",
        ));
    }
    // Prefer IPv4 first so networks without IPv6 routing don't stall on AAAA records.
    addrs.sort_by_key(|a| a.is_ipv6());
    Ok((host, addrs))
}

async fn safe_fetch(
    raw: &str,
    max_bytes: usize,
    accept: &str,
) -> Result<(Url, String, Vec<u8>), ApiError> {
    let mut current = validate_url(raw)?;
    let tls = crate::config::outbound_tls_config();

    for _ in 0..=MAX_REDIRECTS {
        let (host, addrs) = resolve_public(&current).await?;
        let client = reqwest::Client::builder()
            .tls_backend_preconfigured(tls.clone())
            .redirect(Policy::none())
            .timeout(Duration::from_secs(8))
            .resolve_to_addrs(&host, &addrs)
            .user_agent("Mozilla/5.0 (compatible; TiscordPreview/1.0)")
            .build()
            .map_err(|e| ApiError::Internal(e.to_string()))?;

        let mut res = client
            .get(current.as_str())
            .header(header::ACCEPT, accept)
            .header(header::ACCEPT_LANGUAGE, "fa,en-US;q=0.9,en;q=0.8")
            .send()
            .await
            .map_err(|_| ApiError::BadRequest("could not reach url"))?;

        if res.status().is_redirection() {
            let Some(loc) = res
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return Err(ApiError::BadRequest("invalid redirect"));
            };
            current = validate_url(
                current
                    .join(loc)
                    .map_err(|_| ApiError::BadRequest("invalid redirect url"))?
                    .as_str(),
            )?;
            continue;
        }

        if !res.status().is_success() {
            return Err(ApiError::BadRequest("url returned non-success status"));
        }

        let content_type = res
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();

        let mut buf = Vec::new();
        while let Some(chunk) = res
            .chunk()
            .await
            .map_err(|_| ApiError::BadRequest("read failed"))?
        {
            let take = chunk.len().min(max_bytes.saturating_sub(buf.len()));
            buf.extend_from_slice(&chunk[..take]);
            if buf.len() >= max_bytes {
                break;
            }
        }
        return Ok((current, content_type, buf));
    }

    Err(ApiError::BadRequest("too many redirects"))
}

// ---------- HTML metadata parser ----------

fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';').filter(|&i| i > 0 && i <= 10) {
            let ent = &after[..semi];
            let decoded = match ent {
                "amp" => Some("&".to_string()),
                "lt" => Some("<".to_string()),
                "gt" => Some(">".to_string()),
                "quot" => Some("\"".to_string()),
                "apos" | "#39" => Some("'".to_string()),
                "nbsp" => Some(" ".to_string()),
                s if s.starts_with("#x") || s.starts_with("#X") => u32::from_str_radix(&s[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                s if s.starts_with('#') => s[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push_str(&ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn clean_text(raw: &str, max_chars: usize) -> Option<String> {
    let decoded = decode_entities(raw);
    let collapsed: String = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut s: String = trimmed.chars().take(max_chars).collect();
    if trimmed.chars().count() > max_chars {
        s.push('…');
    }
    Some(s)
}

fn parse_attrs(tag: &str) -> HashMap<String, String> {
    let mut attrs = HashMap::new();
    let bytes = tag.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
            && bytes[i] != b'>'
        {
            i += 1;
        }
        if i == name_start {
            i += 1;
            continue;
        }
        let name = tag[name_start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let val = if bytes[i] == b'"' || bytes[i] == b'\'' {
            let q = bytes[i];
            i += 1;
            let start = i;
            while i < bytes.len() && bytes[i] != q {
                i += 1;
            }
            let v = &tag[start..i];
            if i < bytes.len() {
                i += 1;
            }
            v
        } else {
            let start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                i += 1;
            }
            &tag[start..i]
        };
        attrs.insert(name, val.to_string());
    }
    attrs
}

pub fn extract_preview(base: &Url, html: &str) -> Option<LinkPreview> {
    let lower = html.to_ascii_lowercase();
    let mut metas: HashMap<String, String> = HashMap::new();

    // Scan <meta ...> tags
    let mut pos = 0;
    while let Some(idx) = lower[pos..].find("<meta") {
        let start = pos + idx + 5;
        // Avoid matching tags like <metadata>
        if !lower
            .as_bytes()
            .get(start)
            .is_some_and(|b| b.is_ascii_whitespace())
        {
            pos = start;
            continue;
        }
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let attrs = parse_attrs(&html[start..start + end_rel]);
        if let Some(content) = attrs.get("content")
            && let Some(k) = attrs.get("property").or_else(|| attrs.get("name"))
        {
            metas
                .entry(k.to_ascii_lowercase())
                .or_insert_with(|| content.clone());
        }
        pos = start + end_rel + 1;
    }

    // Extract fallback <title>...</title>
    let html_title = lower.find("<title").and_then(|s| {
        let after_open = s + lower[s..].find('>')? + 1;
        let close = after_open + lower[after_open..].find("</title>")?;
        Some(&html[after_open..close])
    });

    let title = metas
        .get("og:title")
        .or_else(|| metas.get("twitter:title"))
        .map(String::as_str)
        .or(html_title)
        .and_then(|t| clean_text(t, 200));

    let description = metas
        .get("og:description")
        .or_else(|| metas.get("twitter:description"))
        .or_else(|| metas.get("description"))
        .and_then(|d| clean_text(d, 350));

    let site_name = metas
        .get("og:site_name")
        .and_then(|s| clean_text(s, 80))
        .or_else(|| {
            base.host_str()
                .map(|h| h.strip_prefix("www.").unwrap_or(h).to_string())
        });

    let image = metas
        .get("og:image:secure_url")
        .or_else(|| metas.get("og:image"))
        .or_else(|| metas.get("twitter:image"))
        .or_else(|| metas.get("twitter:image:src"))
        .and_then(|raw| {
            let decoded = decode_entities(raw.trim());
            let joined = base.join(&decoded).ok()?;
            matches!(joined.scheme(), "http" | "https").then(|| joined.to_string())
        });

    // Scan <link ...> tags for a raster site favicon / apple-touch-icon (skip SVG).
    let mut best_icon: Option<(u8, String)> = None;
    let mut lpos = 0;
    while let Some(idx) = lower[lpos..].find("<link") {
        let start = lpos + idx + 5;
        if !lower
            .as_bytes()
            .get(start)
            .is_some_and(|b| b.is_ascii_whitespace())
        {
            lpos = start;
            continue;
        }
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let attrs = parse_attrs(&html[start..start + end_rel]);
        if let (Some(rel), Some(href)) = (attrs.get("rel"), attrs.get("href")) {
            let rel_low = rel.to_ascii_lowercase();
            let typ_low = attrs
                .get("type")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            let href_low = href.trim().to_ascii_lowercase();
            let is_svg = typ_low.contains("svg") || href_low.ends_with(".svg");
            let score = if is_svg {
                0
            } else if rel_low.contains("apple-touch-icon") {
                3
            } else if rel_low.split_whitespace().any(|t| t == "icon")
                && (typ_low.contains("png") || href_low.contains(".png"))
            {
                2
            } else if rel_low.split_whitespace().any(|t| t == "icon") {
                1
            } else {
                0
            };
            if score > best_icon.as_ref().map_or(0, |(s, _)| *s) {
                let decoded = decode_entities(href.trim());
                if let Ok(joined) = base.join(&decoded)
                    && matches!(joined.scheme(), "http" | "https")
                {
                    best_icon = Some((score, joined.to_string()));
                }
            }
        }
        lpos = start + end_rel + 1;
    }
    let icon = best_icon.map(|(_, u)| u);

    if title.is_none() && description.is_none() && image.is_none() {
        return None;
    }

    Some(LinkPreview {
        url: base.to_string(),
        title,
        description,
        site_name,
        image,
        icon,
    })
}

fn www_fallback_url(url: &Url) -> Option<Url> {
    let host = url.host_str()?;
    if host.eq_ignore_ascii_case("localhost") || host.parse::<IpAddr>().is_ok() {
        return None;
    }
    if host.to_ascii_lowercase().starts_with("www.") {
        return None;
    }
    let mut alt = url.clone();
    alt.set_host(Some(&format!("www.{host}"))).ok()?;
    Some(alt)
}

async fn fetch_html_preview(url: &str) -> Option<LinkPreview> {
    let (final_url, ct, bytes) = safe_fetch(
        url,
        MAX_HTML_BYTES,
        "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
    )
    .await
    .ok()?;
    let ct_low = ct.to_ascii_lowercase();
    if ct_low.contains("text/html") || ct_low.contains("application/xhtml+xml") || ct_low.is_empty()
    {
        let html = String::from_utf8_lossy(&bytes);
        extract_preview(&final_url, &html)
    } else {
        None
    }
}

// ---------- HTTP handlers ----------

#[derive(Deserialize)]
pub struct PreviewQuery {
    url: String,
}

pub async fn preview(
    State(s): State<AppState>,
    AuthUser(_me): AuthUser,
    Query(q): Query<PreviewQuery>,
) -> ApiResult<Json<Value>> {
    let url = validate_url(q.url.trim())?;
    let key = url.to_string();
    if let Some(cached) = s.unfurl_cache.get(&key) {
        return Ok(Json(json!({ "preview": cached })));
    }

    let mut preview = fetch_html_preview(&key).await;
    if preview.is_none()
        && let Some(www_url) = www_fallback_url(&url)
    {
        preview = fetch_html_preview(www_url.as_str()).await;
    }

    s.unfurl_cache.set(key, preview.clone());
    Ok(Json(json!({ "preview": preview })))
}

pub async fn preview_image(
    AuthUser(_me): AuthUser,
    Query(q): Query<PreviewQuery>,
) -> ApiResult<impl IntoResponse> {
    let (_final_url, ct, bytes) = safe_fetch(
        q.url.trim(),
        MAX_IMAGE_BYTES,
        "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.1",
    )
    .await?;
    let mime = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !matches!(
        mime.as_str(),
        "image/png"
            | "image/jpeg"
            | "image/jpg"
            | "image/gif"
            | "image/webp"
            | "image/avif"
            | "image/x-icon"
            | "image/vnd.microsoft.icon"
    ) {
        return Err(ApiError::BadRequest("unsupported preview image type"));
    }
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).unwrap_or_else(|_| HeaderValue::from_static("image/png")),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    Ok((headers, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_internal_ips() {
        assert!(!is_public_ip("127.0.0.1".parse().unwrap()));
        assert!(!is_public_ip("10.0.0.5".parse().unwrap()));
        assert!(!is_public_ip("172.16.0.1".parse().unwrap()));
        assert!(!is_public_ip("192.168.1.10".parse().unwrap()));
        assert!(!is_public_ip("169.254.169.254".parse().unwrap()));
        assert!(!is_public_ip("100.64.0.1".parse().unwrap()));
        assert!(!is_public_ip("::1".parse().unwrap()));
        assert!(!is_public_ip("fc00::1".parse().unwrap()));
        assert!(!is_public_ip("fe80::1".parse().unwrap()));
        assert!(!is_public_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(is_public_ip("1.1.1.1".parse().unwrap()));
        assert!(is_public_ip("93.184.216.34".parse().unwrap()));
        assert!(is_public_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn parses_opengraph_and_relative_image() {
        let html = r#"
            <html><head>
              <title>Fallback Title</title>
              <meta property="og:site_name" content="Example &amp; Co">
              <meta property="og:title" content="Hello &quot;World&quot;">
              <meta name="description" content="A crisp &amp; fast site.">
              <meta property="og:image" content="/assets/card.png">
            </head><body></body></html>
        "#;
        let base = Url::parse("https://example.com/post/1").unwrap();
        let p = extract_preview(&base, html).unwrap();
        assert_eq!(p.site_name.as_deref(), Some("Example & Co"));
        assert_eq!(p.title.as_deref(), Some("Hello \"World\""));
        assert_eq!(p.description.as_deref(), Some("A crisp & fast site."));
        assert_eq!(
            p.image.as_deref(),
            Some("https://example.com/assets/card.png")
        );
    }

    #[test]
    fn falls_back_to_html_title() {
        let html = "<html><head><title>Plain   Page</title></head></html>";
        let base = Url::parse("https://www.rust-lang.org/").unwrap();
        let p = extract_preview(&base, html).unwrap();
        assert_eq!(p.title.as_deref(), Some("Plain Page"));
        assert_eq!(p.site_name.as_deref(), Some("rust-lang.org"));
        assert!(p.image.is_none());
    }

    #[test]
    fn normalizes_bare_domains_and_blocks_bad_schemes() {
        assert_eq!(
            validate_url("example.ir").unwrap().as_str(),
            "https://example.ir/"
        );
        assert_eq!(
            validate_url("www.example.ir/games").unwrap().as_str(),
            "https://www.example.ir/games"
        );
        assert_eq!(
            validate_url("http://example.com").unwrap().as_str(),
            "http://example.com/"
        );
        assert!(validate_url("javascript:alert(1)").is_err());
        assert!(validate_url("ftp://example.com").is_err());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("user:pass@example.com").is_err());
        assert_eq!(
            www_fallback_url(&Url::parse("https://example.ir/games").unwrap())
                .unwrap()
                .as_str(),
            "https://www.example.ir/games"
        );
        assert!(www_fallback_url(&Url::parse("https://www.example.ir/").unwrap()).is_none());
        assert!(www_fallback_url(&Url::parse("https://1.1.1.1/").unwrap()).is_none());
    }

    #[test]
    fn extracts_raster_favicon_and_skips_svg() {
        let html = r#"
            <html><head>
              <title>Example Portal</title>
              <link rel="icon" type="image/svg+xml" href="/favicon.svg">
              <link rel="icon" type="image/png" href="/favicon-96.png">
              <link rel="apple-touch-icon" href="/apple-touch-icon.png">
            </head></html>
        "#;
        let base = Url::parse("https://www.example.ir/").unwrap();
        let p = extract_preview(&base, html).unwrap();
        assert_eq!(
            p.icon.as_deref(),
            Some("https://www.example.ir/apple-touch-icon.png")
        );
    }
}
