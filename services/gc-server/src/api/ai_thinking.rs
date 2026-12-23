//! How hard a model thinks before it answers, in each provider's own words.
//!
//! Reasoning models can think for minutes before their first word, and most
//! think hard unless told otherwise. A request says one [`Effort`]; what goes
//! upstream is what that provider's public API documents (read 2026-12-22):
//!
//! | Host | Field | Off |
//! |---|---|---|
//! | DeepSeek | `reasoning_effort` (low, high, max; medium counts as high) | `thinking: {"type": "disabled"}` |
//! | OpenRouter | `reasoning: {"effort": ...}` | effort `none` |
//! | Gemini | `reasoning_effort` | `none` on 2.5; 3 and 4 always think, so `low` |
//! | Anthropic | `output_config.effort` | most Claude models refuse `thinking: disabled` and always think, so `low` |
//! | OpenAI and compatible | `reasoning_effort` | `none`; GPT-6 refuses it, so `low` |
//!
//! A word nobody knows is dropped rather than refused, and a host that turns
//! the field down is asked once more without it. That host, model and effort
//! are then remembered, so later calls do not pay for the refusal again.

use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Effort {
    Off,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

impl Effort {
    /// `none` and `off` both mean no thinking; anything unknown is no wish at all.
    pub fn parse(s: &str) -> Option<Effort> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "none" | "off" => Effort::Off,
            "low" => Effort::Low,
            "medium" => Effort::Medium,
            "high" => Effort::High,
            "xhigh" => Effort::Xhigh,
            "max" => Effort::Max,
            _ => return None,
        })
    }

    fn name(self) -> &'static str {
        match self {
            Effort::Off => "none",
            Effort::Low => "low",
            Effort::Medium => "medium",
            Effort::High => "high",
            Effort::Xhigh => "xhigh",
            Effort::Max => "max",
        }
    }
}

fn on(url: &reqwest::Url, domain: &str) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// The body field an OpenAI-compatible host takes for `e`, and its value.
pub fn openai_field(url: &reqwest::Url, model: &str, e: Effort) -> (&'static str, Value) {
    let model = model.trim().to_ascii_lowercase();
    if on(url, "deepseek.com") {
        return match e {
            Effort::Off => ("thinking", json!({ "type": "disabled" })),
            _ => ("reasoning_effort", json!(e.name())),
        };
    }
    if on(url, "openrouter.ai") {
        return ("reasoning", json!({ "effort": e.name() }));
    }
    if on(url, "generativelanguage.googleapis.com") {
        let e = match e {
            Effort::Off if !model.contains("gemini-2.5") => Effort::Low,
            // Not every Gemini has a level above high.
            Effort::Xhigh | Effort::Max => Effort::High,
            e => e,
        };
        return ("reasoning_effort", json!(e.name()));
    }
    let e = if e == Effort::Off && model.starts_with("gpt-6") {
        Effort::Low
    } else {
        e
    };
    ("reasoning_effort", json!(e.name()))
}

/// The `output_config.effort` Claude takes for `e`.
pub fn anthropic_effort(e: Effort) -> &'static str {
    match e {
        Effort::Off => "low",
        e => e.name(),
    }
}

/// Whether a host's error is about the field [`openai_field`] added.
/// DeepSeek's complaint about a missing `reasoning_content` is about the
/// messages, and going without the field would not help it.
pub fn is_refusal(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    if m.contains("reasoning_content") {
        return false;
    }
    ["effort", "reasoning", "thinking"]
        .iter()
        .any(|w| m.contains(w))
}

type Refusal = (String, String, Effort);
static REFUSED: LazyLock<Mutex<HashSet<Refusal>>> = LazyLock::new(Default::default);
/// A user picks the host and model of `/ai/chat`, so the memory has an end,
/// and so has a name in it.
const REMEMBERED: usize = 2000;
const LONGEST: usize = 300;

