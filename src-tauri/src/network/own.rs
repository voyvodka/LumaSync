//! The networks this computer stands in.

use std::net::Ipv4Addr;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Network {
    /// An address in it.
    pub at: Ipv4Addr,
    pub mask: Ipv4Addr,
}

impl Network {
    /// None where the system does not say.
    pub(crate) fn own() -> Vec<Self> {
        let interfaces = if_addrs::get_if_addrs().unwrap_or_else(|error| {
            log::warn!("[network] this computer's networks are not known: {error}");
            Vec::new()
        });
        let networks = interfaces.into_iter().filter_map(|one| match one.addr {
            if_addrs::IfAddr::V4(v4) => Some(Self {
                at: v4.ip,
                mask: v4.netmask,
            }),
            if_addrs::IfAddr::V6(_) => None,
        });
        networks.collect()
    }

    /// The network's own address, or the one that reaches everybody in it.
    pub(crate) fn is_no_device(&self, ip: Ipv4Addr) -> bool {
        let (at, mask, ip) = (self.at.to_bits(), self.mask.to_bits(), ip.to_bits());
        // Two addresses or one: both are devices there (RFC 3021).
        if mask.leading_ones() >= 31 {
            return false;
        }
        let first = at & mask;
        ip == first || ip == first | !mask
    }
}
