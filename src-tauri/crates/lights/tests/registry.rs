//! The list of brands against the files that belong to each.
use std::collections::BTreeSet;
use std::path::Path;

use lights::driver::*;
use lights::drivers::{visit, Visit, BRANDS};
use serde_json::Value;

/// Nobody is there.
struct Nobody;

impl Link for Nobody {
    fn send(&mut self, _: &[u8]) -> Outcome<()> {
        Ok(())
    }
    fn hear(&mut self, _: Duration) -> Outcome<Vec<u8>> {
        Err(Trouble::Silent)
    }
    fn request(&mut self, _: Request) -> Outcome<(u16, Value)> {
        Err(Trouble::Silent)
    }
    fn seek(&mut self) -> Outcome<Vec<u8>> {
        Err(Trouble::Silent)
    }
    fn pause(&mut self, _: Duration) -> Outcome<()> {
        Ok(())
    }
    fn fresh(&mut self) -> u8 {
        0
    }
    fn feature(&mut self, _: u8, _: usize) -> Outcome<Vec<u8>> {
        Err(Trouble::Silent)
    }
    fn descriptor(&mut self) -> Outcome<Vec<u8>> {
        Err(Trouble::Silent)
    }
}

struct OpensNobody;

impl Visit for OpensNobody {
    type Output = Option<Trouble>;
    fn visit<D: Driver>(self) -> Option<Trouble> {
        let setup = Setup {
            zones: Some(1),
            ..Setup::default()
        };
        D::look(&mut Nobody, &setup).err()
    }
}

#[test]
fn every_brand_is_listed_once_and_has_its_own_files() {
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    let notes = here.join("../../../docs/architecture/light-brands");
    let mut names = BTreeSet::new();
    for brand in BRANDS {
        let name = brand.card.brand;
        assert!(names.insert(name), "{name} is listed twice");
        for file in [
            here.join(format!("src/drivers/{name}.rs")),
            here.join(format!("tests/{name}.rs")),
            notes.join(format!("{name}.md")),
        ] {
            assert!(file.exists(), "missing: {}", file.display());
        }
    }
}

/// A light that is not there may be there tomorrow: it is tried again, and never called unsupported.
#[test]
fn every_brand_has_its_checks_and_waits_for_an_absent_light() {
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    for brand in BRANDS {
        let name = brand.card.brand;
        let tests = std::fs::read_to_string(here.join(format!("tests/{name}.rs"))).unwrap();
        assert!(tests.contains("conform::<"), "{name} has no checks");
        let trouble = visit(name, OpensNobody).unwrap();
        let opened = trouble.is_none() && !brand.card.answers;
        assert!(
            opened || trouble == Some(Trouble::Silent),
            "{name}: {trouble:?}"
        );
    }
    assert_eq!(visit("nobody", OpensNobody), None);
}
