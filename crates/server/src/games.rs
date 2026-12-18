//! Server-managed game catalog (metadata + SVG logos) and live game activity presence.
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, header},
    response::IntoResponse,
};
use serde::Serialize;
use serde_json::json;
use sqlx::SqlitePool;

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    hub::GameActivity,
};

struct GameSeed {
    id: &'static str,
    name: &'static str,
    exes: &'static [&'static str],
    category: &'static str,
    color: &'static str,
    badge: &'static str,
    glyph: &'static str,
}

/// Wrap an official Steam app icon (PNG, fetched via `scripts/fetch_game_icons.py`) in an SVG
/// so the `/icon` endpoint keeps a single content type.
fn build_image_svg(png: &[u8]) -> String {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(png);
    // Tiny pixel-art icons (e.g. Stardew Valley's 32x32) look better scaled without smoothing.
    let pixelated = imagesize::blob_size(png).is_ok_and(|s| s.width < 64);
    let style = if pixelated { r#" style="image-rendering:pixelated""# } else { "" };
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><image href="data:image/png;base64,{b64}" x="0" y="0" width="64" height="64" preserveAspectRatio="xMidYMid meet"{style}/></svg>"##
    )
}

/// Official Steam client icons (same assets SteamDB shows), keyed by catalog id.
macro_rules! steam_icons {
    ($($id:literal),* $(,)?) => {
        fn steam_icon(id: &str) -> Option<&'static [u8]> {
            match id {
                $($id => Some(include_bytes!(concat!("../assets/games/", $id, ".png")).as_slice()),)*
                _ => None,
            }
        }
    };
}

steam_icons!(
    "cs2", "dota2", "gtav", "apex", "warzone", "pubg", "overwatch2", "rocketleague", "r6siege", "rust",
    "eldenring", "cyberpunk2077", "rdr2", "eafc", "terraria", "stardew", "bg3", "dbd", "helldivers2",
    "lethalcompany", "tarkov", "witcher3", "palworld",
);

fn build_svg(bg: &str, badge: &str, glyph: &str) -> String {
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="{bg}"/><stop offset="100%" stop-color="#11131a"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><rect x="2" y="2" width="60" height="60" rx="12" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="2"/>{glyph}<text x="32" y="53" text-anchor="middle" fill="#ffffff" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-weight="800" font-size="13" letter-spacing="0.5">{badge}</text></svg>"##
    )
}

const G_CROSSHAIR: &str = r##"<circle cx="32" cy="24" r="10" fill="none" stroke="#fff" stroke-width="2.5" opacity="0.92"/><line x1="32" y1="10" x2="32" y2="17" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><line x1="32" y1="31" x2="32" y2="38" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><line x1="18" y1="24" x2="25" y2="24" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><line x1="39" y1="24" x2="46" y2="24" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>"##;
const G_SWORD: &str = r##"<path d="M22 34 L42 14 M36 14 L42 14 L42 20 M24 26 L30 32" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>"##;
const G_CROWN: &str = r##"<path d="M18 33 L21 17 L28 24 L32 14 L36 24 L43 17 L46 33 Z" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/>"##;
const G_CUBE: &str = r##"<polygon points="32,12 45,19 32,26 19,19" fill="rgba(255,255,255,0.9)"/><polygon points="19,19 32,26 32,39 19,32" fill="rgba(255,255,255,0.55)"/><polygon points="45,19 32,26 32,39 45,32" fill="rgba(255,255,255,0.35)"/>"##;
const G_CAR: &str = r##"<path d="M18 31 L22 20 H42 L46 31 Z M17 31 H47 V36 H17 Z" fill="none" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/><circle cx="24" cy="36" r="2.5" fill="#fff"/><circle cx="40" cy="36" r="2.5" fill="#fff"/>"##;
const G_BALL: &str = r##"<circle cx="32" cy="24" r="11" fill="none" stroke="#fff" stroke-width="2.6"/><polygon points="32,18 37,22 35,28 29,28 27,22" fill="#fff"/>"##;
const G_SHIELD: &str = r##"<path d="M32 12 L44 17 V27 C44 33 38 37 32 39 C26 37 20 33 20 27 V17 Z" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/>"##;
const G_BOLT: &str = r##"<polygon points="34,11 21,26 31,26 28,39 43,23 33,23" fill="#fff"/>"##;
const G_STAR: &str = r##"<polygon points="32,11 35.5,20 45,20.5 37.5,26.5 40,36 32,30.5 24,36 26.5,26.5 19,20.5 28.5,20" fill="#fff"/>"##;
const G_SKULL: &str = r##"<circle cx="32" cy="23" r="10" fill="none" stroke="#fff" stroke-width="2.5"/><circle cx="28.5" cy="22" r="2" fill="#fff"/><circle cx="35.5" cy="22" r="2" fill="#fff"/><path d="M27 32 V36 M32 32 V36 M37 32 V36" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>"##;
const G_CODE: &str = r##"<polyline points="24,18 17,25 24,32" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><polyline points="40,18 47,25 40,32" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><line x1="35" y1="15" x2="29" y2="35" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>"##;

