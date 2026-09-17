//! Invitation secrets stay in Rust memory and the loopback join body, never in a webview URL.
use crate::butler::{client, Host, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Clone, Deserialize)]
pub struct Invitation {
    pub v: u8,
    pub seat: String,
    #[serde(rename = "recordId")]
    pub record_id: String,
    relay: String,
    secret: String,
    pub title: String,
    inviter: String,
    regime: String,
    #[serde(skip)]
    blob: String,
}
impl Invitation {
    pub fn parse(url: &Url) -> Result<Self> {
        let invalid = || "This invitation is invalid. Ask for a new invitation.".to_string();
        if url.scheme() != "colophon" || url.host_str() != Some("join") || !url.username().is_empty()
            || url.password().is_some() || url.port().is_some() || !matches!(url.path(), "" | "/") || url.query().is_some() {
            return Err(invalid());
        }
        let blob = url.fragment().filter(|b| b.len() <= 16384).ok_or_else(invalid)?;
        let bytes = URL_SAFE_NO_PAD.decode(blob).map_err(|_| invalid())?;
        let mut invitation: Self = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        let token = |s: &str| s.len() == 43 && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_');
        let person = |s: &str| !s.is_empty() && s.len() <= 64 && s.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-') && !s.starts_with('-') && !s.ends_with('-');
        let relay = Url::parse(&invitation.relay).map_err(|_| invalid())?;
        if invitation.v != 1 || !person(&invitation.seat) || !person(&invitation.inviter)
            || !token(&invitation.record_id) || !token(&invitation.secret)
            || invitation.title.is_empty() || invitation.title.len() > 1000 || invitation.title.chars().any(char::is_control)
            || !matches!(invitation.regime.as_str(), "sealed" | "clear")
            || !(relay.scheme() == "https" || (relay.scheme() == "http" && matches!(relay.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))))
            || !relay.username().is_empty() || relay.password().is_some() || relay.path() != "/" || relay.query().is_some() || relay.fragment().is_some() {
            return Err(invalid());
        }
        invitation.blob = blob.to_owned();
        Ok(invitation)
    }

    pub fn sentence(&self) -> String {
        let reading = if self.regime == "sealed" { "It is sealed: only its members can read it." } else { "It is shared in clear text." };
        format!("{} invited you to this document. {reading} You will write here as {}.", self.inviter, self.seat)
    }

    pub async fn join(&self, host: &Host) -> Result<Url> {
        let receipt = self.request(host, "join", json!({ "blob": self.blob })).await?;
        let name = receipt["name"].as_str().ok_or("The invitation did not return a record.")?;
        let mut target = crate::tray::record_url(host, name)?;
        target.set_query(None);
        target.query_pairs_mut().append_pair("as", &self.seat);
        // A sealed copy cannot be read until the inviter countersigns the fresh local key.
        let deadline = tokio::time::Instant::now() + Duration::from_secs(45);
        loop {
            let people = self.request(host, "people", json!({ "record": name, "seat": self.seat })).await?;
            let state = people["people"].as_array().and_then(|rows| rows.iter().find(|row| row["seat"] == self.seat)).and_then(|row| row["state"].as_str());
            match state {
                Some("joined") => return if self.already_joined(host).await? { Ok(target) }
                    else { Err(format!("{} has already joined on another Mac. Ask for an invitation under a different name.", self.seat)) },
                Some("revoked") => return Err(format!("{} was revoked from this record; a revoked name cannot be invited again.", self.seat)),
                _ if tokio::time::Instant::now() >= deadline => return Err(format!("Your join is pending. {} needs to have Colophon running to admit you. Open this invitation again when they are online.", self.inviter)),
                _ => tokio::time::sleep(Duration::from_millis(500)).await,
            }
        }
    }

    pub async fn already_joined(&self, host: &Host) -> Result<bool> {
        Ok(self.request(host, "find", json!({ "recordId": self.record_id, "seat": self.seat })).await?["found"] == true)
    }

    async fn request(&self, host: &Host, action: &str, body: Value) -> Result<Value> {
        let url = host.origin.join(&format!("/.well-known/zettel/invitations/{action}")).map_err(|_| "The local host address is invalid.")?;
        let response = client().post(url).json(&body).timeout(Duration::from_secs(60)).send().await
            .map_err(|_| "Colophon could not reach its local host. Open the invitation again to retry.")?;
        let ok = response.status().is_success();
        let value: Value = response.json().await.map_err(|_| "The local host returned an unreadable invitation response.")?;
        if !ok {
            return Err(value["error"].as_str().unwrap_or("The invitation was refused.")
                .replace(&self.blob, "[invitation]").replace(&self.secret, "[secret]"));
        }
        Ok(value)
    }
}

