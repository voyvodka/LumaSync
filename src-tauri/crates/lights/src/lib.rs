//! Every light LumaSync can drive, one file per brand. How to write one, and why it is cut this way:
//! docs/architecture/light-brands/README.md.
//!
//! [`driver`] is what a brand writes. [`lane`] sends its pictures and [`life`] opens it, tries again
//! and leaves it; both are told the time and own no thread. [`drivers`] lists the brands.
#![forbid(unsafe_code)]
#![deny(
    clippy::disallowed_types,
    clippy::disallowed_methods,
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic
)]

pub mod bytes;
#[cfg(feature = "sim")]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod checks;
pub mod driver;
pub mod drivers;
pub mod framing;
pub mod kit;
pub mod lane;
pub mod life;
pub mod light;
pub mod rounding;
pub mod shape;
#[cfg(feature = "sim")]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
pub mod sim;
