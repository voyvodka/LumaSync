//! Which colour the bar has that the icon stands in. Only the dot asks, and only Windows answers.
//! docs/architecture/build-and-release.md, "The icons are drawn per size".

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Shade {
    Dark,
    Light,
}

/// Read at each draw: `Heard::BarColoured` asks for one.
#[cfg(target_os = "windows")]
pub(super) fn shade() -> Option<Shade> {
    let contrast_theme = windows::contrast_theme_background();
    Some(shade_of(windows::light_theme(), contrast_theme))
}

/// A Mac's bar colours the icon itself, and Linux has no one place that says it.
#[cfg(not(target_os = "windows"))]
pub(super) fn shade() -> Option<Shade> {
    None
}

/// `light_theme` is the taskbar's own theme, `None` where Windows has no word on it: the bar is dark then.
/// A contrast theme paints the bar in its own background, and says nothing of that word.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn shade_of(light_theme: Option<u32>, contrast_theme: Option<[u8; 3]>) -> Shade {
    /// Where the white and the black dot are seen equally well.
    const MIDDLE: f64 = 0.198;
    let light = match contrast_theme {
        Some(background) => luminance(background) > MIDDLE,
        None => light_theme.is_some_and(|value| value != 0),
    };
    if light {
        Shade::Light
    } else {
        Shade::Dark
    }
}

/// As WCAG has it, 0 to 1.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn luminance([r, g, b]: [u8; 3]) -> f64 {
    let channel = |value: u8| {
        let value = f64::from(value) / 255.0;
        if value <= 0.040_45 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

#[cfg(target_os = "windows")]
mod windows {
    use windows_sys::core::{w, PCWSTR};
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Graphics::Gdi::{GetSysColor, COLOR_WINDOW};
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    use windows_sys::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETHIGHCONTRAST};

    pub(super) fn light_theme() -> Option<u32> {
        light_theme_in(w!(
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        ))
    }

    /// The taskbar's theme. `AppsUseLightTheme` beside it is the windows', and can be the other one.
    /// `key` ends in a zero, as `w!` makes it.
    fn light_theme_in(key: PCWSTR) -> Option<u32> {
        let mut value = 0u32;
        let mut bytes = size_of::<u32>() as u32;
        // SAFETY: both names end in a zero, and `bytes` is the size of `value`.
        let read = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key,
                w!("SystemUsesLightTheme"),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&raw mut value).cast(),
                &mut bytes,
            )
        };
        (read == ERROR_SUCCESS).then_some(value)
    }

    /// `None` while no contrast theme is on.
    pub(super) fn contrast_theme_background() -> Option<[u8; 3]> {
        let mut contrast = HIGHCONTRASTW {
            cbSize: size_of::<HIGHCONTRASTW>() as u32,
            ..Default::default()
        };
        // SAFETY: the structure outlives the call and carries its own size.
        let read = unsafe {
            SystemParametersInfoW(
                SPI_GETHIGHCONTRAST,
                contrast.cbSize,
                (&raw mut contrast).cast(),
                0,
            )
        };
        if read == 0 || contrast.dwFlags & HCF_HIGHCONTRASTON == 0 {
            return None;
        }
        // SAFETY: no arguments but the index.
        let [red, green, blue, _] = unsafe { GetSysColor(COLOR_WINDOW) }.to_le_bytes();
        Some([red, green, blue])
    }

    #[cfg(test)]
    mod tests {
        use windows_sys::Win32::System::Registry::{
            RegCloseKey, RegCreateKeyExW, RegDeleteKeyW, RegSetKeyValueW, HKEY, KEY_WRITE,
            REG_DWORD, REG_OPTION_VOLATILE,
        };

        use super::*;

        /// A key of the test's own, gone with it or with the login at the latest.
        struct Key {
            path: Vec<u16>,
            handle: HKEY,
        }

        impl Key {
            fn new() -> Self {
                let path = format!("Software\\LumaSyncTest-{}\0", std::process::id());
                let path: Vec<u16> = path.encode_utf16().collect();
                let mut handle: HKEY = std::ptr::null_mut();
                // SAFETY: the path ends in a zero, and `handle` outlives the call.
                let made = unsafe {
                    RegCreateKeyExW(
                        HKEY_CURRENT_USER,
                        path.as_ptr(),
                        0,
                        std::ptr::null(),
                        REG_OPTION_VOLATILE,
                        KEY_WRITE,
                        std::ptr::null(),
                        &mut handle,
                        std::ptr::null_mut(),
                    )
                };
                assert_eq!(made, ERROR_SUCCESS);
                Self { path, handle }
            }

            /// `name` ends in a zero, as `w!` makes it.
            fn set(&self, name: PCWSTR, value: u32) {
                let bytes = size_of::<u32>() as u32;
                // SAFETY: the key is open, and `bytes` is the size of `value`.
                let written = unsafe {
                    RegSetKeyValueW(
                        self.handle,
                        std::ptr::null(),
                        name,
                        REG_DWORD,
                        (&raw const value).cast(),
                        bytes,
                    )
                };
                assert_eq!(written, ERROR_SUCCESS);
            }
        }

        impl Drop for Key {
            fn drop(&mut self) {
                // SAFETY: the key and its path are this test's.
                unsafe {
                    RegCloseKey(self.handle);
                    RegDeleteKeyW(HKEY_CURRENT_USER, self.path.as_ptr());
                }
            }
        }

        #[test]
        fn the_taskbars_theme_is_read_and_not_the_apps() {
            let key = Key::new();
            let read = || light_theme_in(key.path.as_ptr());
            key.set(w!("AppsUseLightTheme"), 1);
            assert_eq!(read(), None);
            for theme in [0, 1] {
                key.set(w!("SystemUsesLightTheme"), theme);
                key.set(w!("AppsUseLightTheme"), 1 - theme);
                assert_eq!(read(), Some(theme));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_taskbars_theme_says_it_and_no_word_is_dark() {
        assert_eq!(shade_of(Some(0), None), Shade::Dark);
        assert_eq!(shade_of(Some(1), None), Shade::Light);
        assert_eq!(shade_of(None, None), Shade::Dark);
    }

    /// The four that Windows 11 comes with, by the background in their files. Those name no theme for the
    /// taskbar, so the word in the settings can be one from before.
    #[test]
    fn a_contrast_theme_says_it_over_the_word_in_the_settings() {
        for (name, background, shade) in [
            ("Aquatic", [32, 32, 32], Shade::Dark),
            ("Dusk", [45, 50, 54], Shade::Dark),
            ("Night sky", [0, 0, 0], Shade::Dark),
            ("Desert", [255, 250, 239], Shade::Light),
        ] {
            for old in [None, Some(0), Some(1)] {
                assert_eq!(shade_of(old, Some(background)), shade, "{name}, {old:?}");
            }
        }
    }
}