const CATALOG: &[GameSeed] = &[
    GameSeed { id: "cs2", name: "Counter-Strike 2", exes: &["cs2.exe", "csgo.exe", "cs2"], category: "FPS", color: "#de9b35", badge: "CS2", glyph: G_CROSSHAIR },
    GameSeed { id: "valorant", name: "VALORANT", exes: &["valorant-win64-shipping.exe", "valorant.exe"], category: "FPS", color: "#ff4655", badge: "VAL", glyph: G_CROSSHAIR },
    GameSeed { id: "dota2", name: "Dota 2", exes: &["dota2.exe", "dota2"], category: "MOBA", color: "#c23c2a", badge: "DOTA", glyph: G_SWORD },
    GameSeed { id: "lol", name: "League of Legends", exes: &["league of legends.exe", "leagueclientux.exe"], category: "MOBA", color: "#0ac8b9", badge: "LOL", glyph: G_CROWN },
    GameSeed { id: "gtav", name: "Grand Theft Auto V", exes: &["gta5.exe", "playgtav.exe", "gta5_enhanced.exe"], category: "Action", color: "#4ea84f", badge: "GTA V", glyph: G_CAR },
    GameSeed { id: "fivem", name: "FiveM", exes: &["fivem.exe", "fivem_gtaprocess.exe", "fivem_b3095_gtaprocess.exe", "fivem_b2944_gtaprocess.exe", "fivem_b2802_gtaprocess.exe"], category: "Roleplay", color: "#f97316", badge: "FIVEM", glyph: G_CAR },
    GameSeed { id: "minecraft", name: "Minecraft", exes: &["minecraft.windows.exe", "minecraft.exe", "badlion client.exe", "lunar client.exe", "tlauncher.exe"], category: "Sandbox", color: "#52a535", badge: "MC", glyph: G_CUBE },
    GameSeed { id: "fortnite", name: "Fortnite", exes: &["fortniteclient-win64-shipping.exe", "fortniteclient-win64-shipping_eac.exe"], category: "Battle Royale", color: "#3b82f6", badge: "FN", glyph: G_BOLT },
    GameSeed { id: "apex", name: "Apex Legends", exes: &["r5apex.exe", "r5apex_dx12.exe"], category: "Battle Royale", color: "#da292a", badge: "APEX", glyph: G_CROSSHAIR },
    GameSeed { id: "warzone", name: "Call of Duty", exes: &["cod.exe", "modernwarfare.exe", "blackops6.exe", "iw8ship.exe"], category: "FPS", color: "#65a30d", badge: "COD", glyph: G_CROSSHAIR },
    GameSeed { id: "pubg", name: "PUBG: BATTLEGROUNDS", exes: &["tslgame.exe"], category: "Battle Royale", color: "#eab308", badge: "PUBG", glyph: G_CROSSHAIR },
    GameSeed { id: "overwatch2", name: "Overwatch 2", exes: &["overwatch.exe"], category: "FPS", color: "#f99e1a", badge: "OW2", glyph: G_SHIELD },
    GameSeed { id: "rocketleague", name: "Rocket League", exes: &["rocketleague.exe"], category: "Sports", color: "#2563eb", badge: "RL", glyph: G_CAR },
    GameSeed { id: "r6siege", name: "Rainbow Six Siege", exes: &["rainbowsix.exe", "rainbowsix_vulkan.exe", "rainbowsix_be.exe"], category: "FPS", color: "#475569", badge: "R6", glyph: G_SHIELD },
    GameSeed { id: "rust", name: "Rust", exes: &["rustclient.exe", "rust.exe"], category: "Survival", color: "#cd412b", badge: "RUST", glyph: G_SKULL },
    GameSeed { id: "eldenring", name: "ELDEN RING", exes: &["eldenring.exe"], category: "RPG", color: "#ca8a04", badge: "ER", glyph: G_CROWN },
    GameSeed { id: "cyberpunk2077", name: "Cyberpunk 2077", exes: &["cyberpunk2077.exe"], category: "RPG", color: "#facc15", badge: "CP77", glyph: G_BOLT },
    GameSeed { id: "rdr2", name: "Red Dead Redemption 2", exes: &["rdr2.exe"], category: "Action", color: "#b91c1c", badge: "RDR2", glyph: G_STAR },
    GameSeed { id: "eafc", name: "EA SPORTS FC", exes: &["fc25.exe", "fc24.exe", "fifa23.exe", "fifa22.exe"], category: "Sports", color: "#16a34a", badge: "FC", glyph: G_BALL },
    GameSeed { id: "wow", name: "World of Warcraft", exes: &["wow.exe", "wowclassic.exe"], category: "MMORPG", color: "#0284c7", badge: "WOW", glyph: G_SWORD },
    GameSeed { id: "genshin", name: "Genshin Impact", exes: &["genshinimpact.exe", "yuanshen.exe"], category: "RPG", color: "#6366f1", badge: "GI", glyph: G_STAR },
    GameSeed { id: "roblox", name: "Roblox", exes: &["robloxplayerbeta.exe", "robloxstudio.exe"], category: "Sandbox", color: "#e11d48", badge: "RBLX", glyph: G_CUBE },
    GameSeed { id: "terraria", name: "Terraria", exes: &["terraria.exe"], category: "Sandbox", color: "#15803d", badge: "TERR", glyph: G_SWORD },
    GameSeed { id: "stardew", name: "Stardew Valley", exes: &["stardew valley.exe", "stardewmoddingapi.exe"], category: "Sim", color: "#d97706", badge: "SDV", glyph: G_STAR },
    GameSeed { id: "bg3", name: "Baldur's Gate 3", exes: &["bg3.exe", "bg3_dx11.exe"], category: "RPG", color: "#7c3aed", badge: "BG3", glyph: G_CROWN },
    GameSeed { id: "dbd", name: "Dead by Daylight", exes: &["deadbydaylight-win64-shipping.exe"], category: "Horror", color: "#991b1b", badge: "DBD", glyph: G_SKULL },
    GameSeed { id: "helldivers2", name: "HELLDIVERS 2", exes: &["helldivers2.exe"], category: "Co-op", color: "#eab308", badge: "HD2", glyph: G_SKULL },
    GameSeed { id: "lethalcompany", name: "Lethal Company", exes: &["lethal company.exe"], category: "Co-op", color: "#dc2626", badge: "LC", glyph: G_SKULL },
    GameSeed { id: "tarkov", name: "Escape from Tarkov", exes: &["escapefromtarkov.exe"], category: "FPS", color: "#78716c", badge: "EFT", glyph: G_CROSSHAIR },
    GameSeed { id: "witcher3", name: "The Witcher 3", exes: &["witcher3.exe"], category: "RPG", color: "#dc2626", badge: "W3", glyph: G_SWORD },
    GameSeed { id: "palworld", name: "Palworld", exes: &["palworld-win64-shipping.exe"], category: "Survival", color: "#0ea5e9", badge: "PAL", glyph: G_STAR },
    GameSeed { id: "vscode", name: "Visual Studio Code", exes: &["code.exe", "code"], category: "Dev", color: "#007acc", badge: "CODE", glyph: G_CODE },
];

