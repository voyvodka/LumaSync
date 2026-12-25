//! What a machine that refuses to be captured says: the system's own answer from both of its capture
//! routes, beside everything that has been blamed for a refusal. Windows only. No picture leaves
//! this file, and none is kept: a frame is counted by its size.

use std::fmt;
use std::time::{Duration, Instant};

use windows::core::{Interface, HRESULT};
use windows::Graphics::Capture::GraphicsCaptureItem;
use windows::Win32::Foundation::{E_ACCESSDENIED, HMODULE};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_SDK_VERSION,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput, IDXGIOutput1,
    DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_SUCCESS};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
};
use windows_sys::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use super::first_frame;
use crate::commands::ambilight_capture::create_live_frame_source;

const SYSTEM: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
const CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore";
/// What a program that captures by itself needs, and what it needs to do so without a frame.
const CAPABILITIES: [&str; 2] = [
    "graphicsCaptureProgrammatic",
    "graphicsCaptureWithoutBorder",
];
/// Desktop programs share one switch, under every capability.
const DESKTOP: &str = "NonPackaged";
/// A display that does not change gives its first frame at once, and no second.
const FRAME_WAIT: Duration = Duration::from_secs(5);

/// What one route said about one display.
enum Answer {
    Frame {
        width: u32,
        height: u32,
        /// Whether the system blacked out something it protects. The other route does not say.
        masked: Option<bool>,
        ms: u128,
    },
    /// The step the system stopped at, and its number.
    Stopped { step: &'static str, code: HRESULT },
    /// The app's own route, which gives a reason of its own and no number.
    Reason(String),
}

impl fmt::Display for Answer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Frame {
                width,
                height,
                masked,
                ms,
            } => {
                write!(f, "frame={width}x{height} ms={ms}")?;
                masked.map_or(Ok(()), |masked| write!(f, " masked={masked}"))
            }
            Self::Stopped { step, code } => write!(f, "stopped={step} code={:#010x}", code.0),
            Self::Reason(reason) => write!(f, "stopped={reason}"),
        }
    }
}

/// A route over every display it was tried on, for the last line.
fn verdict(answers: &[Answer]) -> &'static str {
    let any = |of: fn(&Answer) -> bool| answers.iter().any(of);
    if any(|answer| matches!(answer, Answer::Frame { .. })) {
        "works"
    } else if any(
        |answer| matches!(answer, Answer::Stopped { code, .. } if *code == E_ACCESSDENIED),
    ) {
        "refused"
    } else if answers.is_empty() {
        "untried"
    } else {
        "failed"
    }
}

pub(super) fn probe() {
    log::info!(
        "[smoke-routes] windows={} build={}.{} elevated={}",
        shown(text(HKEY_LOCAL_MACHINE, SYSTEM, "DisplayVersion")),
        shown(text(HKEY_LOCAL_MACHINE, SYSTEM, "CurrentBuildNumber")),
        shown(number(HKEY_LOCAL_MACHINE, SYSTEM, "UBR")),
        shown(elevated()),
    );
    for capability in CAPABILITIES {
        let key = format!(r"{CONSENT}\{capability}");
        let desktop = format!(r"{key}\{DESKTOP}");
        log::info!(
            "[smoke-routes] consent={capability} machine={} user={} user-desktop={}",
            shown(text(HKEY_LOCAL_MACHINE, &key, "Value")),
            shown(text(HKEY_CURRENT_USER, &key, "Value")),
            shown(text(HKEY_CURRENT_USER, &desktop, "Value")),
        );
    }

    let mut graphics = Vec::new();
    let mut duplication = Vec::new();
    match outputs() {
        Ok(outputs) => {
            for (name, adapter, output) in &outputs {
                if let Err(answer) = capture_item(output) {
                    log::info!("[smoke-routes] route=graphics-capture display={name} {answer}");
                    graphics.push(answer);
                }
                let answer = duplicate(adapter, output).unwrap_or_else(|stopped| stopped);
                log::info!("[smoke-routes] route=duplication display={name} {answer}");
                duplication.push(answer);
            }
        }
        Err(answer) => log::info!("[smoke-routes] displays {answer}"),
    }
    let answer = live_route();
    log::info!("[smoke-routes] route=graphics-capture display=main {answer}");
    graphics.push(answer);
    log::info!(
        "[smoke-routes] done graphics-capture={} duplication={}",
        verdict(&graphics),
        verdict(&duplication)
    );
}

fn at(step: &'static str) -> impl Fn(windows::core::Error) -> Answer {
    move |error| Answer::Stopped {
        step,
        code: error.code(),
    }
}

/// Every display with the card it hangs on: a laptop has two cards, and only one shows a display.
fn outputs() -> Result<Vec<(String, IDXGIAdapter1, IDXGIOutput)>, Answer> {
    let mut found = Vec::new();
    // SAFETY: plain calls on objects this function owns; both lists end with an error.
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().map_err(at("factory"))?;
        for card in 0.. {
            let Ok(adapter) = factory.EnumAdapters1(card) else {
                break;
            };
            for index in 0.. {
                let Ok(output) = adapter.EnumOutputs(index) else {
                    break;
                };
                found.push((format!("{card}.{index}"), adapter.clone(), output));
            }
        }
    }
    Ok(found)
}

/// The call that is refused, whose number the capture library drops.
fn capture_item(output: &IDXGIOutput) -> Result<(), Answer> {
    // SAFETY: the display's handle comes from the description that was just read.
    unsafe {
        let display = output.GetDesc().map_err(at("display"))?.Monitor;
        let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
            .map_err(at("factory"))?;
        interop
            .CreateForMonitor::<GraphicsCaptureItem>(display)
            .map(drop)
            .map_err(at("item"))
    }
}

