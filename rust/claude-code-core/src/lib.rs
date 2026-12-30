#![forbid(unsafe_code)]

//! Pure Rust pieces of the Claude Code wire fingerprint.
//!
//! The OpenCode server plugin still owns HTTP, OAuth, JSON and stream handling.
//! This crate keeps deterministic protocol policy independent of that JavaScript
//! adapter until OpenCode exposes a supported native plugin ABI.

const P1: u64 = 0x9e3779b185ebca87;
const P2: u64 = 0xc2b2ae3d27d4eb4f;
const P3: u64 = 0x165667b19e3779f9;
const P4: u64 = 0x85ebca77c2b2ae63;
const P5: u64 = 0x27d4eb2f165667c5;

/// The default version used by the current Claude Code fingerprint.
pub const DEFAULT_CLAUDE_CODE_VERSION: &str = "2.1.357";
/// The billing header prefix embedded in an Anthropic Messages body.
pub const BILLING_PREFIX: &str = "x-anthropic-billing-header:";
/// The OAuth beta required for subscription authentication.
pub const OAUTH_BETA: &str = "oauth-2025-04-20";
/// The beta used for Claude Code cache diagnostics.
pub const CACHE_DIAGNOSIS_BETA: &str = "cache-diagnosis-2026-04-07";

const CCH_SEED: u64 = 0x4d659218e32a3268;
const CCH_PLACEHOLDER: &[u8] = b"cch=00000";
const CCH_SEARCH_WINDOW: usize = 150;
const BILLING_MARKER: &[u8] =
    b"\"system\":[{\"type\":\"text\",\"text\":\"x-anthropic-billing-header:";

/// Computes XXH64 over a byte slice with the supplied seed.
pub fn xxhash64(input: &[u8], seed: u64) -> u64 {
    let mut offset = 0;
    let mut hash;

    if input.len() >= 32 {
        let mut v1 = seed.wrapping_add(P1).wrapping_add(P2);
        let mut v2 = seed.wrapping_add(P2);
        let mut v3 = seed;
        let mut v4 = seed.wrapping_sub(P1);

        while offset <= input.len() - 32 {
            v1 = round(v1, read_u64(input, offset));
            v2 = round(v2, read_u64(input, offset + 8));
            v3 = round(v3, read_u64(input, offset + 16));
            v4 = round(v4, read_u64(input, offset + 24));
            offset += 32;
        }

        hash = v1
            .rotate_left(1)
            .wrapping_add(v2.rotate_left(7))
            .wrapping_add(v3.rotate_left(12))
            .wrapping_add(v4.rotate_left(18));
        hash = merge(hash, v1);
        hash = merge(hash, v2);
        hash = merge(hash, v3);
        hash = merge(hash, v4);
    } else {
        hash = seed.wrapping_add(P5);
    }

    let mut hash = hash.wrapping_add(input.len() as u64);
    while offset + 8 <= input.len() {
        hash ^= round(0, read_u64(input, offset));
        hash = hash.rotate_left(27).wrapping_mul(P1).wrapping_add(P4);
        offset += 8;
    }
    if offset + 4 <= input.len() {
        hash ^= u64::from(read_u32(input, offset)).wrapping_mul(P1);
        hash = hash.rotate_left(23).wrapping_mul(P2).wrapping_add(P3);
        offset += 4;
    }
    while offset < input.len() {
        hash ^= u64::from(input[offset]).wrapping_mul(P5);
        hash = hash.rotate_left(11).wrapping_mul(P1);
        offset += 1;
    }

    hash ^= hash >> 33;
    hash = hash.wrapping_mul(P2);
    hash ^= hash >> 29;
    hash = hash.wrapping_mul(P3);
    hash ^ (hash >> 32)
}

fn round(acc: u64, lane: u64) -> u64 {
    acc.wrapping_add(lane.wrapping_mul(P2))
        .rotate_left(31)
        .wrapping_mul(P1)
}

fn merge(acc: u64, value: u64) -> u64 {
    (acc ^ round(0, value)).wrapping_mul(P1).wrapping_add(P4)
}

fn read_u64(input: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(
        input[offset..offset + 8]
            .try_into()
            .expect("XXH64 lane is eight bytes"),
    )
}

fn read_u32(input: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(
        input[offset..offset + 4]
            .try_into()
            .expect("XXH64 lane is four bytes"),
    )
}

