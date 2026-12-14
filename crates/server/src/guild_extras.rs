//! Channel categories, per-channel permission overrides, member timeouts,
//! bans/unbans, server audit logs, and managed invite links.
use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    new_id, now,
    roles::{
        PERM_ADMINISTRATOR, PERM_ALL, PERM_BAN_MEMBERS, PERM_CREATE_INVITES, PERM_KICK_MEMBERS,
        PERM_MANAGE_CHANNELS, PERM_MANAGE_ROLES, PERM_MANAGE_SERVER, PERM_VIEW_AUDIT_LOG,
        broadcast_guild_event, can_act_on, effective_permissions, has_perm, log_audit, require_perm,
    },
};

// ---------- Channel Categories ----------

#[derive(Serialize, Clone, sqlx::FromRow)]
pub struct CategoryOut {
    pub id: String,
    pub guild_id: String,
    pub name: String,
    pub position: i64,
}

pub async fn list_categories(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Vec<CategoryOut>>> {
    if effective_permissions(&s, &guild, &me).await?.is_none() {
        return Err(ApiError::Forbidden("not a member"));
    }
    let rows: Vec<CategoryOut> = sqlx::query_as(
        "SELECT id, guild_id, name, position FROM channel_categories
         WHERE guild_id = ? ORDER BY position ASC, created_at ASC",
    )
    .bind(&guild)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct CategoryBody {
    name: String,
    position: Option<i64>,
}

pub async fn create_category(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    Json(b): Json<CategoryBody>,
) -> ApiResult<Json<CategoryOut>> {
    s.action_limiter.check_create(&me)?;
    require_perm(&s, &guild, &me, PERM_MANAGE_CHANNELS, "missing Manage Channels permission").await?;
    let inst = crate::governance::load_instance_settings(&s).await?;
    let (cat_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM channel_categories WHERE guild_id = ?")
        .bind(&guild)
        .fetch_one(&s.db)
        .await?;
    if cat_count >= inst.max_categories_per_guild {
        return Err(ApiError::BadRequest("server has reached the maximum number of categories"));
    }
    let name = b.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(ApiError::BadRequest("category name must be 1-64 characters"));
    }
    let max_pos: i64 = sqlx::query_scalar::<_, Option<i64>>(
        "SELECT MAX(position) FROM channel_categories WHERE guild_id = ?",
    )
    .bind(&guild)
    .fetch_one(&s.db)
    .await?
    .unwrap_or(0);
    let position = b.position.unwrap_or(max_pos + 1).clamp(0, 10_000);
    let id = new_id();
    sqlx::query(
        "INSERT INTO channel_categories (id, guild_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&guild)
    .bind(name)
    .bind(position)
    .bind(now())
    .execute(&s.db)
    .await?;

    let out = CategoryOut { id, guild_id: guild.clone(), name: name.to_string(), position };
    log_audit(&s, &guild, &me, "category.created", Some(&out.id), &out.name).await;
    broadcast_guild_event(&s, &guild, "guild.categories_updated", &json!({ "guild_id": guild })).await;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct CategoryPatchBody {
    name: Option<String>,
    position: Option<i64>,
}

pub async fn update_category(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, cat_id)): Path<(String, String)>,
    Json(b): Json<CategoryPatchBody>,
) -> ApiResult<Json<CategoryOut>> {
    require_perm(&s, &guild, &me, PERM_MANAGE_CHANNELS, "missing Manage Channels permission").await?;
    let existing: CategoryOut = sqlx::query_as(
        "SELECT id, guild_id, name, position FROM channel_categories WHERE id = ? AND guild_id = ?",
    )
    .bind(&cat_id)
    .bind(&guild)
    .fetch_optional(&s.db)
    .await?
    .ok_or(ApiError::NotFound)?;

    let name = match b.name {
        Some(ref n) => {
            let t = n.trim();
            if t.is_empty() || t.len() > 64 {
                return Err(ApiError::BadRequest("category name must be 1-64 characters"));
            }
            t.to_string()
        }
        None => existing.name,
    };
    let position = b.position.unwrap_or(existing.position).clamp(0, 10_000);
    sqlx::query("UPDATE channel_categories SET name = ?, position = ? WHERE id = ?")
        .bind(&name)
        .bind(position)
        .bind(&cat_id)
        .execute(&s.db)
        .await?;

    let out = CategoryOut { id: cat_id, guild_id: guild.clone(), name, position };
    log_audit(&s, &guild, &me, "category.updated", Some(&out.id), &out.name).await;
    broadcast_guild_event(&s, &guild, "guild.categories_updated", &json!({ "guild_id": guild })).await;
    Ok(Json(out))
}

pub async fn delete_category(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, cat_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    require_perm(&s, &guild, &me, PERM_MANAGE_CHANNELS, "missing Manage Channels permission").await?;
    let existing: Option<(String,)> =
        sqlx::query_as("SELECT name FROM channel_categories WHERE id = ? AND guild_id = ?")
            .bind(&cat_id)
            .bind(&guild)
            .fetch_optional(&s.db)
            .await?;
    let (name,) = existing.ok_or(ApiError::NotFound)?;
    let mut tx = s.db.begin().await?;
    sqlx::query("UPDATE channels SET category_id = NULL WHERE guild_id = ? AND category_id = ?")
        .bind(&guild)
        .bind(&cat_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM channel_categories WHERE id = ?").bind(&cat_id).execute(&mut *tx).await?;
    tx.commit().await?;

    log_audit(&s, &guild, &me, "category.deleted", Some(&cat_id), &name).await;
    broadcast_guild_event(&s, &guild, "guild.categories_updated", &json!({ "guild_id": guild })).await;
    Ok(Json(json!({ "deleted": true })))
}

#[derive(Deserialize)]
pub struct ReorderIdsBody {
    pub ids: Vec<String>,
}

pub async fn reorder_categories(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    Json(b): Json<ReorderIdsBody>,
) -> ApiResult<Json<Value>> {
    require_perm(&s, &guild, &me, PERM_MANAGE_CHANNELS, "missing Manage Channels permission").await?;
    if b.ids.is_empty() || b.ids.len() > 100 {
        return Err(ApiError::BadRequest("invalid category reorder payload"));
    }
    let mut tx = s.db.begin().await?;
    for (idx, cat_id) in b.ids.iter().enumerate() {
        let res = sqlx::query("UPDATE channel_categories SET position = ? WHERE id = ? AND guild_id = ?")
            .bind(idx as i64)
            .bind(cat_id)
            .bind(&guild)
            .execute(&mut *tx)
            .await?;
        if res.rows_affected() == 0 {
            return Err(ApiError::BadRequest("category not found in this server"));
        }
    }
    tx.commit().await?;
    log_audit(&s, &guild, &me, "categories.reordered", None, &format!("{} categories", b.ids.len())).await;
    broadcast_guild_event(&s, &guild, "guild.categories_updated", &json!({ "guild_id": guild })).await;
    Ok(Json(json!({ "ok": true })))
}

// ---------- Per-Channel Permission Overrides ----------

#[derive(Serialize, sqlx::FromRow)]
pub struct ChannelOverrideOut {
    pub channel_id: String,
    pub role_id: String,
    pub allow_perms: i64,
    pub deny_perms: i64,
}

pub async fn list_overrides(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, channel_id)): Path<(String, String)>,
) -> ApiResult<Json<Vec<ChannelOverrideOut>>> {
    let perms = effective_permissions(&s, &guild, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_MANAGE_CHANNELS) && !has_perm(perms, PERM_MANAGE_ROLES) {
        return Err(ApiError::Forbidden("missing Manage Channels or Manage Roles permission"));
    }
    let ch: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM channels WHERE id = ? AND guild_id = ?")
        .bind(&channel_id)
        .bind(&guild)
        .fetch_optional(&s.db)
        .await?;
    if ch.is_none() {
        return Err(ApiError::NotFound);
    }
    let rows: Vec<ChannelOverrideOut> = sqlx::query_as(
        "SELECT channel_id, role_id, allow_perms, deny_perms FROM channel_overrides WHERE channel_id = ?",
    )
    .bind(&channel_id)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct OverrideBody {
    allow_perms: i64,
    deny_perms: i64,
}

pub async fn set_override(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, channel_id, role_id)): Path<(String, String, String)>,
    Json(b): Json<OverrideBody>,
) -> ApiResult<Json<ChannelOverrideOut>> {
    let perms = effective_permissions(&s, &guild, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_MANAGE_CHANNELS) && !has_perm(perms, PERM_MANAGE_ROLES) {
        return Err(ApiError::Forbidden("missing Manage Channels or Manage Roles permission"));
    }
    let ch: Option<(String,)> = sqlx::query_as("SELECT name FROM channels WHERE id = ? AND guild_id = ?")
        .bind(&channel_id)
        .bind(&guild)
        .fetch_optional(&s.db)
        .await?;
    let (ch_name,) = ch.ok_or(ApiError::NotFound)?;
    let role: Option<(String,)> = sqlx::query_as("SELECT name FROM guild_roles WHERE id = ? AND guild_id = ?")
        .bind(&role_id)
        .bind(&guild)
        .fetch_optional(&s.db)
        .await?;
    let (role_name,) = role.ok_or(ApiError::NotFound)?;

    let before_vis = crate::roles::snapshot_connected_visibility(&s, &guild, None).await;
    let allow = b.allow_perms & PERM_ALL;
    let deny = (b.deny_perms & PERM_ALL) & !allow;
    if allow == 0 && deny == 0 {
        sqlx::query("DELETE FROM channel_overrides WHERE channel_id = ? AND role_id = ?")
            .bind(&channel_id)
            .bind(&role_id)
            .execute(&s.db)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO channel_overrides (channel_id, role_id, allow_perms, deny_perms)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(channel_id, role_id) DO UPDATE SET allow_perms = ?3, deny_perms = ?4",
        )
        .bind(&channel_id)
        .bind(&role_id)
        .bind(allow)
        .bind(deny)
        .execute(&s.db)
        .await?;
    }
    crate::roles::apply_visibility_diffs(&s, &guild, before_vis).await;

    log_audit(
        &s,
        &guild,
        &me,
        "channel.override_updated",
        Some(&channel_id),
        &format!("#{ch_name} / {role_name}"),
    )
    .await;
    broadcast_guild_event(&s, &guild, "guild.roles_updated", &json!({ "guild_id": guild })).await;
    Ok(Json(ChannelOverrideOut { channel_id, role_id, allow_perms: allow, deny_perms: deny }))
}

