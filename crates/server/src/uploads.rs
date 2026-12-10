//! Authenticated file and image uploads for text channels and Direct Messages.
use std::path::PathBuf;

use axum::{
    Json,
    extract::{Multipart, Path, State},
    http::{HeaderMap, HeaderValue, header},
    response::IntoResponse,
};
use serde::Serialize;

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    new_id, now,
};

pub const MAX_UPLOAD_BYTES: usize = 50 * 1024 * 1024; // Hard cap 50 MiB (instance policy enforces dynamic MB limit)

#[derive(Serialize, Clone, Debug)]
pub struct AttachmentOut {
    pub id: String,
    pub filename: String,
    pub mime: String,
    pub size: i64,
}

fn sanitize_filename(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("file").trim();
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && *c != '"' && *c != ';')
        .take(120)
        .collect();
    if cleaned.is_empty() { "file".to_string() } else { cleaned }
}

fn safe_mime(raw: Option<&str>) -> String {
    let m = raw.unwrap_or("application/octet-stream").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match m.as_str() {
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf" | "text/plain"
        | "audio/mpeg" | "audio/ogg" | "audio/wav" | "video/mp4" | "video/webm" | "application/zip" => m,
        // Downgrade active web types (HTML, SVG, JS, etc.) so uploaded files can never execute scripts.
        _ => "application/octet-stream".to_string(),
    }
}

fn file_path(s: &AppState, id: &str) -> PathBuf {
    PathBuf::from(&s.config.upload_dir).join(id)
}

pub async fn load_attachment(s: &AppState, id: &str) -> ApiResult<Option<AttachmentOut>> {
    let row: Option<(String, String, String, i64)> =
        sqlx::query_as("SELECT id, filename, mime, size FROM attachments WHERE id = ?")
            .bind(id)
            .fetch_optional(&s.db)
            .await?;
    Ok(row.map(|(id, filename, mime, size)| AttachmentOut { id, filename, mime, size }))
}