/// The effort to send: none where this host has turned it down for this model.
pub fn wanted(url: &str, model: &str, effort: Option<&str>) -> Option<Effort> {
    let e = effort.and_then(Effort::parse)?;
    let known = REFUSED
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .contains(&(url.to_string(), model.to_string(), e));
    (!known).then_some(e)
}

/// The host answered once the field was gone.
pub fn remember_refusal(url: &str, model: &str, e: Effort) {
    if url.len() > LONGEST || model.len() > LONGEST {
        return;
    }
    let mut seen = REFUSED.lock().unwrap_or_else(|p| p.into_inner());
    if seen.len() >= REMEMBERED {
        seen.clear();
    }
    seen.insert((url.to_string(), model.to_string(), e));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(base: &str, model: &str, e: &str) -> Value {
        let (k, v) = openai_field(
            &reqwest::Url::parse(base).unwrap(),
            model,
            Effort::parse(e).unwrap(),
        );
        json!({ k: v })
    }

    #[test]
    fn each_provider_hears_it_in_its_own_words() {
        let ds = "https://api.deepseek.com";
        assert_eq!(
            field(ds, "deepseek-v4-pro", "low"),
            json!({ "reasoning_effort": "low" })
        );
        assert_eq!(
            field(ds, "deepseek-flash", "none"),
            json!({ "thinking": { "type": "disabled" } })
        );
        let or = "https://openrouter.ai/api/v1";
        assert_eq!(
            field(or, "deepseek/deepseek-v4-pro", "low"),
            json!({ "reasoning": { "effort": "low" } })
        );
        assert_eq!(
            field(or, "x/y", "off"),
            json!({ "reasoning": { "effort": "none" } })
        );
        let g = "https://generativelanguage.googleapis.com/v1beta/openai";
        assert_eq!(
            field(g, "gemini-4-hydrogen", "low"),
            json!({ "reasoning_effort": "low" })
        );
        // Gemini 3 and 4 cannot be told not to think.
        assert_eq!(
            field(g, "gemini-4-hydrogen", "none"),
            json!({ "reasoning_effort": "low" })
        );
        assert_eq!(
            field(g, "gemini-2.5-flash", "none"),
            json!({ "reasoning_effort": "none" })
        );
        assert_eq!(
            field(g, "gemini-4-carbon", "max"),
            json!({ "reasoning_effort": "high" })
        );
        let oa = "https://api.openai.com/v1";
        assert_eq!(
            field(oa, "gpt-5.5", "none"),
            json!({ "reasoning_effort": "none" })
        );
        assert_eq!(
            field(oa, "gpt-6.1-sol", "none"),
            json!({ "reasoning_effort": "low" })
        );
        // A look-alike host is not DeepSeek.
        assert_eq!(
            field("https://notdeepseek.com/v1", "m", "none"),
            json!({ "reasoning_effort": "none" })
        );
        assert_eq!(anthropic_effort(Effort::Off), "low");
        assert_eq!(anthropic_effort(Effort::Xhigh), "xhigh");
    }

    #[test]
    fn an_unknown_word_is_no_wish() {
        for w in ["", "turbo", "auto", "LOWEST"] {
            assert_eq!(Effort::parse(w), None, "{w}");
        }
        assert_eq!(Effort::parse(" High "), Some(Effort::High));
    }

    #[test]
    fn a_refusal_is_told_from_other_errors() {
        for m in [
            "Unrecognized request argument supplied: reasoning_effort",
            "Unsupported parameter: 'reasoning_effort' is not supported with this model.",
            "Thinking level NONE is not supported for this model",
            "Extra inputs are not permitted: reasoning",
        ] {
            assert!(is_refusal(m), "{m}");
        }
        for m in [
            "The `reasoning_content` in the thinking mode must be passed back to the API.",
            "Incorrect API key provided",
            "This model's maximum context length is 65536 tokens",
        ] {
            assert!(!is_refusal(m), "{m}");
        }
    }
}
