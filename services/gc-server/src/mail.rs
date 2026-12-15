//! Outgoing email (password resets, @mention notifications, invitations),
//! over SMTP or Resend's HTTP API.
//!
//! Optional: with neither `GC_SMTP_URL` nor `GC_RESEND_API_KEY` nothing is
//! sent. Sending happens in the background so a slow or failing mail service
//! never delays a request. Tests can capture messages instead (see
//! [`Mailer::start_capture`]).

use lettre::message::header::ContentType;
use lettre::message::Mailbox;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use serde_json::json;
use std::sync::Mutex;
use std::time::Duration;

/// Resend's endpoint for sending one message.
pub const RESEND_URL: &str = "https://api.resend.com/emails";

#[derive(Debug, Clone)]
pub struct OutgoingMail {
    pub to: String,
    pub subject: String,
    pub body: String,
}

/// The server's email settings, as [`Mailer::new`] reads them.
#[derive(Debug, Default, Clone, Copy)]
pub struct MailConfig<'a> {
    pub smtp_url: Option<&'a str>,
    pub resend_api_key: Option<&'a str>,
    /// `GC_MAIL_FROM`, or its older name `GC_SMTP_FROM`.
    pub from: Option<&'a str>,
}

/// Resend over HTTPS. Chosen over Resend's SMTP relay because its errors come
/// back as sentences ("the domain is not verified") that land in the log as is.
#[derive(Clone)]
struct Resend {
    client: reqwest::Client,
    url: String,
    key: String,
    from: String,
}

impl Resend {
    fn new(url: &str, key: &str, from: &Mailbox) -> Result<Self, String> {
        crate::init_tls();
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            // Resend refuses requests without one.
            .user_agent(concat!("graphicad-server/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("cannot set up the Resend client: {e}"))?;
        Ok(Self {
            client,
            url: url.to_string(),
            key: key.to_string(),
            from: from.to_string(),
        })
    }

    /// Sends one plain-text message; the message id, or why Resend refused it.
    async fn deliver(&self, to: &str, subject: &str, text: &str) -> Result<String, String> {
        let r = self
            .client
            .post(&self.url)
            .bearer_auth(&self.key)
            .json(&json!({ "from": self.from, "to": [to], "subject": subject, "text": text }))
            .send()
            .await
            .map_err(|e| format!("cannot reach Resend: {e}"))?;
        let status = r.status();
        let body: serde_json::Value = r.json().await.unwrap_or(serde_json::Value::Null);
        if status.is_success() {
            return Ok(body
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string());
        }
        let why = body
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("no reason given");
        Err(format!("Resend answered {status}: {why}"))
    }
}

enum Transport {
    Smtp(AsyncSmtpTransport<Tokio1Executor>, Mailbox),
    Resend(Resend),
}

pub struct Mailer {
    transport: Option<Transport>,
    outbox: Mutex<Option<Vec<OutgoingMail>>>,
}

/// A setting that is present and not blank (compose files pass unset variables as "").
fn given(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty())
}

impl Mailer {
    pub fn disabled() -> Self {
        Self {
            transport: None,
            outbox: Mutex::new(None),
        }
    }

    /// Configure from `GC_SMTP_URL` or `GC_RESEND_API_KEY`, and `GC_MAIL_FROM`.
    pub fn new(c: &MailConfig<'_>) -> Result<Self, String> {
        let (smtp, resend) = (given(c.smtp_url), given(c.resend_api_key));
        if smtp.is_some() && resend.is_some() {
            return Err("set GC_SMTP_URL or GC_RESEND_API_KEY, not both".into());
        }
        if smtp.is_none() && resend.is_none() {
            return Ok(Self::disabled());
        }
        let from: Mailbox = given(c.from)
            .ok_or("GC_MAIL_FROM is required to send email, e.g. `Thrivima <noreply@example.com>`")?
            .parse()
            .map_err(|e| format!("invalid GC_MAIL_FROM: {e}"))?;
        let transport = if let Some(url) = smtp {
            let t = AsyncSmtpTransport::<Tokio1Executor>::from_url(url)
                .map_err(|e| format!("invalid GC_SMTP_URL: {e}"))?
                .build();
            Transport::Smtp(t, from)
        } else {
            let key = resend.unwrap_or_default();
            if !key.starts_with("re_") {
                tracing::warn!(
                    "GC_RESEND_API_KEY does not start with re_: check it is a Resend API key"
                );
            }
            Transport::Resend(Resend::new(RESEND_URL, key, &from)?)
        };
        Ok(Self {
            transport: Some(transport),
            outbox: Mutex::new(None),
        })
    }

