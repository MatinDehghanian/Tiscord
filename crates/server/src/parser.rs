//! DFA Mention & Reference Lexer (`revolt-parser` pattern adapted for Tiscord under AGPL-3.0).
//! Uses `logos` DFA tokenization + code-span callbacks so mentions inside inline code (`` `...` ``,
//! `` ``...`` ``), fenced codeblocks (```` ```...``` ````), email addresses, or `\`-escaped tokens
//! are never misclassified as mentions.

use std::collections::HashSet;

use logos::{Lexer, Logos};

use crate::{AppState, error::ApiResult};

fn skip_fenced_code<'a>(lex: &mut Lexer<'a, Token<'a>>) {
    if let Some(end) = lex.remainder().find("```") {
        lex.bump(end + 3);
    }
}

fn skip_double_inline_code<'a>(lex: &mut Lexer<'a, Token<'a>>) {
    let rem = lex.remainder();
    if let Some(end) = rem.find("``")
        && !rem[..end].contains("\n\n")
    {
        lex.bump(end + 2);
    }
}

fn skip_single_inline_code<'a>(lex: &mut Lexer<'a, Token<'a>>) {
    let rem = lex.remainder();
    if let Some(end) = rem.find('`')
        && !rem[..end].contains('\n')
    {
        lex.bump(end + 1);
    }
}