/// Patches Claude Code's five-hex-digit `cch` attestation in place.
///
/// The body must still contain the literal `cch=00000` inside the first billing
/// system block. The function returns `false` when that exact location is absent.
pub fn patch_cch(body: &mut [u8]) -> bool {
    let Some(marker) = find_subslice(body, BILLING_MARKER) else {
        return false;
    };
    let from = marker + BILLING_MARKER.len();
    let Some(relative) = find_subslice(&body[from..], CCH_PLACEHOLDER) else {
        return false;
    };
    if relative > CCH_SEARCH_WINDOW {
        return false;
    }

    let cch = xxhash64(body, CCH_SEED) & 0xfffff;
    let digits = format!("{cch:05x}");
    let index = from + relative + 4;
    body[index..index + 5].copy_from_slice(digits.as_bytes());
    true
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Model capabilities that select Claude Code's beta profile.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ModelSupport {
    pub per_message_effort: bool,
    pub mid_conversation_tool_changes: bool,
    pub turn_scoped_system: bool,
    pub thinking_binding_controls: bool,
}

impl ModelSupport {
    const NONE: Self = Self {
        per_message_effort: false,
        mid_conversation_tool_changes: false,
        turn_scoped_system: false,
        thinking_binding_controls: false,
    };
}

/// Resolves model capabilities using the same family and revision thresholds as
/// the JavaScript adapter.
pub fn model_support(model_id: &str) -> ModelSupport {
    let Some((family, revision)) = model_revision(model_id) else {
        return ModelSupport::NONE;
    };
    let at_least = |major: u32, minor: u32| revision >= (major, minor);
    let before = |major: u32| revision < (major, 0);

    match family {
        "fable" | "mythos" => ModelSupport {
            per_message_effort: at_least(5, 1),
            mid_conversation_tool_changes: at_least(5, 0),
            turn_scoped_system: at_least(5, 0),
            thinking_binding_controls: family == "fable" && at_least(5, 1),
        },
        "sonnet" => ModelSupport {
            per_message_effort: at_least(5, 5),
            mid_conversation_tool_changes: at_least(5, 5),
            turn_scoped_system: at_least(5, 5),
            thinking_binding_controls: at_least(5, 5),
        },
        "opus" => ModelSupport {
            per_message_effort: at_least(5, 0),
            mid_conversation_tool_changes: at_least(4, 8),
            turn_scoped_system: at_least(4, 8),
            thinking_binding_controls: at_least(5, 5) && before(6),
        },
        "haiku" if at_least(5, 5) && before(6) => ModelSupport {
            per_message_effort: true,
            mid_conversation_tool_changes: true,
            turn_scoped_system: true,
            thinking_binding_controls: true,
        },
        _ => ModelSupport::NONE,
    }
}

fn model_revision(model_id: &str) -> Option<(&'static str, (u32, u32))> {
    const FAMILIES: [&str; 5] = ["opus", "sonnet", "haiku", "fable", "mythos"];
    let mut search_from = 0;
    while let Some(relative) = model_id[search_from..].find("claude-") {
        let start = search_from + relative + "claude-".len();
        let suffix = &model_id[start..];
        for family in FAMILIES {
            let Some(after_family) = suffix
                .strip_prefix(family)
                .and_then(|value| value.strip_prefix('-'))
            else {
                continue;
            };
            let major_len = after_family
                .bytes()
                .take_while(|byte| byte.is_ascii_digit())
                .count();
            if major_len == 0 {
                continue;
            }
            let major = after_family[..major_len].parse().ok()?;
            let rest = &after_family[major_len..];
            let minor = rest.strip_prefix('-').and_then(|value| {
                let byte = value.as_bytes().first().copied()?;
                if !byte.is_ascii_digit() || value.as_bytes().get(1).is_some_and(u8::is_ascii_digit)
                {
                    return None;
                }
                Some(u32::from(byte - b'0'))
            });
            return Some((family, (major, minor.unwrap_or(0))));
        }
        search_from = start;
    }
    None
}

/// Whether the model request is an agent-loop turn or an auxiliary query.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BetaProfile {
    pub agent_request: bool,
    pub thinking_request: bool,
    pub extended_cache_ttl: bool,
    pub support: ModelSupport,
}

