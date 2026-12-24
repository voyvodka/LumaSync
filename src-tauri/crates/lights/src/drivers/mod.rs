//! Every brand, once. A brand's author fills in the file of that name and touches nothing here: a
//! brand is switched on by whoever has reviewed it.
//! docs/architecture/light-brands/README.md, "Adding a brand".
pub mod adalight;
pub mod artnet;
pub mod asus;
pub mod awa;
pub mod beelight;
pub mod ddp;
pub mod gigabyte;
pub mod govee;
pub mod lamp_array;
pub mod lg_monitor;
pub mod lifx;
pub mod lumasync;
pub mod msi;
pub mod nanoleaf;
pub mod nanoleaf_usb;
pub mod openrgb;
pub mod robobloq;
pub mod robobloq_serial;
pub mod sacn;
pub mod skydimo;
pub mod sp616e;
pub mod tpm2;
pub mod twinkly;
pub mod wiz;
pub mod wled;
pub mod yeelight;

use crate::driver::{Card, Driver};
use crate::kit::Serial;

pub struct Brand {
    pub card: Card,
    /// The app offers it. `false` until it has been reviewed, whatever its driver can do.
    pub enabled: bool,
}

/// Does something with the driver of a brand that is known only by its name.
pub trait Visit {
    type Output;
    fn visit<D: Driver>(self) -> Self::Output;
}

macro_rules! brands {
    ($($driver:ty => $enabled:literal,)*) => {
        pub static BRANDS: &[Brand] = &[$(Brand {
            card: <$driver as Driver>::CARD,
            enabled: $enabled,
        },)*];

        /// `None`: a brand this build does not know.
        pub fn visit<V: Visit>(brand: &str, visitor: V) -> Option<V::Output> {
            $(if brand == <$driver as Driver>::CARD.brand {
                return Some(visitor.visit::<$driver>());
            })*
            None
        }
    };
}

brands! {
    Serial<lumasync::LumaSync> => true,
    Serial<adalight::Adalight> => true,
    wled::Wled => true,
    ddp::Ddp => false,

    sacn::Sacn => false,
    artnet::ArtNet => false,

    Serial<skydimo::Skydimo> => false,
    Serial<awa::Awa> => false,
    Serial<tpm2::Tpm2> => false,
    Serial<sp616e::Sp616e> => false,

    govee::Govee => false,
    lifx::Lifx => false,
    nanoleaf::Nanoleaf => false,
    wiz::Wiz => false,

    robobloq::Robobloq => false,
    robobloq_serial::RobobloqSerial => false,
    beelight::Beelight => false,

    nanoleaf_usb::NanoleafUsb => false,
    twinkly::Twinkly => false,
    yeelight::Yeelight => false,

    asus::Asus => false,
    gigabyte::Gigabyte => false,
    msi::Msi => false,

    openrgb::OpenRgb => false,
    lamp_array::LampArray => false,
    lg_monitor::LgMonitor => false,
}