pub fn confirm(invitation: &Invitation) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSAlert;
    use objc2_foundation::NSString;
    let alert = NSAlert::new(MainThreadMarker::new().expect("invitation on main thread"));
    alert.setMessageText(&NSString::from_str(&invitation.title));
    alert.setInformativeText(&NSString::from_str(&invitation.sentence()));
    alert.addButtonWithTitle(&NSString::from_str(&format!("Open as {}", invitation.seat)));
    alert.addButtonWithTitle(&NSString::from_str("Not me"));
    alert.runModal() == 1000
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link() -> Url {
        let body = json!({"v":1,"seat":"nik","recordId":"r".repeat(43),"relay":"https://relay.colophon.news","secret":"s".repeat(43),"title":"Shared notes","inviter":"julian","regime":"sealed"});
        Url::parse(&format!("colophon://join#{}", URL_SAFE_NO_PAD.encode(body.to_string()))).unwrap()
    }

    #[test]
    fn links_are_native_and_invalid_secrets_never_enter_refusals() {
        let url = link();
        let invitation = Invitation::parse(&url).unwrap();
        assert_eq!(invitation.seat, "nik");
        assert!(invitation.sentence().contains("julian invited you"));
        assert!(!invitation.sentence().contains(&invitation.secret));
        for raw in ["colophon://join#PRIVATE_SENTINEL", "colophon://join?secret=PRIVATE_SENTINEL", "https://example.com/#PRIVATE_SENTINEL", "colophon://other#PRIVATE_SENTINEL"] {
            let error = match Invitation::parse(&Url::parse(raw).unwrap()) { Err(error) => error, Ok(_) => panic!("invalid link accepted") };
            assert!(!error.contains("PRIVATE_SENTINEL"));
        }
        assert!(matches!(crate::tray::navigation(&Url::parse("http://127.0.0.1:9388/").unwrap(), &url), crate::tray::Navigation::Invitation));
    }

    #[test]
    fn hostile_relays_and_names_are_refused_before_joining() {
        let invitation = Invitation::parse(&link()).unwrap();
        let baseline: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(&invitation.blob).unwrap()).unwrap();
        for (field, value) in [("relay", "https://example.com/path"), ("relay", "http://example.com"), ("relay", "https://secret@example.com"), ("seat", "../nik"), ("recordId", "../../other"), ("title", "bad\nlabel")] {
            let mut body = baseline.clone(); body[field] = json!(value);
            let url = Url::parse(&format!("colophon://join#{}", URL_SAFE_NO_PAD.encode(body.to_string()))).unwrap();
            assert!(Invitation::parse(&url).is_err());
        }
    }
    #[tokio::test]
    async fn the_blob_travels_only_in_a_local_body_and_the_page_gets_a_clean_address() {
        use std::{io::{BufRead, BufReader, Read, Write}, net::TcpListener};
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = Url::parse(&format!("http://{}/", socket.local_addr().unwrap())).unwrap();
        let invitation = Invitation::parse(&link()).unwrap();
        let blob = invitation.blob.clone();
        let server = std::thread::spawn(move || {
            for (action, response) in [
                ("find", json!({"found":false})),
                ("join", json!({"name":"shared-notes"})),
                ("people", json!({"people":[{"seat":"nik","state":"joined"}]})),
                ("find", json!({"found":true})),
            ] {
                let (mut stream, _) = socket.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut headers = String::new();
                loop {
                    let mut line = String::new(); reader.read_line(&mut line).unwrap();
                    if line == "\r\n" { break; }
                    headers.push_str(&line);
                }
                assert!(headers.starts_with(&format!("POST /.well-known/zettel/invitations/{action} HTTP/1.1")));
                assert!(!headers.contains(&blob));
                let length = headers.lines().find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length: ").and_then(|n| n.parse::<usize>().ok())).unwrap();
                let mut body = vec![0; length]; reader.read_exact(&mut body).unwrap();
                let value: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(value["blob"] == blob, action == "join");
                let text = response.to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", text.len(), text).unwrap();
            }
        });
        let host = Host { origin, identity: serde_json::from_value(json!({"protocol":1,"pid":1,"epoch":"test","roots":[],"documents":[],"unreachableRoots":[]})).unwrap() };
        assert!(!invitation.already_joined(&host).await.unwrap());
        let page = invitation.join(&host).await.unwrap();
        assert_eq!(page.origin(), host.origin.origin());
        assert_eq!(page.path(), "/shared-notes/zoom/");
        assert_eq!(page.query(), Some("as=nik"));
        assert_eq!(page.fragment(), None);
        server.join().unwrap();
    }

}
