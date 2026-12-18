//! Coordinate API startup and administrative writes with the local replica agent.
use std::{fs::File, io, path::Path};

pub struct Lease {
    _shared: File,
    _api: Option<File>,
}

pub fn acquire(database: &Path, admin: bool) -> io::Result<Lease> {
    let dir = database.parent().unwrap_or(Path::new("."));
    let open = |name: &str| {
        File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join(name))
    };
    let shared = open(".writer.lock")?;
    shared.try_lock_shared()?;
    match std::fs::read(dir.join(".replica.json")) {
        Ok(data) => {
            let state: serde_json::Value = serde_json::from_slice(&data)?;
            if state["mode"] != "active" || state["epoch"].as_u64().unwrap_or(0) == 0 {
                return Err(io::Error::other("writer fenced by replica manager"));
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if std::env::var("TISCORD_ROLE")
                .is_ok_and(|v| v.trim().eq_ignore_ascii_case("replica"))
            {
                return Err(io::Error::other("missing replica state"));
            }
        }
        Err(e) => return Err(e),
    }
    let api = if admin {
        None
    } else {
        let file = open(".api.lock")?;
        file.try_lock()?;
        Some(file)
    };
    Ok(Lease {
        _shared: shared,
        _api: api,
    })
}

#[test]
fn rejects_duplicate_writer_and_fenced_administration() {
    let root = std::env::temp_dir().join(crate::new_id());
    std::fs::create_dir(&root).unwrap();
    let db = root.join("tiscord.db");
    let lease = acquire(&db, false).unwrap();
    assert!(acquire(&db, true).is_ok());
    assert!(acquire(&db, false).is_err());
    let fence = File::open(root.join(".writer.lock")).unwrap();
    assert!(fence.try_lock().is_err());
    drop(lease);
    fence.try_lock().unwrap();
    assert!(acquire(&db, false).is_err());
    drop(fence);
    for mode in ["standby", "fenced", "invalid"] {
        let state = serde_json::json!({"mode":mode,"epoch":1});
        std::fs::write(root.join(".replica.json"), state.to_string()).unwrap();
        assert!(acquire(&db, true).is_err());
        assert!(acquire(&db, false).is_err());
    }
    std::fs::remove_dir_all(root).unwrap();
}