#[derive(Logos, Debug, PartialEq, Eq)]
enum Token<'a> {
    #[regex(r"\\.", priority = 30)]
    Escaped,

    #[token("```", skip_fenced_code, priority = 26)]
    CodeFence,

    #[token("``", skip_double_inline_code, priority = 25)]
    DoubleCode,

    #[token("`", skip_single_inline_code, priority = 24)]
    SingleCode,

    #[token("@everyone", priority = 20)]
    Everyone,

    #[token("@here", priority = 20)]
    Here,

    #[regex(r"<@&[0-9a-zA-Z_-]+>", priority = 19)]
    RoleRef(&'a str),

    #[regex(r"<@!?[0-9a-zA-Z_-]+>", priority = 18)]
    UserRef(&'a str),

    #[regex(r"<#[0-9a-zA-Z_-]+>", priority = 18)]
    ChannelRef(&'a str),

    #[regex(r"@[a-zA-Z0-9_.-]+", priority = 10)]
    UsernameRef(&'a str),

    #[regex(r"[^\\`<@]+", priority = 1)]
    PlainText,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedMentions {
    pub everyone: bool,
    pub here: bool,
    pub user_ids: Vec<String>,
    pub usernames: Vec<String>,
    pub role_ids: Vec<String>,
    pub channel_ids: Vec<String>,
}

impl ParsedMentions {
    #[inline]
    pub fn mentions_everyone_or_here(&self) -> bool {
        self.everyone || self.here
    }
}

fn preceded_by_word_char(src: &str, byte_idx: usize) -> bool {
    if byte_idx == 0 {
        return false;
    }
    src[..byte_idx]
        .chars()
        .next_back()
        .is_some_and(|c| c.is_alphanumeric() || c == '_')
}

pub fn parse_mentions(content: &str) -> ParsedMentions {
    let mut out = ParsedMentions::default();
    let mut seen_uids = HashSet::new();
    let mut seen_names = HashSet::new();
    let mut seen_roles = HashSet::new();
    let mut seen_chans = HashSet::new();

    let mut lex = Token::lexer(content);
    while let Some(tok) = lex.next() {
        let span = lex.span();
        match tok {
            Ok(Token::Everyone) => {
                if !preceded_by_word_char(content, span.start) {
                    out.everyone = true;
                }
            }
            Ok(Token::Here) => {
                if !preceded_by_word_char(content, span.start) {
                    out.here = true;
                }
            }
            Ok(Token::UserRef(s)) => {
                let inner = s
                    .trim_start_matches("<@!")
                    .trim_start_matches("<@")
                    .trim_end_matches('>');
                if (4..=64).contains(&inner.len()) && seen_uids.insert(inner.to_string()) {
                    out.user_ids.push(inner.to_string());
                }
            }
            Ok(Token::RoleRef(s)) => {
                let inner = s.trim_start_matches("<@&").trim_end_matches('>');
                if (4..=64).contains(&inner.len()) && seen_roles.insert(inner.to_string()) {
                    out.role_ids.push(inner.to_string());
                }
            }
            Ok(Token::ChannelRef(s)) => {
                let inner = s.trim_start_matches("<#").trim_end_matches('>');
                if (4..=64).contains(&inner.len()) && seen_chans.insert(inner.to_string()) {
                    out.channel_ids.push(inner.to_string());
                }
            }
            Ok(Token::UsernameRef(s)) => {
                if !preceded_by_word_char(content, span.start) {
                    let name = s
                        .trim_start_matches('@')
                        .trim_end_matches(['.', ',', ':', ';', '!', '?'])
                        .to_ascii_lowercase();
                    if (2..=32).contains(&name.len())
                        && name != "everyone"
                        && name != "here"
                        && seen_names.insert(name.clone())
                    {
                        out.usernames.push(name);
                    }
                }
            }
            Ok(
                Token::Escaped
                | Token::CodeFence
                | Token::DoubleCode
                | Token::SingleCode
                | Token::PlainText,
            )
            | Err(()) => {}
        }
    }
    out
}

#[derive(Debug, Clone, Default)]
pub struct ResolvedGuildMentions {
    pub mentions_everyone: bool,
    pub mentioned_user_ids: Vec<String>,
}

/// Resolve DFA-parsed `@username`, `<@user_id>`, and `<@&role_id>` mentions against `guild_id` members.
pub async fn resolve_guild_mentions(
    s: &AppState,
    guild_id: &str,
    content: &str,
) -> ApiResult<ResolvedGuildMentions> {
    let parsed = parse_mentions(content);
    let mut user_set: HashSet<String> = HashSet::new();

    if !parsed.user_ids.is_empty() {
        let mut qb: sqlx::QueryBuilder<sqlx::Sqlite> =
            sqlx::QueryBuilder::new("SELECT user_id FROM guild_members WHERE guild_id = ");
        qb.push_bind(guild_id);
        qb.push(" AND user_id IN (");
        let mut sep = qb.separated(", ");
        for uid in &parsed.user_ids {
            sep.push_bind(uid);
        }
        sep.push_unseparated(")");
        let rows: Vec<(String,)> = qb.build_query_as().fetch_all(&s.db).await?;
        for (uid,) in rows {
            user_set.insert(uid);
        }
    }

    if !parsed.usernames.is_empty() {
        let mut qb: sqlx::QueryBuilder<sqlx::Sqlite> = sqlx::QueryBuilder::new(
            "SELECT u.id FROM users u JOIN guild_members gm ON gm.user_id = u.id WHERE gm.guild_id = ",
        );
        qb.push_bind(guild_id);
        qb.push(" AND LOWER(u.username) IN (");
        let mut sep = qb.separated(", ");
        for uname in &parsed.usernames {
            sep.push_bind(uname);
        }
        sep.push_unseparated(")");
        let rows: Vec<(String,)> = qb.build_query_as().fetch_all(&s.db).await?;
        for (uid,) in rows {
            user_set.insert(uid);
        }
    }

    if !parsed.role_ids.is_empty() {
        let mut qb: sqlx::QueryBuilder<sqlx::Sqlite> =
            sqlx::QueryBuilder::new("SELECT DISTINCT user_id FROM member_roles WHERE guild_id = ");
        qb.push_bind(guild_id);
        qb.push(" AND role_id IN (");
        let mut sep = qb.separated(", ");
        for rid in &parsed.role_ids {
            sep.push_bind(rid);
        }
        sep.push_unseparated(")");
        let rows: Vec<(String,)> = qb.build_query_as().fetch_all(&s.db).await?;
        for (uid,) in rows {
            user_set.insert(uid);
        }
    }

    let mut mentioned_user_ids: Vec<String> = user_set.into_iter().collect();
    mentioned_user_ids.sort();
    Ok(ResolvedGuildMentions {
        mentions_everyone: parsed.mentions_everyone_or_here(),
        mentioned_user_ids,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_codeblocks_inline_code_escapes_and_emails() {
        let msg = "Hi @Alice and <@user-42>, check `@everyone` and ``@here <@ignored>`` \
                   plus ```rust\nlet x = \"@everyone @bob\";\n``` and \\@everyone and support@tiscord.org \
                   in <#chan-1> for <@&role-9>!";
        let p = parse_mentions(msg);
        assert!(
            !p.everyone,
            "escaped and codeblock @everyone must be ignored"
        );
        assert!(!p.here, "double-backtick @here must be ignored");
        assert_eq!(p.usernames, vec!["alice"]);
        assert_eq!(p.user_ids, vec!["user-42"]);
        assert_eq!(p.channel_ids, vec!["chan-1"]);
        assert_eq!(p.role_ids, vec!["role-9"]);
    }

    #[test]
    fn detects_real_everyone_and_unclosed_backtick_gracefully() {
        let p = parse_mentions("Heads up @everyone — unclosed `backtick still sees @Bob!");
        assert!(p.everyone);
        assert_eq!(p.usernames, vec!["bob"]);
    }
}