pub async fn delete_override(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, channel_id, role_id)): Path<(String, String, String)>,
) -> ApiResult<Json<Value>> {
    let perms = effective_permissions(&s, &guild, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_MANAGE_CHANNELS) && !has_perm(perms, PERM_MANAGE_ROLES) {
        return Err(ApiError::Forbidden("missing Manage Channels or Manage Roles permission"));
    }
    let before_vis = crate::roles::snapshot_connected_visibility(&s, &guild, None).await;
    sqlx::query(
        "DELETE FROM channel_overrides
         WHERE channel_id = ? AND role_id = ?
           AND EXISTS (SELECT 1 FROM channels WHERE id = ? AND guild_id = ?)",
    )
    .bind(&channel_id)
    .bind(&role_id)
    .bind(&channel_id)
    .bind(&guild)
    .execute(&s.db)
    .await?;
    crate::roles::apply_visibility_diffs(&s, &guild, before_vis).await;
    broadcast_guild_event(&s, &guild, "guild.roles_updated", &json!({ "guild_id": guild })).await;
    Ok(Json(json!({ "deleted": true })))
}

// ---------- Member Timeout ----------

#[derive(Deserialize)]
pub struct TimeoutBody {
    /// Duration in seconds (0 or None clears timeout). Max 7 days (604800s).
    duration_secs: Option<i64>,
    reason: Option<String>,
}

