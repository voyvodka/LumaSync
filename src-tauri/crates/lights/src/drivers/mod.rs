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
    /// The app offers it.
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
    ddp::Ddp => true,

    sacn::Sacn => true,
    artnet::ArtNet => false,

    Serial<skydimo::Skydimo> => true,
    Serial<awa::Awa> => true,
    Serial<tpm2::Tpm2> => true,
    Serial<sp616e::Sp616e> => true,

    govee::Govee => true,
    lifx::Lifx => false,
    nanoleaf::Nanoleaf => true,
    wiz::Wiz => true,

    robobloq::Robobloq => false,
    robobloq_serial::RobobloqSerial => false,
    beelight::Beelight => true,

    nanoleaf_usb::NanoleafUsb => true,
    twinkly::Twinkly => true,
    yeelight::Yeelight => true,

    asus::Asus => true,
    gigabyte::Gigabyte => true,
    msi::Msi => false,

    openrgb::OpenRgb => true,
    lamp_array::LampArray => true,
    lg_monitor::LgMonitor => false,
}
