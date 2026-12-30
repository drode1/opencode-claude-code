#![forbid(unsafe_code)]

use claude_code_core::patch_cch;
use std::io::{self, BufRead, Write};

const PROTOCOL: &str = "v1";
const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn main() {
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());

    for line in stdin.lock().lines() {
        let response = match line {
            Ok(line) => handle_request(&line),
            Err(_) => error_response("invalid UTF-8 request"),
        };
        let _ = writeln!(stdout, "{response}");
        let _ = stdout.flush();
    }
}

fn handle_request(line: &str) -> String {
    let mut fields = line.split('\t');
    if fields.next() != Some(PROTOCOL) || fields.next() != Some("patch-cch") {
        return error_response("unsupported request");
    }
    let Some(encoded_body) = fields.next() else {
        return error_response("missing request body");
    };
    if fields.next().is_some() {
        return error_response("unexpected request fields");
    }

    let Some(mut body) = decode_base64(encoded_body) else {
        return error_response("invalid request body encoding");
    };
    let patched = patch_cch(&mut body);
    format!(
        "{PROTOCOL}	{}	{}",
        if patched { "ok" } else { "unchanged" },
        encode_base64(&body),
    )
}

fn error_response(message: &str) -> String {
    format!("{PROTOCOL}	error	{}", encode_base64(message.as_bytes()))
}

fn encode_base64(bytes: &[u8]) -> String {
    let mut output = String::new();
    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        output.push(BASE64[(first >> 2) as usize] as char);
        output.push(
            BASE64[((first & 0b11) << 4 | chunk.get(1).copied().unwrap_or(0) >> 4) as usize]
                as char,
        );
        if let Some(second) = chunk.get(1) {
            output.push(
                BASE64[((second & 0b1111) << 2 | chunk.get(2).copied().unwrap_or(0) >> 6) as usize]
                    as char,
            );
        } else {
            output.push('=');
        }
        if let Some(third) = chunk.get(2) {
            output.push(BASE64[(third & 0b111111) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}

fn decode_base64(value: &str) -> Option<Vec<u8>> {
    if value.is_empty() || value.len() % 4 != 0 {
        return if value.is_empty() {
            Some(Vec::new())
        } else {
            None
        };
    }

    let mut output = Vec::new();
    for (chunk_index, chunk) in value.as_bytes().chunks(4).enumerate() {
        let last = chunk_index + 1 == value.len() / 4;
        let first = base64_value(chunk[0])?;
        let second = base64_value(chunk[1])?;
        let third = if chunk[2] == b'=' {
            if chunk[3] != b'=' || !last {
                return None;
            }
            None
        } else {
            Some(base64_value(chunk[2])?)
        };
        let fourth = if chunk[3] == b'=' {
            if !last {
                return None;
            }
            None
        } else {
            Some(base64_value(chunk[3])?)
        };

        output.push(first << 2 | second >> 4);
        if let Some(third) = third {
            output.push(second << 4 | third >> 2);
            if let Some(fourth) = fourth {
                output.push(third << 6 | fourth);
            }
        }
    }
    Some(output)
}

fn base64_value(value: u8) -> Option<u8> {
    BASE64
        .iter()
        .position(|item| *item == value)
        .map(|value| value as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_base64() {
        for value in [b"" as &[u8], b"a", b"ab", b"abc", "cch=00000 ✓".as_bytes()] {
            assert_eq!(decode_base64(&encode_base64(value)).unwrap(), value);
        }
    }

    #[test]
    fn emits_patched_body() {
        let body =
            br#"{"system":[{"type":"text","text":"x-anthropic-billing-header: cch=00000;"}]}"#;
        let response = handle_request(&format!("{PROTOCOL}	patch-cch	{}", encode_base64(body)));
        let fields = response.split('\t').collect::<Vec<_>>();
        assert_eq!(fields[0..2], [PROTOCOL, "ok"]);
        let patched = decode_base64(fields[2]).unwrap();
        assert_ne!(patched, body);
        assert!(!String::from_utf8(patched).unwrap().contains("cch=00000"));
    }

    #[test]
    fn preserves_body_without_billing_marker() {
        let body = br#"{"messages":[{"text":"cch=00000"}]}"#;
        let response = handle_request(&format!("{PROTOCOL}	patch-cch	{}", encode_base64(body)));
        let fields = response.split('\t').collect::<Vec<_>>();
        assert_eq!(fields[0..2], [PROTOCOL, "unchanged"]);
        assert_eq!(decode_base64(fields[2]).unwrap(), body);
    }
}