pub async fn timeout_member(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, target)): Path<(String, String)>,
    Json(b): Json<TimeoutBody>,
) -> ApiResult<Json<Value>> {
    if target == me {
        return Err(ApiError::BadRequest("cannot time out yourself"));
    }
    require_perm(&s, &guild, &me, PERM_KICK_MEMBERS, "missing Kick/Moderate Members permission").await?;
    if !can_act_on(&s, &guild, &me, &target).await? {
        return Err(ApiError::Forbidden("cannot time out a member with equal or higher role"));
    }
    let exists: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM guild_members WHERE guild_id = ? AND user_id = ?")
            .bind(&guild)
            .bind(&target)
            .fetch_optional(&s.db)
            .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }

    let secs = b.duration_secs.unwrap_or(0).clamp(0, 7 * 24 * 3600);
    let until: Option<i64> = if secs > 0 { Some(now() + secs) } else { None };
    sqlx::query("UPDATE guild_members SET timed_out_until = ? WHERE guild_id = ? AND user_id = ?")
        .bind(until)
        .bind(&guild)
        .bind(&target)
        .execute(&s.db)
        .await?;

    // If newly timed out and currently in voice in this guild, mute their LiveKit audio track.
    if until.is_some()
        && let Some(vs) = s.hub.voice_get(&target).await
        && vs.guild_id == guild
    {
        let (backend, room) = crate::media::current(&s, &vs.channel_id).await?;
        crate::livekit::mute_participant_audio(backend, &room, &target, true).await;
    }

    let detail = match (until, b.reason.as_deref().map(str::trim).filter(|r| !r.is_empty())) {
        (Some(_), Some(r)) => format!("{secs}s — {r}"),
        (Some(_), None) => format!("{secs}s"),
        (None, _) => "timeout cleared".to_string(),
    };
    log_audit(&s, &guild, &me, "member.timeout", Some(&target), &detail).await;
    broadcast_guild_event(
        &s,
        &guild,
        "guild.member_timeout",
        &json!({ "guild_id": guild, "user_id": target, "timed_out_until": until }),
    )
    .await;
    Ok(Json(json!({ "timed_out_until": until })))
}