/// Verify that `id` was uploaded by `me` specifically for `(scope, scope_id)`.
pub async fn verify_owned_attachment(
    s: &AppState,
    me: &str,
    scope: &str,
    scope_id: &str,
    id: &str,
) -> ApiResult<AttachmentOut> {
    let row: Option<(String, String, String, i64, String, String, String)> = sqlx::query_as(
        "SELECT id, filename, mime, size, uploader_id, scope, scope_id FROM attachments WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&s.db)
    .await?;
    let (id, filename, mime, size, uploader_id, sc, sid) = row.ok_or(ApiError::NotFound)?;
    if uploader_id != me || sc != scope || sid != scope_id {
        return Err(ApiError::Forbidden("attachment does not belong to this conversation"));
    }
    Ok(AttachmentOut { id, filename, mime, size })
}

pub async fn cleanup_attachment(s: &AppState, id: &str) {
    let _ = sqlx::query("DELETE FROM attachments WHERE id = ?").bind(id).execute(&s.db).await;
    let _ = tokio::fs::remove_file(file_path(s, id)).await;
}

pub async fn upload(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    mut multipart: Multipart,
) -> ApiResult<Json<AttachmentOut>> {
    s.action_limiter.check_upload(&me)?;
    let inst = crate::governance::load_instance_settings(&s).await?;
    let max_bytes = ((inst.max_upload_mb.clamp(1, 50) as usize) * 1024 * 1024).min(MAX_UPLOAD_BYTES);

    let mut scope: Option<String> = None;
    let mut scope_id: Option<String> = None;
    let mut filename: Option<String> = None;
    let mut mime: Option<String> = None;
    let mut bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart.next_field().await.map_err(|_| ApiError::BadRequest("invalid multipart body"))? {
        match field.name() {
            Some("scope") => {
                scope = Some(field.text().await.map_err(|_| ApiError::BadRequest("invalid scope"))?);
            }
            Some("scope_id") => {
                scope_id = Some(field.text().await.map_err(|_| ApiError::BadRequest("invalid scope_id"))?);
            }
            Some("file") => {
                filename = field.file_name().map(sanitize_filename);
                mime = Some(safe_mime(field.content_type()));
                let data = field.bytes().await.map_err(|_| ApiError::BadRequest("file too large or unreadable"))?;
                if data.is_empty() {
                    return Err(ApiError::BadRequest("empty file"));
                }
                if data.len() > max_bytes {
                    return Err(ApiError::BadRequest("file exceeds server upload size limit"));
                }
                bytes = Some(data.to_vec());
            }
            _ => {}
        }
    }

    let scope = scope.ok_or(ApiError::BadRequest("missing scope"))?;
    let scope_id = scope_id.ok_or(ApiError::BadRequest("missing scope_id"))?;
    let bytes = bytes.ok_or(ApiError::BadRequest("missing file"))?;
    let filename = filename.unwrap_or_else(|| "file".to_string());
    let mime = mime.unwrap_or_else(|| "application/octet-stream".to_string());

    // Enforce channel-level permissions & timeout before touching disk.
    match scope.as_str() {
        "channel" => {
            let row: Option<(String, String)> =
                sqlx::query_as("SELECT guild_id, kind FROM channels WHERE id = ?")
                    .bind(&scope_id)
                    .fetch_optional(&s.db)
                    .await?;
            let (guild_id, kind) = row.ok_or(ApiError::NotFound)?;
            if kind != "text" {
                return Err(ApiError::BadRequest("not a text channel"));
            }
            crate::roles::require_channel_perm(
                &s,
                &guild_id,
                &scope_id,
                &me,
                crate::roles::PERM_VIEW_CHANNEL | crate::roles::PERM_SEND_MESSAGES | crate::roles::PERM_ATTACH_FILES,
                "missing Attach Files or Send Messages permission in this channel",
            )
            .await?;
            crate::roles::check_not_timed_out(&s, &guild_id, &me).await?;
        }
        "dm" => {
            if scope_id == me {
                return Err(ApiError::BadRequest("cannot upload to yourself"));
            }
            if crate::dm::is_blocked_either(&s, &me, &scope_id).await? {
                return Err(ApiError::Forbidden("cannot message this user"));
            }
            if !crate::dm::are_friends(&s, &me, &scope_id).await? {
                return Err(ApiError::Forbidden("you can only message friends"));
            }
        }
        _ => return Err(ApiError::BadRequest("scope must be 'channel' or 'dm'")),
    }

    let id = new_id();
    let size = bytes.len() as i64;
    tokio::fs::create_dir_all(&s.config.upload_dir)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    tokio::fs::write(file_path(&s, &id), &bytes)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;

    let insert = sqlx::query(
        "INSERT INTO attachments (id, uploader_id, filename, mime, size, scope, scope_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&me)
    .bind(&filename)
    .bind(&mime)
    .bind(size)
    .bind(&scope)
    .bind(&scope_id)
    .bind(now())
    .execute(&s.db)
    .await;

    if let Err(e) = insert {
        let _ = tokio::fs::remove_file(file_path(&s, &id)).await;
        return Err(e.into());
    }

    Ok(Json(AttachmentOut { id, filename, mime, size }))
}

pub async fn download(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let row: Option<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT uploader_id, filename, mime, scope, scope_id FROM attachments WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&s.db)
    .await?;
    let (uploader_id, filename, mime, scope, scope_id) = row.ok_or(ApiError::NotFound)?;

    let allowed = if uploader_id == me {
        true
    } else if scope == "channel" {
        let ch_guild: Option<(String,)> = sqlx::query_as("SELECT guild_id FROM channels WHERE id = ?")
            .bind(&scope_id)
            .fetch_optional(&s.db)
            .await?;
        if let Some((guild_id,)) = ch_guild {
            crate::roles::effective_channel_permissions(&s, &guild_id, &scope_id, &me)
                .await?
                .is_some_and(|p| crate::roles::has_perm(p, crate::roles::PERM_VIEW_CHANNEL))
        } else {
            false
        }
    } else {
        scope == "dm" && scope_id == me
    };

    if !allowed {
        return Err(ApiError::Forbidden("you do not have access to this file"));
    }

    let data = tokio::fs::read(file_path(&s, &id)).await.map_err(|_| ApiError::NotFound)?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    let disp = format!("attachment; filename=\"{}\"", sanitize_filename(&filename));
    if let Ok(v) = HeaderValue::from_str(&disp) {
        headers.insert(header::CONTENT_DISPOSITION, v);
    }
    Ok((headers, data))
}