    fn outbox(&self) -> std::sync::MutexGuard<'_, Option<Vec<OutgoingMail>>> {
        self.outbox.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Is any delivery (a mail service, or capture in tests) active?
    pub fn enabled(&self) -> bool {
        self.transport.is_some() || self.outbox().is_some()
    }

    /// Does mail leave this server (SMTP or Resend)?
    pub fn delivers(&self) -> bool {
        self.transport.is_some()
    }

    /// How mail goes out, for the startup log.
    pub fn describe(&self) -> String {
        match &self.transport {
            Some(Transport::Smtp(_, from)) => format!("SMTP, from {from}"),
            Some(Transport::Resend(r)) => format!("Resend, from {}", r.from),
            None => "off (no GC_SMTP_URL or GC_RESEND_API_KEY): password reset links are written to this log".into(),
        }
    }

    /// Record every message from now on (tests).
    pub fn start_capture(&self) {
        let mut o = self.outbox();
        if o.is_none() {
            *o = Some(Vec::new());
        }
    }

    /// Captured messages so far (drained).
    pub fn take_captured(&self) -> Vec<OutgoingMail> {
        self.outbox()
            .as_mut()
            .map(std::mem::take)
            .unwrap_or_default()
    }

    /// Queue a plain-text message. Failures are logged, never returned.
    pub fn send(&self, to: &str, subject: &str, body: &str) {
        if let Some(o) = self.outbox().as_mut() {
            o.push(OutgoingMail {
                to: to.into(),
                subject: subject.into(),
                body: body.into(),
            });
        }
        let Some(transport) = &self.transport else {
            return;
        };
        let to_box: Mailbox = match to.parse() {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!(%to, error = %e, "not sending mail to an invalid address");
                return;
            }
        };
        match transport {
            Transport::Smtp(t, from) => {
                let msg = match Message::builder()
                    .from(from.clone())
                    .to(to_box)
                    .subject(subject)
                    .header(ContentType::TEXT_PLAIN)
                    .body(body.to_string())
                {
                    Ok(m) => m,
                    Err(e) => {
                        tracing::warn!(error = %e, "cannot build mail");
                        return;
                    }
                };
                let t = t.clone();
                let to = to.to_string();
                tokio::spawn(async move {
                    match t.send(msg).await {
                        Ok(_) => tracing::debug!(%to, "mail sent"),
                        Err(e) => tracing::warn!(%to, error = %e, "mail delivery failed"),
                    }
                });
            }
            Transport::Resend(r) => {
                let (r, to, subject, body) = (
                    r.clone(),
                    to.to_string(),
                    subject.to_string(),
                    body.to_string(),
                );
                tokio::spawn(async move {
                    match r.deliver(&to, &subject, &body).await {
                        Ok(id) => tracing::debug!(%to, %id, "mail sent"),
                        Err(e) => tracing::warn!(%to, error = %e, "mail delivery failed"),
                    }
                });
            }
        }
    }

