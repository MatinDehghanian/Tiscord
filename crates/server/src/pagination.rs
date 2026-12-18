//! Unified cursor pagination contract (`cursor`, `limit`, `next_cursor`) with deterministic
//! `(sort_key, id)` tie-breaking so equal sort keys never skip or duplicate records across pages.

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::error::ApiError;

#[derive(Debug, Default, Deserialize)]
pub struct CursorQuery {
    pub cursor: Option<String>,
    pub limit: Option<usize>,
}

impl CursorQuery {
    pub fn is_paginated(&self) -> bool {
        self.cursor.is_some() || self.limit.is_some()
    }

    pub fn effective_limit(&self, default_limit: usize, max_limit: usize) -> usize {
        self.limit.unwrap_or(default_limit).clamp(1, max_limit)
    }
}

pub fn encode_cursor(sort_key: i64, id: &str) -> String {
    URL_SAFE_NO_PAD.encode(format!("{sort_key}:{id}"))
}

pub fn decode_cursor(raw: &str) -> Result<(i64, String), ApiError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.trim())
        .map_err(|_| ApiError::BadRequest("invalid pagination cursor"))?;
    let s =
        String::from_utf8(bytes).map_err(|_| ApiError::BadRequest("invalid pagination cursor"))?;
    let (k, id) = s
        .split_once(':')
        .ok_or(ApiError::BadRequest("invalid pagination cursor"))?;
    let key = k
        .parse::<i64>()
        .map_err(|_| ApiError::BadRequest("invalid pagination cursor"))?;
    if id.is_empty() {
        return Err(ApiError::BadRequest("invalid pagination cursor"));
    }
    Ok((key, id.to_string()))
}

/// Paginates an arbitrary collection sorted descending by `(sort_key, id)` with strict `<`
/// cursor comparison so equal `sort_key` values are ordered deterministically by `id` with
/// zero gaps and zero duplicates.
pub fn paginate_desc<T, FK, FI>(
    mut items: Vec<T>,
    query: &CursorQuery,
    default_limit: usize,
    max_limit: usize,
    key_fn: FK,
    id_fn: FI,
) -> Result<(Vec<T>, Option<String>), ApiError>
where
    FK: Fn(&T) -> i64,
    FI: Fn(&T) -> &str,
{
    items.sort_by(|a, b| {
        key_fn(b)
            .cmp(&key_fn(a))
            .then_with(|| id_fn(b).cmp(id_fn(a)))
    });

    if let Some(raw_cursor) = query
        .cursor
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let (ck, cid) = decode_cursor(raw_cursor)?;
        items.retain(|item| (key_fn(item), id_fn(item)) < (ck, cid.as_str()));
    }

    let limit = query.effective_limit(default_limit, max_limit);
    let has_more = items.len() > limit;
    items.truncate(limit);
    let next_cursor = if has_more {
        items
            .last()
            .map(|last| encode_cursor(key_fn(last), id_fn(last)))
    } else {
        None
    };
    Ok((items, next_cursor))
}

/// Helper that returns `{ items, next_cursor }` when pagination params are present,
/// or a backward-compatible raw JSON array when neither `cursor` nor `limit` is passed.
pub fn respond_maybe_paginated<T, FK, FI>(
    items: Vec<T>,
    query: &CursorQuery,
    default_limit: usize,
    max_limit: usize,
    key_fn: FK,
    id_fn: FI,
) -> Result<Value, ApiError>
where
    T: serde::Serialize,
    FK: Fn(&T) -> i64,
    FI: Fn(&T) -> &str,
{
    if !query.is_paginated() {
        return Ok(json!(items));
    }
    let (page, next_cursor) = paginate_desc(items, query, default_limit, max_limit, key_fn, id_fn)?;
    Ok(json!({
        "items": page,
        "next_cursor": next_cursor,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_sort_keys_traverse_without_gaps_or_duplicates() {
        #[derive(Clone, Debug, serde::Serialize)]
        struct Row {
            id: String,
            ts: i64,
        }
        // 7 records all sharing the EXACT same timestamp!
        let rows: Vec<Row> = (1..=7)
            .map(|i| Row {
                id: format!("rec-{i:02}"),
                ts: 1_700_000_000,
            })
            .collect();

        let mut seen = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let q = CursorQuery {
                cursor: cursor.clone(),
                limit: Some(3),
            };
            let (page, next) =
                paginate_desc(rows.clone(), &q, 3, 100, |r| r.ts, |r| r.id.as_str()).unwrap();
            seen.extend(page.into_iter().map(|r| r.id));
            match next {
                Some(c) => cursor = Some(c),
                None => break,
            }
        }
        assert_eq!(seen.len(), 7);
        let unique: std::collections::HashSet<_> = seen.iter().collect();
        assert_eq!(unique.len(), 7);
    }
}
