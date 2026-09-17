use crate::butler::{Host, Result};
use reqwest::Url;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct Owed {
    pub count: u64,
    pub counterpart: String,
}
#[derive(Debug, Deserialize)]
pub struct Row {
    pub record: String,
    pub owed: Option<Owed>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub count: Option<u64>,
    pub first: Option<Url>,
    pub tooltip: String,
    pub status: String,
    pub records: Vec<String>,
}
pub fn sentence(count: Option<u64>) -> String {
    match count {
        Some(0) => "Nothing waiting on you".into(),
        Some(n) => format!("{n} waiting on you"),
        None => "Colophon isn't reachable".into(),
    }
}
/// The record's own root, `/<record>/`: where its endpoints (`events`, ...) live.
fn record_root(host: &Host, record: &str) -> Result<Url> {
    if record.is_empty()
        || record
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == ".." || s.contains('\\'))
    {
        return Err("invalid record name".into());
    }
    let mut url = host.origin.clone();
    {
        let mut segments = url.path_segments_mut().map_err(|_| "invalid origin")?;
        segments.clear();
        for s in record.split('/') {
            segments.push(s);
        }
        segments.push("");
    }
    Ok(url)
}
/// The page a person opens: the reading page (the quiet shell), as the front door opens it.
pub fn record_url(host: &Host, record: &str) -> Result<Url> {
    let mut url = record_root(host, record)?;
    url.path_segments_mut()
        .map_err(|_| "invalid origin")?
        .pop_if_empty()
        .push("zoom")
        .push("");
    if let Some(seat) = &host.identity.seat {
        url.query_pairs_mut().append_pair("as", seat);
    }
    Ok(url)
}
pub fn events_url(host: &Host, record: &str) -> Result<Url> {
    // Observe, never claim the webview's seat: no `?as=`.
    let mut url = record_root(host, record)?;
    url.path_segments_mut()
        .map_err(|_| "invalid origin")?
        .pop_if_empty()
        .push("events");
    Ok(url)
}
impl Reading {
    pub fn failed(host: Option<&Host>) -> Self {
        Self {
            count: None,
            first: None,
            tooltip: sentence(None),
            status: host
                .and_then(|h| h.identity.version.as_ref())
                .map(|v| format!("zettel {v} · not running"))
                .unwrap_or("not running".into()),
            records: vec![],
        }
    }
    pub fn unseated(host: &Host) -> Self {
        Self {
            tooltip: "No seat chosen".into(),
            status: status(host),
            ..Self::failed(Some(host))
        }
    }
    pub fn from_wire(host: &Host, raw: serde_json::Value) -> Result<Self> {
        let states = raw
            .get("states")
            .and_then(|v| v.as_array())
            .ok_or("no states array")?;
        let mut count = 0u64;
        let mut first = None;
        let mut records = vec![];
        for raw in states {
            if raw.get("owed").is_none() {
                return Err("host lacks the owed fence grant".into());
            }
            let row: Row = serde_json::from_value(raw.clone()).map_err(|e| e.to_string())?;
            let url = record_url(host, &row.record)?;
            if let Some(owed) = row.owed {
                if owed.count == 0 || owed.counterpart.is_empty() {
                    return Err("invalid owed reading".into());
                }
                count = count.checked_add(owed.count).ok_or("owed count overflow")?;
                if first.is_none() {
                    first = Some(url);
                }
            }
            records.push(row.record);
        }
        Ok(Self {
            count: Some(count),
            first,
            tooltip: sentence(Some(count)),
            status: status(host),
            records,
        })
    }
}
fn status(host: &Host) -> String {
    host.identity
        .version
        .as_ref()
        .map(|v| format!("zettel {v} · serving"))
        .unwrap_or("serving".into())
}

pub enum Navigation {
    Invitation,
    Internal,
    External,
    Deny,
}
pub fn navigation(origin: &Url, url: &Url) -> Navigation {
    if url.scheme() == "colophon" {
        Navigation::Invitation
    } else if url.origin() == origin.origin() {
        Navigation::Internal
    } else if matches!(url.scheme(), "http" | "https") {
        Navigation::External
    } else {
        Navigation::Deny
    }
}