/// The route Ambilight takes, with its settings and its reasons.
fn live_route() -> Answer {
    let started = Instant::now();
    let frame = create_live_frame_source()
        .map_err(|error| error.as_reason())
        .and_then(|mut source| first_frame(source.as_mut()));
    match frame {
        Ok(frame) => Answer::Frame {
            width: frame.width,
            height: frame.height,
            masked: None,
            ms: started.elapsed().as_millis(),
        },
        Err(reason) => Answer::Reason(reason),
    }
}

fn duplicate(adapter: &IDXGIAdapter1, output: &IDXGIOutput) -> Result<Answer, Answer> {
    let started = Instant::now();
    // SAFETY: every pointer is to a local that outlives its call, and a frame that was taken is
    // given back before the duplication goes.
    unsafe {
        let mut device = None;
        D3D11CreateDevice(
            adapter,
            D3D_DRIVER_TYPE_UNKNOWN,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )
        .map_err(at("device"))?;
        let device = device.ok_or(Answer::Reason("device".into()))?;
        let duplication = output
            .cast::<IDXGIOutput1>()
            .and_then(|output| output.DuplicateOutput(&device))
            .map_err(at("duplicate"))?;
        let mode = duplication.GetDesc().ModeDesc;
        loop {
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut picture = None;
            match duplication.AcquireNextFrame(500, &mut info, &mut picture) {
                Ok(()) => {
                    let _ = duplication.ReleaseFrame();
                    return Ok(Answer::Frame {
                        width: mode.Width,
                        height: mode.Height,
                        masked: Some(info.ProtectedContentMaskedOut.as_bool()),
                        ms: started.elapsed().as_millis(),
                    });
                }
                Err(error)
                    if error.code() == DXGI_ERROR_WAIT_TIMEOUT
                        && started.elapsed() < FRAME_WAIT => {}
                Err(error) => return Err(at("frame")(error)),
            }
        }
    }
}

fn shown(value: Option<impl fmt::Display>) -> String {
    value.map_or_else(|| "-".to_string(), |value| value.to_string())
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn text(root: HKEY, key: &str, name: &str) -> Option<String> {
    let mut value = [0u16; 128];
    let mut bytes = size_of_val(&value) as u32;
    // SAFETY: the names end in a zero, and `bytes` says how much room `value` has.
    let read = unsafe {
        RegGetValueW(
            root,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            value.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    let length = value.iter().position(|unit| *unit == 0)?;
    (read == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&value[..length]))
}

fn number(root: HKEY, key: &str, name: &str) -> Option<u32> {
    let mut value = 0u32;
    let mut bytes = size_of::<u32>() as u32;
    // SAFETY: the names end in a zero, and `bytes` is the size of `value`.
    let read = unsafe {
        RegGetValueW(
            root,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&raw mut value).cast(),
            &mut bytes,
        )
    };
    (read == ERROR_SUCCESS).then_some(value)
}

fn elevated() -> Option<bool> {
    // SAFETY: the token is closed once, and the structure outlives the call that fills it.
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut bytes = 0;
        let read = GetTokenInformation(
            token,
            TokenElevation,
            (&raw mut elevation).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut bytes,
        );
        CloseHandle(token);
        (read != 0).then_some(elevation.TokenIsElevated != 0)
    }
}

/// Nothing here captures: the routes are only run on a machine that was asked to.
#[cfg(test)]
mod tests {
    use super::*;

    fn stopped(code: HRESULT) -> Answer {
        Answer::Stopped { step: "item", code }
    }

    fn frame(masked: Option<bool>) -> Answer {
        Answer::Frame {
            width: 1920,
            height: 1080,
            masked,
            ms: 12,
        }
    }

    #[test]
    fn a_line_holds_the_systems_own_number() {
        assert_eq!(
            stopped(E_ACCESSDENIED).to_string(),
            "stopped=item code=0x80070005"
        );
        assert_eq!(frame(None).to_string(), "frame=1920x1080 ms=12");
        assert_eq!(
            frame(Some(true)).to_string(),
            "frame=1920x1080 ms=12 masked=true"
        );
    }

    #[test]
    fn a_route_is_refused_only_where_the_system_says_so_and_no_display_gave_a_frame() {
        let lost = HRESULT(0x887A_0026_u32 as i32);
        assert_eq!(verdict(&[]), "untried");
        assert_eq!(verdict(&[stopped(lost)]), "failed");
        assert_eq!(
            verdict(&[stopped(lost), stopped(E_ACCESSDENIED)]),
            "refused"
        );
        assert_eq!(
            verdict(&[stopped(E_ACCESSDENIED), Answer::Reason("why".into())]),
            "refused"
        );
        assert_eq!(verdict(&[stopped(E_ACCESSDENIED), frame(None)]), "works");
    }

    #[test]
    fn this_machine_says_what_it_is() {
        let build = text(HKEY_LOCAL_MACHINE, SYSTEM, "CurrentBuildNumber").expect("a build");
        assert!(build.parse::<u32>().is_ok_and(|build| build >= 10_000));
        assert!(number(HKEY_LOCAL_MACHINE, SYSTEM, "UBR").is_some());
        assert!(elevated().is_some());
        assert_eq!(text(HKEY_LOCAL_MACHINE, SYSTEM, "NoSuchValue"), None);
        assert_eq!(shown(None::<bool>), "-");
    }
}
