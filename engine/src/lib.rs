//! Deterministic match rules. The caller supplies a monotonic clock in milliseconds.
use serde::{Deserialize, Serialize};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

fn key(text: &str) -> String {
    text.nfkd()
        .filter(|c| !is_combining_mark(*c) && c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn unsafe_char(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}'|'\u{61c}'|'\u{180e}'|'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{fe00}'..='\u{fe0f}'|'\u{feff}'|'\u{e0000}'..='\u{e007f}')
}
fn unsafe_text(text: &str) -> bool {
    let s: String = text.nfkc().collect::<String>().to_lowercase();
    s.chars().any(unsafe_char)
        || ["://", "www.", "@", "<", ">", "/", "\\", "。", "․"]
            .iter()
            .any(|part| s.contains(part))
        || s.split('.')
            .skip(1)
            .any(|s| s.starts_with(char::is_alphanumeric))
}

fn screened(text: &str, blocked: &[String]) -> bool {
    let flat = key(text);
    blocked.iter().any(|word| flat.contains(&key(word)))
        || text.chars().any(|c| {
            c.is_alphabetic()
                && !matches!(c,'A'..='Z'|'a'..='z'|'\u{c0}'..='\u{24f}'|'\u{1e00}'..='\u{1eff}')
        })
}

fn safe_name(name: &str, blocked: &[String]) -> String {
    let name: String = name.nfkc().collect();
    if name.is_empty()
        || name.chars().count() > 25
        || unsafe_text(&name)
        || screened(&name, blocked)
        || !name.chars().all(|c| c.is_alphanumeric() || c == '_')
    {
        "Guest".into()
    } else {
        name
    }
}

fn parse(text: &str, letters: &str) -> Result<(String, String), &'static str> {
    let text = text
        .nfkc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if unsafe_text(&text) || text.chars().count() > 90 {
        return Err("Use up to 90 characters with no links, tags or hidden marks.");
    }
    let words: Vec<_> = text.split_whitespace().collect();
    if words.len() != letters.len() {
        return Err("Use exactly one word for each letter.");
    }
    let mut keys = vec![];
    for (word, initial) in words.iter().zip(letters.chars()) {
        let clean = word
            .trim_start_matches(['“', '‘', '"', '\'', '«'])
            .trim_end_matches(['”', '’', '"', '\'', '»', '.', ',', '?', '!', ':', ';']);
        let mut letter = false;
        if word.chars().count() > 24 {
            return Err("Keep each word to 24 characters.");
        }
        for c in clean.chars() {
            if c.is_alphabetic() {
                letter = true
            } else if letter && matches!(c, '-' | '\'' | '’' | '‐' | '‑') {
                letter = false
            } else {
                return Err("Use words, with apostrophes or hyphens only inside them.");
            }
        }
        let k = key(clean);
        if !letter || !k.starts_with(initial.to_ascii_lowercase()) {
            return Err("Start each word with the matching letter, in order.");
        }
        keys.push(k);
    }
    Ok((text, keys.join(" ")))
}

#[cfg(test)]
mod parser_tests {
    use super::*;
    #[test]
    fn punctuation_and_normalization() {
        let a = parse("  “Érror.   Cat Not Found.”  ", "ECNF").unwrap();
        assert_eq!(a.1, "error cat not found");
        assert_eq!(
            parse("C-a-t A’t'e Router", "CAR").unwrap().1,
            parse("caT Ate ROUTER...", "CAR").unwrap().1
        );
        assert_ne!(
            parse("CA AR R", "CAR").unwrap().1,
            parse("C AAR R", "CAR").unwrap().1
        );
        for s in [
            "! A R",
            "Cat X R",
            "Cat A -R",
            "Cat A R-",
            "Cat A R...R",
            "Cat A R--R",
            "Cat A R.net",
            "Cat A R x",
            "Cat A R\u{200e}",
            "Cat A Rrrrrrrrrrrrrrrrrrrrrrrrrrrrrr",
        ] {
            assert!(parse(s, "CAR").is_err(), "{s}");
        }
        assert_eq!(safe_name("Frog_1", &[]), "Frog_1");
        for user in ["", "sPAm", "Trіck", "a🙂", "www.bad.site", "abc\u{200e}"] {
            assert_eq!(safe_name(user, &["spam".into()]), "Guest")
        }
    }
}

mod settings;
pub use settings::*;
mod game;
pub use game::*;
