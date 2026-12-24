//! Which build this is. The identifier names the settings folder, the log folder, the page's data,
//! the running instance a second start hands over to, and the keychain service.

use crate::commands::hue::credential_store::name_keychain_after;

/// How a start ends that was asked for another build.
const ANOTHER_BUILD: i32 = 3;

/// A script that must not reach the installed app's settings says in
/// `LUMASYNC_EXPECT_IDENTIFIER` which build it means to start (`scripts/perf/app-load.mjs`). Any
/// other ends here, before a file is read, a light is lit or a running app is called.
pub(crate) fn claim(identifier: &str) {
    let expected = std::env::var("LUMASYNC_EXPECT_IDENTIFIER").ok();
    if !is_expected(identifier, expected.as_deref()) {
        std::process::exit(ANOTHER_BUILD);
    }
    name_keychain_after(identifier);
}

fn is_expected(identifier: &str, expected: Option<&str>) -> bool {
    expected.is_none_or(|expected| expected == identifier)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::hue::credential_store::KEYCHAIN_SERVICE;

    fn identifier_in(config: &str) -> String {
        let config: serde_json::Value = serde_json::from_str(config).expect("a Tauri config");
        config["identifier"]
            .as_str()
            .expect("an identifier")
            .to_string()
    }

    #[test]
    fn the_shipped_app_keeps_its_keychain_service() {
        let shipped = identifier_in(include_str!("../tauri.conf.json"));
        assert_eq!(shipped, KEYCHAIN_SERVICE);
        let built = crate::app_context::<tauri::test::MockRuntime>();
        assert_eq!(built.config().identifier, shipped);
    }

    #[test]
    fn the_measured_build_is_another_app_to_the_system() {
        let bench = identifier_in(include_str!("../tauri.bench.conf.json"));
        let shipped = identifier_in(include_str!("../tauri.conf.json"));
        assert_ne!(bench.to_lowercase(), shipped.to_lowercase());
        assert!(!is_expected(&shipped, Some(&bench)));
        assert!(is_expected(&bench, Some(&bench)));
    }

    #[test]
    fn an_ordinary_start_expects_nothing() {
        assert!(is_expected("com.lumasync.app", None));
        assert!(!is_expected("com.lumasync.app", Some("")));
    }
}