    /// A mailer that sends through a Resend-compatible endpoint at `url` (tests).
    #[cfg(test)]
    fn resend_at(url: &str, key: &str, from: &str) -> Self {
        let from: Mailbox = from.parse().expect("test sender");
        Self {
            transport: Some(Transport::Resend(
                Resend::new(url, key, &from).expect("client"),
            )),
            outbox: Mutex::new(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderMap, StatusCode};
    use axum::{routing::post, Json, Router};
    use tokio::sync::mpsc;

    type Seen = (Option<String>, serde_json::Value);

    /// A stand-in for Resend: answers every send with `status` and `answer`, and reports what it was sent.
    async fn fake_resend(
        status: u16,
        answer: serde_json::Value,
    ) -> (String, mpsc::UnboundedReceiver<Seen>) {
        let (tx, rx) = mpsc::unbounded_channel::<Seen>();
        let app = Router::new().route(
            "/emails",
            post(
                move |headers: HeaderMap, Json(body): Json<serde_json::Value>| {
                    let (tx, answer) = (tx.clone(), answer.clone());
                    async move {
                        let auth = headers
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .map(String::from);
                        let _ = tx.send((auth, body));
                        (StatusCode::from_u16(status).expect("status"), Json(answer))
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}/emails"), rx)
    }

    #[test]
    fn settings_choose_the_transport() {
        let off = Mailer::new(&MailConfig {
            from: Some("A <a@example.com>"),
            ..Default::default()
        })
        .expect("off");
        assert!(!off.delivers());
        assert!(off.describe().starts_with("off"));
        // Compose files pass unset variables as empty strings.
        let blank = Mailer::new(&MailConfig {
            smtp_url: Some(" "),
            resend_api_key: Some(""),
            from: None,
        })
        .expect("blank");
        assert!(!blank.delivers());

        let both = Mailer::new(&MailConfig {
            smtp_url: Some("smtp://localhost:25"),
            resend_api_key: Some("re_x"),
            from: Some("a@example.com"),
        });
        assert!(both.err().expect("refused").contains("not both"));
        let no_sender = Mailer::new(&MailConfig {
            resend_api_key: Some("re_x"),
            ..Default::default()
        });
        assert!(no_sender.err().expect("refused").contains("GC_MAIL_FROM"));
        let bad_sender = Mailer::new(&MailConfig {
            resend_api_key: Some("re_x"),
            from: Some("not an address"),
            ..Default::default()
        });
        assert!(bad_sender
            .err()
            .expect("refused")
            .contains("invalid GC_MAIL_FROM"));
    }

    #[tokio::test]
    async fn resend_is_chosen_by_its_key_and_names_the_sender() {
        let m = Mailer::new(&MailConfig {
            resend_api_key: Some("re_test"),
            from: Some("Thrivima <noreply@example.com>"),
            ..Default::default()
        })
        .expect("resend");
        assert!(m.delivers() && m.enabled());
        assert_eq!(m.describe(), "Resend, from Thrivima <noreply@example.com>");
    }

    #[tokio::test]
    async fn resend_gets_the_key_the_sender_and_the_message() {
        let (url, mut seen) = fake_resend(200, json!({ "id": "msg_1" })).await;
        let m = Mailer::resend_at(&url, "re_test", "Thrivima <noreply@example.com>");
        m.send(
            "user@example.com",
            "Reset your Thrivima password",
            "Open this link",
        );
        let (auth, body) = tokio::time::timeout(Duration::from_secs(10), seen.recv())
            .await
            .expect("sent in time")
            .expect("sent");
        assert_eq!(auth.as_deref(), Some("Bearer re_test"));
        assert_eq!(body["from"], "Thrivima <noreply@example.com>");
        assert_eq!(body["to"], json!(["user@example.com"]));
        assert_eq!(body["subject"], "Reset your Thrivima password");
        assert_eq!(body["text"], "Open this link");
    }

    #[tokio::test]
    async fn resend_refusals_carry_its_reason() {
        let (url, _seen) = fake_resend(403, json!({ "statusCode": 403, "name": "validation_error", "message": "The example.com domain is not verified." })).await;
        let from: Mailbox = "noreply@example.com".parse().expect("sender");
        let r = Resend::new(&url, "re_test", &from).expect("client");
        let err = r
            .deliver("user@example.com", "s", "t")
            .await
            .expect_err("refused");
        assert!(
            err.contains("403") && err.contains("domain is not verified"),
            "{err}"
        );

        let (ok_url, _ok) = fake_resend(200, json!({ "id": "msg_2" })).await;
        let ok = Resend::new(&ok_url, "re_test", &from).expect("client");
        assert_eq!(
            ok.deliver("user@example.com", "s", "t")
                .await
                .expect("sent"),
            "msg_2"
        );
    }

    #[test]
    fn an_invalid_recipient_is_not_sent() {
        // No runtime here: a send that got past the address check would panic in tokio::spawn.
        let m = Mailer::resend_at(
            "http://127.0.0.1:9/emails",
            "re_test",
            "noreply@example.com",
        );
        m.send("not an address", "s", "t");
    }
}
