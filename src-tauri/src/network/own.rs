//! The networks this computer stands in.

use std::net::Ipv4Addr;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Network {
    /// An address in it.
    pub at: Ipv4Addr,
    pub mask: Ipv4Addr,
    /// Up, and by its type no tunnel: whom one asks there is at home.
    pub is_home: bool,
}

impl Network {
    /// None where the system does not say.
    pub(crate) fn own() -> Vec<Self> {
        let interfaces = if_addrs::get_if_addrs().unwrap_or_else(|error| {
            log::warn!("[network] this computer's networks are not known: {error}");
            Vec::new()
        });
        let networks = interfaces.into_iter().filter_map(|one| {
            let is_up = one.is_oper_up();
            let is_tunnel = one.is_p2p() || one.index.is_some_and(is_virtual);
            match one.addr {
                if_addrs::IfAddr::V4(v4) => Some(Self {
                    at: v4.ip,
                    mask: v4.netmask,
                    is_home: is_up && !is_tunnel,
                }),
                if_addrs::IfAddr::V6(_) => None,
            }
        });
        networks.collect()
    }

    /// Its own address, and the one that reaches everybody in it. None with two addresses or one, as in a
    /// tunnel: both are devices there (RFC 3021).
    fn ends(&self) -> Option<(Ipv4Addr, Ipv4Addr)> {
        let (at, mask) = (self.at.to_bits(), self.mask.to_bits());
        let first = at & mask;
        (mask.leading_ones() < 31).then(|| (first.into(), (first | !mask).into()))
    }

    pub(crate) fn everybody(&self) -> Option<Ipv4Addr> {
        self.ends().map(|(_, everybody)| everybody)
    }

    pub(crate) fn is_no_device(&self, ip: Ipv4Addr) -> bool {
        self.ends()
            .is_some_and(|(first, everybody)| ip == first || ip == everybody)
    }
}

/// The type that WireGuard, Tailscale and OpenVPN give their adapters on Windows. `is_p2p` knows PPP and tunnels alone.
#[cfg(windows)]
fn is_virtual(index: u32) -> bool {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetIfEntry2, IF_TYPE_PROP_VIRTUAL, MIB_IF_ROW2,
    };

    // SAFETY: zeroes are a valid row, and by its index alone the call finds the adapter.
    let mut row: MIB_IF_ROW2 = unsafe { std::mem::zeroed() };
    row.InterfaceIndex = index;
    // SAFETY: `row` outlives the call.
    let is_known = unsafe { GetIfEntry2(&mut row) } == 0;
    is_known && row.Type == IF_TYPE_PROP_VIRTUAL
}

#[cfg(not(windows))]
fn is_virtual(_: u32) -> bool {
    false
}
