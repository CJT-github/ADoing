//! Extractive, local history compaction. Originals and material payloads remain untouched.
use crate::{field, V};
use serde_json::json;

fn shorten(s: &str, budget: usize) -> String {
    let count = s.chars().count();
    if count <= budget {
        return s.to_owned();
    }
    let front = budget * 2 / 3;
    let mut out = s.chars().take(front).collect::<String>();
    out.push_str(" […] ");
    out.extend(s.chars().skip(count - (budget - front)));
    out
}
/// Context policy for one call: the connection's window and the shared compression rule.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Policy {
    pub window: u64,
    pub compress: bool,
    pub ratio: u64,
}
pub const DEFAULT_WINDOW: u64 = 256_000;
pub const DEFAULT_RATIO: u64 = 80;
impl Default for Policy {
    fn default() -> Self {
        Self {
            window: DEFAULT_WINDOW,
            compress: true,
            ratio: DEFAULT_RATIO,
        }
    }
}
/// Windows known for common model IDs, used when a connection is set to "auto".
pub fn known_window(model: &str) -> Option<u64> {
    let m = model.to_lowercase();
    let table: [(&str, u64); 9] = [
        ("gpt-4.1", 1_047_576),
        ("gpt-5", 400_000),
        ("gpt-4o", 128_000),
        ("o3", 200_000),
        ("o4", 200_000),
        ("claude", 200_000),
        ("gemini-2.5", 1_048_576),
        ("deepseek", 128_000),
        ("qwen", 128_000),
    ];
    table.iter().find(|(k, _)| m.contains(k)).map(|(_, w)| *w)
}
/// The window a connection uses and where the value comes from.
pub fn window(settings: &V, profile: &V) -> (u64, &'static str) {
    if let Some(w) = profile["window"].as_u64().filter(|w| *w > 0) {
        return (w, "connection");
    }
    if let Some(w) = known_window(field(profile, "model")) {
        return (w, "catalog");
    }
    (
        settings["context"]["window"]
            .as_u64()
            .unwrap_or(DEFAULT_WINDOW),
        "default",
    )
}
pub fn policy(settings: &V, profile: &V) -> Policy {
    let c = &settings["context"];
    Policy {
        window: window(settings, profile).0,
        compress: c["compress"].as_bool().unwrap_or(true),
        ratio: c["ratio"].as_u64().unwrap_or(DEFAULT_RATIO).clamp(1, 99),
    }
}
/// Conservative token estimate: ASCII at about four characters per token, others one each.
pub fn tokens(text: &str) -> u64 {
    let (ascii, other) = text.chars().fold((0u64, 0u64), |(a, o), c| {
        if c.is_ascii() {
            (a + 1, o)
        } else {
            (a, o + 1)
        }
    });
    ascii.div_ceil(4) + other
}
/// Compacts earlier history once the conversation reaches the policy's share of the window.
/// With compression off, running out of space is reported instead.
pub fn prepare_with(t: &mut V, policy: Policy) -> anyhow::Result<Option<V>> {
    let Some(rows) = t["chat"].as_array() else {
        return Ok(None);
    };
    let count = rows.len();
    let total: u64 = rows.iter().map(|m| tokens(field(m, "body"))).sum();
    let limit = policy.window * policy.ratio / 100;
    if !policy.compress {
        anyhow::ensure!(
            total <= policy.window * 9 / 10,
            "上下文空间不足（约 {total} / {} tokens），自动压缩已关闭。请开启自动压缩或减少历史",
            policy.window
        );
        t["historyDigest"] = V::Null;
        return Ok(None);
    }
    if total <= limit {
        t["historyDigest"] = V::Null;
        return Ok(None);
    }
    let latest = t["batch"].as_u64().unwrap_or_default() as usize;
    // Recent messages keep at most half of the trigger budget; the rest is summarised.
    let mut budget = limit / 2;
    let mut split = count;
    for (i, m) in rows.iter().enumerate().rev() {
        let size = tokens(field(m, "body"));
        if size > budget && count - i > latest.max(1) {
            break;
        }
        budget = budget.saturating_sub(size);
        split = i;
    }
    if split == 0 {
        t["historyDigest"] = V::Null;
        return Ok(None);
    }
    if t["historyDigest"]["covered"] == split {
        return Ok(None);
    }
    let mut scored = Vec::new();
    for (i, m) in rows[..split].iter().enumerate() {
        let body = field(m, "body");
        if body.is_empty() {
            continue;
        }
        let authored = field(m, "by") == "我";
        let directive = [
            "必须", "禁止", "不要", "决定", "要求", "保留", "验收", "must", "never", "require",
            "decision",
        ]
        .iter()
        .any(|s| body.to_lowercase().contains(s));
        let mut score = if authored { 30 } else { 0 };
        if directive {
            score += 60
        }
        if i == 0 || m["scope"] == true || m["task"].is_string() {
            score += 70
        }
        let extract = shorten(body, if authored { 600 } else { 300 });
        scored.push((
            score,
            i,
            format!("#{} {} · {}", i + 1, field(m, "by"), extract),
        ));
    }
    scored.sort_unstable_by_key(|(score, i, _)| std::cmp::Reverse((*score, *i)));
    let mut chosen = vec![];
    let mut remaining = 12000;
    for (_, i, text) in scored {
        let size = text.chars().count() + 1;
        if size <= remaining {
            chosen.push((i, text));
            remaining -= size;
        }
        if remaining < 20 {
            break;
        }
    }
    chosen.sort_unstable_by_key(|r| r.0);
    let stats = json!({"at":crate::now(),"covered":split,"kept":chosen.len(),"recent":count-split,"chars":12000-remaining,
        "window":policy.window,"ratio":policy.ratio,"estimated":total});
    let mut digest = stats.clone();
    digest["body"] = json!(chosen
        .into_iter()
        .map(|(_, text)| text)
        .collect::<Vec<_>>()
        .join("\n"));
    t["historyDigest"] = digest;
    Ok(Some(stats))
}