// ---------- Bans List & Unban ----------

#[derive(Serialize, sqlx::FromRow)]
pub struct BanOut {
    pub user_id: String,
    pub username: String,
    pub avatar_updated_at: Option<i64>,
    pub reason: String,
    pub banned_by_name: Option<String>,
    pub created_at: i64,
}

pub async fn list_bans(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Vec<BanOut>>> {
    require_perm(&s, &guild, &me, PERM_BAN_MEMBERS, "missing Ban Members permission").await?;
    let rows: Vec<BanOut> = sqlx::query_as(
        "SELECT b.user_id, u.username, u.avatar_updated_at, b.reason, ub.username AS banned_by_name, b.created_at
         FROM guild_bans b
         JOIN users u ON u.id = b.user_id
         LEFT JOIN users ub ON ub.id = b.banned_by
         WHERE b.guild_id = ? ORDER BY b.created_at DESC",
    )
    .bind(&guild)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows))
}

pub async fn unban_member(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, target)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    require_perm(&s, &guild, &me, PERM_BAN_MEMBERS, "missing Ban Members permission").await?;
    let r = sqlx::query("DELETE FROM guild_bans WHERE guild_id = ? AND user_id = ?")
        .bind(&guild)
        .bind(&target)
        .execute(&s.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    log_audit(&s, &guild, &me, "member.unbanned", Some(&target), "ban revoked").await;
    Ok(Json(json!({ "unbanned": true })))
}

// ---------- Audit Log ----------

#[derive(Serialize, sqlx::FromRow)]
pub struct AuditLogOut {
    pub id: String,
    pub guild_id: String,
    pub actor_id: String,
    pub actor_name: String,
    pub action: String,
    pub target_id: Option<String>,
    pub target_name: Option<String>,
    pub details: String,
    pub created_at: i64,
}

#[derive(Deserialize)]
pub struct AuditQuery {
    limit: Option<i64>,
    action: Option<String>,
}

pub async fn list_audit_logs(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    Query(q): Query<AuditQuery>,
) -> ApiResult<Json<Vec<AuditLogOut>>> {
    let perms = effective_permissions(&s, &guild, &me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    let allowed = has_perm(perms, PERM_ADMINISTRATOR)
        || has_perm(perms, PERM_VIEW_AUDIT_LOG)
        || has_perm(perms, PERM_MANAGE_SERVER);
    if !allowed {
        return Err(ApiError::Forbidden("missing View Audit Log permission"));
    }
    let limit = q.limit.unwrap_or(80).clamp(1, 200);
    let rows: Vec<AuditLogOut> = if let Some(act) = q.action.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
        sqlx::query_as(
            "SELECT l.id, l.guild_id, l.actor_id, COALESCE(ua.username, 'Unknown') AS actor_name,
                    l.action, l.target_id, ut.username AS target_name, l.details, l.created_at
             FROM audit_logs l
             LEFT JOIN users ua ON ua.id = l.actor_id
             LEFT JOIN users ut ON ut.id = l.target_id
             WHERE l.guild_id = ? AND l.action = ?
             ORDER BY l.created_at DESC, l.rowid DESC LIMIT ?",
        )
        .bind(&guild)
        .bind(act)
        .bind(limit)
        .fetch_all(&s.db)
        .await?
    } else {
        sqlx::query_as(
            "SELECT l.id, l.guild_id, l.actor_id, COALESCE(ua.username, 'Unknown') AS actor_name,
                    l.action, l.target_id, ut.username AS target_name, l.details, l.created_at
             FROM audit_logs l
             LEFT JOIN users ua ON ua.id = l.actor_id
             LEFT JOIN users ut ON ut.id = l.target_id
             WHERE l.guild_id = ?
             ORDER BY l.created_at DESC, l.rowid DESC LIMIT ?",
        )
        .bind(&guild)
        .bind(limit)
        .fetch_all(&s.db)
        .await?
    };
    Ok(Json(rows))
}