pub async fn seed_games(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    for g in CATALOG {
        let exes_json = serde_json::to_string(g.exes).unwrap_or_else(|_| "[]".into());
        let svg = match steam_icon(g.id) {
            Some(png) => build_image_svg(png),
            None => build_svg(g.color, g.badge, g.glyph),
        };
        sqlx::query(
            "INSERT INTO games (id, name, exe_names, category, color, icon_svg)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               exe_names = excluded.exe_names,
               category = excluded.category,
               color = excluded.color,
               icon_svg = excluded.icon_svg",
        )
        .bind(g.id)
        .bind(g.name)
        .bind(exes_json)
        .bind(g.category)
        .bind(g.color)
        .bind(svg)
        .execute(pool)
        .await?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct GameOut {
    pub id: String,
    pub name: String,
    pub exe_names: Vec<String>,
    pub category: String,
    pub color: String,
}

#[derive(sqlx::FromRow)]
struct GameRow {
    id: String,
    name: String,
    exe_names: String,
    category: String,
    color: String,
}

pub async fn list_games(State(s): State<AppState>, AuthUser(_me): AuthUser) -> ApiResult<Json<Vec<GameOut>>> {
    let rows: Vec<GameRow> =
        sqlx::query_as("SELECT id, name, exe_names, category, color FROM games ORDER BY name ASC")
            .fetch_all(&s.db)
            .await?;
    let out = rows
        .into_iter()
        .map(|r| GameOut {
            id: r.id,
            name: r.name,
            exe_names: serde_json::from_str(&r.exe_names).unwrap_or_default(),
            category: r.category,
            color: r.color,
        })
        .collect();
    Ok(Json(out))
}

pub async fn game_icon(State(s): State<AppState>, Path(id): Path<String>) -> ApiResult<impl IntoResponse> {
    let row: Option<(String,)> = sqlx::query_as("SELECT icon_svg FROM games WHERE id = ?")
        .bind(&id)
        .fetch_optional(&s.db)
        .await?;
    let (svg,) = row.ok_or(ApiError::NotFound)?;
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/svg+xml; charset=utf-8"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400"));
    Ok((headers, svg))
}

