//! What a device may say of itself. It goes into the settings, into events and onto the page, and the
//! network says anything.

use lights::driver::{Met, Part};

/// Characters of a name or a model. A light of the list has no longer name.
const TEXT: usize = 40;
const IDENTITY: usize = 64;
/// How many counts are offered.
pub(super) const COUNTS: usize = 64;

fn text(said: Option<String>) -> Option<String> {
    let said = said?;
    let plain = said.chars().filter(|c| !c.is_control());
    let short: String = plain.skip_while(|c| c.is_whitespace()).take(TEXT).collect();
    let short = short.trim_end();
    (!short.is_empty()).then(|| short.to_owned())
}

/// In lower case. One that is too long is none: cut short it could be another's.
fn identity(said: Option<String>) -> Option<String> {
    let said = said.filter(|said| said.chars().take(IDENTITY + 1).count() <= IDENTITY)?;
    let is_plain = !said.is_empty() && !said.contains(char::is_control);
    is_plain.then(|| said.to_lowercase())
}

pub(super) fn met(met: Met) -> Met {
    Met {
        identity: identity(met.identity),
        model: text(met.model),
        name: text(met.name),
    }
}

pub(super) fn part(part: Part) -> Part {
    Part {
        part: part.part,
        identity: identity(part.identity),
        name: text(part.name),
        kind: part.kind,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_of_64_kilobytes_is_forty_characters() {
        let long = Some("\u{e9}".repeat(64 * 1024));
        let said = met(Met {
            identity: long.clone(),
            model: long.clone(),
            name: long.clone(),
        });
        assert_eq!(said.identity, None, "it could be another's when it is cut");
        for text in [said.model, said.name] {
            assert_eq!(text, Some("\u{e9}".repeat(40)));
        }
        let of_board = part(Part {
            part: 3,
            identity: long.clone(),
            name: long,
            kind: None,
        });
        assert_eq!(of_board.identity, None);
        assert_eq!(of_board.name.map(|name| name.chars().count()), Some(40));
    }

    #[test]
    fn what_is_no_text_is_left_out() {
        let name = |said: &str| {
            let said = Met {
                name: Some(said.to_owned()),
                ..Met::default()
            };
            met(said).name
        };
        assert_eq!(name(" \r\nDesk\u{7}\tlamp\0 ").as_deref(), Some("Desklamp"));
        assert_eq!(name("\0\0  "), None);
        let identity = |said: &str| identity(Some(said.to_owned()));
        assert_eq!(identity("AA:BB").as_deref(), Some("aa:bb"));
        assert_eq!(identity(&"a".repeat(64)), Some("a".repeat(64)));
        assert_eq!(identity(&"a".repeat(65)), None);
        assert_eq!(identity("aa\nbb"), None);
        assert_eq!(identity(""), None);
    }
}