// ---------- Managed Invites ----------

#[derive(Serialize, sqlx::FromRow)]
pub struct InviteOut {
    pub code: String,
    pub guild_id: String,
    pub created_by: String,
    pub creator_name: String,
    pub max_uses: i64,
    pub uses: i64,
    pub expires_at: Option<i64>,
    pub created_at: i64,
}

async fn require_invite_perm(s: &AppState, guild: &str, me: &str) -> ApiResult<()> {
    let perms = effective_permissions(s, guild, me)
        .await?
        .ok_or(ApiError::Forbidden("not a member"))?;
    if !has_perm(perms, PERM_CREATE_INVITES) && !has_perm(perms, PERM_MANAGE_SERVER) {
        return Err(ApiError::Forbidden("missing Create Invites permission"));
    }
    Ok(())
}

pub async fn list_invites(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
) -> ApiResult<Json<Vec<InviteOut>>> {
    require_invite_perm(&s, &guild, &me).await?;
    let rows: Vec<InviteOut> = sqlx::query_as(
        "SELECT i.code, i.guild_id, i.created_by, u.username AS creator_name,
                i.max_uses, i.uses, i.expires_at, i.created_at
         FROM guild_invites i
         JOIN users u ON u.id = i.created_by
         WHERE i.guild_id = ?
         ORDER BY i.created_at DESC",
    )
    .bind(&guild)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct CreateInviteBody {
    /// 0 = unlimited uses.
    #[serde(default)]
    max_uses: i64,
    /// None or 0 = never expires. Max 30 days.
    expires_in_secs: Option<i64>,
}

pub async fn create_invite(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path(guild): Path<String>,
    Json(b): Json<CreateInviteBody>,
) -> ApiResult<Json<InviteOut>> {
    s.action_limiter.check_create(&me)?;
    require_invite_perm(&s, &guild, &me).await?;
    let max_uses = b.max_uses.clamp(0, 10_000);
    let ts = now();
    let expires_at = b
        .expires_in_secs
        .filter(|&secs| secs > 0)
        .map(|secs| ts + secs.clamp(60, 30 * 24 * 3600));
    let code: String = new_id().chars().filter(|c| *c != '-').take(10).collect();
    sqlx::query(
        "INSERT INTO guild_invites (code, guild_id, created_by, max_uses, uses, expires_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)",
    )
    .bind(&code)
    .bind(&guild)
    .bind(&me)
    .bind(max_uses)
    .bind(expires_at)
    .bind(ts)
    .execute(&s.db)
    .await?;

    let (creator_name,): (String,) = sqlx::query_as("SELECT username FROM users WHERE id = ?")
        .bind(&me)
        .fetch_one(&s.db)
        .await?;
    log_audit(&s, &guild, &me, "invite.created", None, &format!("code={code}, max_uses={max_uses}")).await;
    Ok(Json(InviteOut {
        code,
        guild_id: guild,
        created_by: me,
        creator_name,
        max_uses,
        uses: 0,
        expires_at,
        created_at: ts,
    }))
}

pub async fn delete_invite(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Path((guild, code)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    require_invite_perm(&s, &guild, &me).await?;
    let r = sqlx::query("DELETE FROM guild_invites WHERE guild_id = ? AND code = ?")
        .bind(&guild)
        .bind(&code)
        .execute(&s.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    log_audit(&s, &guild, &me, "invite.deleted", None, &format!("code={code}")).await;
    Ok(Json(json!({ "deleted": true })))
}