pub async fn lookup_game_name(s: &AppState, game_id: &str) -> ApiResult<Option<String>> {
    let row: Option<(String,)> = sqlx::query_as("SELECT name FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(&s.db)
        .await?;
    Ok(row.map(|(n,)| n))
}

pub async fn broadcast_activity(s: &AppState, user_id: &str, activity: Option<&GameActivity>) {
    let peers: Vec<(String,)> = sqlx::query_as(
        "SELECT friend_id AS uid FROM friendships WHERE owner_id = ?1 AND status = 'accepted'
         UNION
         SELECT m2.user_id AS uid FROM guild_members m1
         JOIN guilds g ON g.id = m1.guild_id
         JOIN guild_members m2 ON m2.guild_id = m1.guild_id
         WHERE m1.user_id = ?1 AND g.hide_members = 0",
    )
    .bind(user_id)
    .fetch_all(&s.db)
    .await
    .unwrap_or_default();
    let mut targets: std::collections::HashSet<String> = peers.into_iter().map(|(u,)| u).collect();
    let hidden_guilds: Vec<(String,)> = sqlx::query_as(
        "SELECT gm.guild_id FROM guild_members gm
         JOIN guilds g ON g.id = gm.guild_id
         WHERE gm.user_id = ? AND g.hide_members = 1",
    )
    .bind(user_id)
    .fetch_all(&s.db)
    .await
    .unwrap_or_default();
    for (gid,) in hidden_guilds {
        if let Ok(cache) = crate::roles::GuildPermCache::load(s, &gid, None).await {
            for uid in cache.member_ids() {
                if s.hub.is_connected(uid).await
                    && cache.guild_perms(uid).is_some_and(|p| crate::roles::has_perm(p, crate::roles::PERM_MANAGE_SERVER))
                {
                    targets.insert(uid.to_string());
                }
            }
        }
    }

    let payload = json!({
        "user_id": user_id,
        "activity": activity,
    });
    s.hub.send(user_id, "activity.update", &payload).await;
    if !s.hub.is_online(user_id).await {
        return;
    }
    for uid in targets {
        if uid != user_id {
            s.hub.send(&uid, "activity.update", &payload).await;
        }
    }
}