/// Returns Claude Code's ordered beta list for a request.
pub fn claude_code_betas(profile: BetaProfile) -> Vec<&'static str> {
    let thinking_turn = profile.agent_request && profile.thinking_request;
    let mut betas = Vec::new();
    if profile.agent_request {
        betas.push("claude-code-20250219");
    }
    betas.extend([
        OAUTH_BETA,
        "interleaved-thinking-2025-05-14",
        "context-management-2025-06-27",
        "prompt-caching-scope-2026-01-05",
    ]);
    if profile.support.per_message_effort {
        betas.push("per-turn-control-2026-07-01");
    }
    if profile.support.mid_conversation_tool_changes {
        betas.push("mid-conversation-tool-changes-2026-07-01");
    }
    betas.extend([
        "tool-provenance-2026-10-26",
        "thinking-token-count-2026-05-13",
    ]);
    if profile.support.turn_scoped_system {
        betas.push("mid-conversation-system-clear-at-2026-08-21");
    }
    if !profile.agent_request {
        betas.extend([
            "claude-code-side-query-2026-09-29",
            "structured-outputs-2025-12-15",
        ]);
    }
    if thinking_turn {
        betas.push("effort-2025-11-24");
    }
    if thinking_turn && profile.support.thinking_binding_controls {
        betas.push("thinking-binding-controls-2026-08-01");
    }
    if profile.extended_cache_ttl {
        betas.push("extended-cache-ttl-2025-04-11");
    }
    betas.push(CACHE_DIAGNOSIS_BETA);
    if profile.agent_request {
        betas.push("fallback-credit-2026-06-01");
    }
    betas
}

/// Prefixes custom tool names with the Claude Code namespace marker.
pub fn apply_tool_prefix(name: &str) -> String {
    match name.to_ascii_lowercase().as_str() {
        "web_search" | "code_execution" | "text_editor" | "computer" => name.to_owned(),
        _ => format!("_{name}"),
    }
}

/// Removes the Claude Code namespace marker from a response tool name.
pub fn strip_tool_prefix(name: &str) -> String {
    name.strip_prefix('_').unwrap_or(name).to_owned()
}

/// Tracks a process-wide Claude Code version without hidden mutable globals.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct VersionState {
    adopted: Option<String>,
}

impl VersionState {
    pub fn version(&self) -> &str {
        self.adopted
            .as_deref()
            .unwrap_or(DEFAULT_CLAUDE_CODE_VERSION)
    }

    /// Adopts a newer version named by Anthropic's stale-fingerprint error.
    pub fn observe_required_version(&mut self, message: &str, sent_version: &str) -> bool {
        let Some(required) = required_version(message) else {
            return false;
        };
        if !is_newer(&required, sent_version) {
            return false;
        }
        if self
            .adopted
            .as_deref()
            .is_none_or(|current| is_newer(&required, current))
        {
            self.adopted = Some(required);
        }
        true
    }
}

fn required_version(message: &str) -> Option<String> {
    if !message.contains("claude_code_version_too_old") {
        return None;
    }
    let start = message.find("version ")? + "version ".len();
    let rest = &message[start..];
    let length = rest
        .bytes()
        .take_while(|byte| byte.is_ascii_digit() || *byte == b'.')
        .count();
    let version = &rest[..length];
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3
        || parts
            .iter()
            .any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return None;
    }
    if !rest[length..]
        .to_ascii_lowercase()
        .starts_with(" or newer is required")
    {
        return None;
    }
    Some(version.to_owned())
}

fn is_newer(left: &str, right: &str) -> bool {
    version_parts(left) > version_parts(right)
}

