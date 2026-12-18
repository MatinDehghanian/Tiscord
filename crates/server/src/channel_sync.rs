//! A signed, read-only channel stream. Sequence numbers are local to one grant.
use crate::{
    AppState,
    error::{ApiError, ApiResult},
    new_id,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use tiscord_crypto::b64u_encode;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

pub const SCOPE: &str = "channel_sync_v1";
const PAGE: i64 = 16;
const WINDOW: i64 = 2048;
const CHUNK: i64 = 128 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Pull {
    Snapshot { after: String },
    Changes { cursor: i64 },
    Blob { id: String, offset: i64 },
}

pub async fn grant(
    conn: &mut SqliteConnection,
    backend: &str,
    channel: &str,
) -> Result<Value, Box<dyn std::error::Error>> {
    let stream = new_id();
    let result = sqlx::query(
        "INSERT INTO sync_streams(backend,node,channel,stream)
        SELECT p.backend,p.node,c.id,? FROM media_peers p JOIN channels c ON c.id=?
        WHERE p.backend=? AND p.revoked IS NULL AND c.kind='text'",
    )
    .bind(&stream)
    .bind(channel)
    .bind(backend)
    .execute(conn)
    .await?;
    if result.rows_affected() != 1 {
        return Err("active peer and text channel required".into());
    }
    Ok(json!({"stream":stream,"channel":channel,"backend":backend}))
}

fn document(raw: &str) -> ApiResult<Value> {
    serde_json::from_str(raw).map_err(|_| ApiError::Internal("invalid sync document".into()))
}

pub async fn read(
    s: &AppState,
    backend: &str,
    node: &str,
    key: &str,
    stream: &str,
    pull: Pull,
) -> ApiResult<Value> {
    // Re-check the credential and grant in the same read snapshot as the page.
    let mut tx = s.db.begin().await?;
    let (channel,head,closed):(String,i64,bool)=sqlx::query_as(
        "SELECT g.channel,g.seq,g.closed FROM sync_streams g JOIN media_peers p ON p.backend=g.backend
        WHERE g.backend=? AND g.node=? AND g.stream=? AND p.node=g.node AND p.public_key=? AND p.revoked IS NULL")
        .bind(backend).bind(node).bind(stream).bind(key).fetch_optional(&mut *tx).await?
        .ok_or(ApiError::Forbidden("channel sync not granted"))?;
    if closed {
        return Ok(json!({"closed":true,"head":head}));
    }
    let mut data = match pull {
        Pull::Snapshot { after } => {
            // The receiver stages this scan, then replays everything since page
            // one's watermark through at least the last page's watermark.
            let rows:Vec<String>=sqlx::query_scalar(
                "SELECT document FROM sync_documents WHERE channel_id=? AND id>? ORDER BY id LIMIT ?")
                .bind(&channel).bind(after).bind(PAGE).fetch_all(&mut *tx).await?;
            let items = rows
                .iter()
                .map(|raw| document(raw))
                .collect::<ApiResult<Vec<_>>>()?;
            json!({"items":items,"last":rows.len()<PAGE as usize})
        }
        Pull::Changes { cursor } => {
            if cursor < 0 || cursor > head {
                return Err(ApiError::Conflict("invalid stream cursor"));
            }
            if head - cursor > WINDOW {
                return Ok(json!({"reset":true,"head":head}));
            }
            let rows:Vec<(i64,String,Option<String>)>=sqlx::query_as(
                "SELECT seq,message_id,document FROM sync_outbox WHERE stream=? AND seq>? ORDER BY seq LIMIT ?")
                .bind(stream).bind(cursor).bind(PAGE).fetch_all(&mut *tx).await?;
            let mut events = Vec::new();
            for (seq, id, raw) in rows {
                let item = raw.as_deref().map(document).transpose()?;
                events.push(json!({"seq":seq,"id":id,"item":item}));
            }
            json!({"events":events})
        }
        Pull::Blob { id, offset } => {
            let (size,hash):(i64,Option<String>)=sqlx::query_as(
                "SELECT a.size,a.sha256 FROM attachments a JOIN message_attachments ma ON ma.attachment_id=a.id
                 JOIN messages m ON m.id=ma.message_id WHERE a.id=? AND a.scope='channel' AND a.subscope=''
                 AND ma.message_kind='channel' AND a.scope_id=? AND m.channel_id=a.scope_id LIMIT 1")
                .bind(&id).bind(&channel).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
            tx.commit().await?;
            blob(s, &id, size, hash, offset).await?
        }
    };
    data["head"] = json!(head);
    data["channel"] = json!(channel);
    Ok(data)
}

fn blob_hash_cache() -> &'static std::sync::Mutex<std::collections::HashMap<(String, i64), String>>
{
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<(String, i64), String>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

async fn blob(
    s: &AppState,
    id: &str,
    size: i64,
    hash: Option<String>,
    offset: i64,
) -> ApiResult<Value> {
    if offset < 0
        || (size > 0 && offset >= size)
        || (size == 0 && offset > 0)
        || offset % CHUNK != 0
        || uuid::Uuid::parse_str(id).is_err()
    {
        return Err(ApiError::BadRequest("invalid sync chunk"));
    }
    let dir = std::path::Path::new(&s.config.upload_dir);
    let path = match &hash {
        Some(h) if h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()) => {
            dir.join("cas").join(h)
        }
        Some(_) => return Err(ApiError::NotFound),
        None => dir.join(id),
    };
    let mut file = tokio::fs::File::open(&path)
        .await
        .map_err(|_| ApiError::NotFound)?;
    let io = |_: std::io::Error| ApiError::Internal("sync attachment read failed".into());
    if file.metadata().await.map_err(io)?.len() != size as u64 {
        return Err(ApiError::NotFound);
    }
    // Legacy and opaque attachments have no CAS hash. Hash ciphertext on the blocking pool and cache it.
    let mut hash = hash;
    if hash.is_none() && offset == 0 {
        let cached = blob_hash_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&(id.to_string(), size))
            .cloned();
        if let Some(h) = cached {
            hash = Some(h);
        } else {
            let hash_path = path.clone();
            let digest = tokio::task::spawn_blocking(move || -> std::io::Result<String> {
                use std::io::Read as _;
                let mut f = std::fs::File::open(hash_path)?;
                let mut h = Sha256::new();
                let mut buf = vec![0u8; CHUNK as usize];
                loop {
                    let count = f.read(&mut buf)?;
                    if count == 0 {
                        break;
                    }
                    h.update(&buf[..count]);
                }
                Ok(tiscord_crypto::hex_encode(&h.finalize()))
            })
            .await
            .map_err(|_| ApiError::Internal("sync hash task failed".into()))?
            .map_err(io)?;
            {
                let mut cache = blob_hash_cache().lock().unwrap_or_else(|e| e.into_inner());
                if cache.len() >= 2048 {
                    cache.clear();
                }
                cache.insert((id.to_string(), size), digest.clone());
            }
            hash = Some(digest);
        }
    }
    file.seek(std::io::SeekFrom::Start(offset as u64))
        .await
        .map_err(io)?;
    let mut buf = vec![0; (size - offset).min(CHUNK) as usize];
    file.read_exact(&mut buf).await.map_err(io)?;
    Ok(json!({"id":id,"size":size,"offset":offset,"sha256":hash,"bytes":b64u_encode(&buf)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::test_state;

    #[tokio::test]
    async fn outbox_is_scoped_atomic_bounded_and_revocable() {
        let s = test_state().await;
        sqlx::raw_sql("
        INSERT INTO users(id,username,password_hash,created_at) VALUES('u','user','secret',0);
        INSERT INTO guilds(id,name,owner_id,invite_code,created_at) VALUES('g','G','u','private',0);
        INSERT INTO channels(id,guild_id,name,kind,created_at) VALUES('c','g','test','text',0),('x','g','other','text',0);
        INSERT INTO media_peers(backend,node,endpoint,public_key,protocol,updated) VALUES('edge','n','wss://example.org','key',1,0);
        INSERT INTO messages(id,channel_id,author_id,content,created_at,encryption_version) VALUES('a','c','u','ciphertext',0,1);
        ").execute(&s.db).await.unwrap();
        let info = grant(&mut s.db.acquire().await.unwrap(), "edge", "c")
            .await
            .unwrap();
        let stream = info["stream"].as_str().unwrap();
        let pull = |p| read(&s, "edge", "n", "key", stream, p);
        let snap = pull(Pull::Snapshot {
            after: String::new(),
        })
        .await
        .unwrap();
        assert_eq!(snap["head"], 0);
        assert_eq!(snap["items"][0]["content"], "ciphertext");
        assert!(!snap.to_string().contains("secret"));
        assert!(!snap.to_string().contains("private"));
        let mut tx = s.db.begin().await.unwrap();
        sqlx::query("DELETE FROM messages WHERE id='a'")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        sqlx::raw_sql("
        INSERT INTO messages(id,channel_id,author_id,content,created_at) VALUES('b','x','u','excluded',0);
        UPDATE messages SET content='edited' WHERE id='a';
        DELETE FROM messages WHERE id='a';
        ").execute(&s.db).await.unwrap();
        let delta = pull(Pull::Changes { cursor: 0 }).await.unwrap();
        assert_eq!(delta["head"], 2);
        assert_eq!(delta["events"][0]["item"]["content"], "edited");
        assert_eq!(delta["events"][1]["item"], Value::Null);
        assert!(
            read(
                &s,
                "edge",
                "other",
                "key",
                stream,
                Pull::Changes { cursor: 0 }
            )
            .await
            .is_err()
        );
        sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2048)
            INSERT INTO messages(id,channel_id,author_id,content,created_at) SELECT 'm'||i,'c','u','ok',0 FROM n")
            .execute(&s.db).await.unwrap();
        assert_eq!(
            pull(Pull::Changes { cursor: 1 }).await.unwrap()["reset"],
            true
        );
        assert_eq!(
            pull(Pull::Changes { cursor: 2 }).await.unwrap()["events"][0]["seq"],
            3
        );
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sync_outbox")
            .fetch_one(&s.db)
            .await
            .unwrap();
        assert_eq!(count, WINDOW);
        sqlx::query("DELETE FROM channels WHERE id='c'")
            .execute(&s.db)
            .await
            .unwrap();
        assert_eq!(
            pull(Pull::Changes { cursor: 2 }).await.unwrap()["closed"],
            true
        );
        sqlx::query("UPDATE media_peers SET revoked=1")
            .execute(&s.db)
            .await
            .unwrap();
        assert!(pull(Pull::Changes { cursor: 2 }).await.is_err());
    }
}