fn version_parts(version: &str) -> (u32, u32, u32) {
    let mut parts = version.split('.').map(|part| part.parse().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

/// Formats the HTTP user agent for a selected Claude Code version.
pub fn claude_code_user_agent(version: &str) -> String {
    format!("claude-cli/{version} (external, cli)")
}

#[cfg(test)]
mod tests {
    use super::*;

    const CCH_SEED: u64 = 0x4d659218e32a3268;

    #[test]
    fn xxhash_matches_wire_vectors() {
        let vectors = [
            (0, "b8b30e7de65b46c5", "ef46db3751d8e999"),
            (1, "24932031b1bcb5c8", "a96c7f0ce858bbb7"),
            (3, "a28c477e1d8da247", "56e6957632a487f9"),
            (4, "9b547eedb914441", "c60d15b1e3ff8f04"),
            (7, "14dee89e4d40a5f1", "afbefc3d6c6f9a8e"),
            (8, "f7b38044deb4438", "3da5c7aa269683e0"),
            (31, "b14f30af7a11e258", "4a74f3a1a39ad4a1"),
            (32, "ace0552751861e04", "8d57d6a4671cc43d"),
            (33, "46d9ee5f93d038a8", "62c9fd21ed857664"),
            (64, "edb37c74f00505ee", "7bbabbc45729d17e"),
            (100, "20266f6569074e66", "efa0ad2d3e70c151"),
            (1000, "6a1baa14ca41de30", "99594f4828043d35"),
        ];
        for (length, seeded, unseeded) in vectors {
            let bytes: Vec<_> = (0..length).map(|index| (index * 31 + 7) as u8).collect();
            assert_eq!(format!("{:x}", xxhash64(&bytes, CCH_SEED)), seeded);
            assert_eq!(format!("{:x}", xxhash64(&bytes, 0)), unseeded);
        }
    }

    #[test]
    fn cch_is_patched_only_in_the_billing_block() {
        let mut body = br#"{"system":[{"type":"text","text":"x-anthropic-billing-header: cc_version=2.1.357; cch=00000;"}],"messages":[{"text":"cch=00000"}]}"#.to_vec();
        assert!(patch_cch(&mut body));
        assert!(
            !body
                .windows(b"; cch=00000;".len())
                .any(|window| window == b"; cch=00000;")
        );
        assert!(
            body.windows(CCH_PLACEHOLDER.len())
                .any(|window| window == CCH_PLACEHOLDER)
        );

        let mut unrelated = br#"{"messages":[{"text":"cch=00000"}]}"#.to_vec();
        assert!(!patch_cch(&mut unrelated));
        assert!(
            unrelated
                .windows(CCH_PLACEHOLDER.len())
                .any(|window| window == CCH_PLACEHOLDER)
        );
    }

    #[test]
    fn model_support_matches_compatibility_table() {
        assert_eq!(
            model_support("claude-opus-5-5"),
            ModelSupport {
                per_message_effort: true,
                mid_conversation_tool_changes: true,
                turn_scoped_system: true,
                thinking_binding_controls: true,
            }
        );
        assert_eq!(
            model_support("claude-opus-4-8"),
            ModelSupport {
                per_message_effort: false,
                mid_conversation_tool_changes: true,
                turn_scoped_system: true,
                thinking_binding_controls: false,
            }
        );
        assert_eq!(
            model_support("claude-haiku-4-5-20251001"),
            ModelSupport::NONE
        );
        assert!(model_support("claude-fable-5-2-fast").per_message_effort);
    }

    #[test]
    fn beta_order_depends_on_request_profile() {
        let profile = BetaProfile {
            agent_request: true,
            thinking_request: true,
            extended_cache_ttl: false,
            support: model_support("claude-opus-5-5"),
        };
        let betas = claude_code_betas(profile);
        assert_eq!(betas.first(), Some(&"claude-code-20250219"));
        assert!(betas.contains(&OAUTH_BETA));
        assert!(betas.contains(&"thinking-binding-controls-2026-08-01"));
        assert!(betas.contains(&"fallback-credit-2026-06-01"));

        let side_query = claude_code_betas(BetaProfile {
            agent_request: false,
            ..profile
        });
        assert!(!side_query.contains(&"claude-code-20250219"));
        assert!(side_query.contains(&"claude-code-side-query-2026-09-29"));
        assert!(side_query.contains(&"structured-outputs-2025-12-15"));
    }

    #[test]
    fn tool_names_and_version_state_are_deterministic() {
        assert_eq!(apply_tool_prefix("bash"), "_bash");
        assert_eq!(apply_tool_prefix("WEB_SEARCH"), "WEB_SEARCH");
        assert_eq!(strip_tool_prefix("_bash"), "bash");
        assert_eq!(strip_tool_prefix("bash"), "bash");
        assert_eq!(
            claude_code_user_agent(DEFAULT_CLAUDE_CODE_VERSION),
            "claude-cli/2.1.357 (external, cli)"
        );

        let mut state = VersionState::default();
        assert!(!state.observe_required_version("other", DEFAULT_CLAUDE_CODE_VERSION));
        assert!(state.observe_required_version(
            "claude_code_version_too_old: version 9.9.9 or newer is required",
            DEFAULT_CLAUDE_CODE_VERSION
        ));
        assert_eq!(state.version(), "9.9.9");
        assert!(!state.observe_required_version(
            "claude_code_version_too_old: version 2.1.0 or newer is required",
            "9.9.9"
        ));
    }
}
