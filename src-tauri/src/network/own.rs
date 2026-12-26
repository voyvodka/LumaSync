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

#[cfg(test)]
mod tests {
    use super::Network;

    #[test]
    fn the_first_and_the_last_address_of_a_network_are_no_device() {
        for (at, mask, none, devices) in [
            (
                "192.168.1.20",
                "255.255.255.0",
                ["192.168.1.0", "192.168.1.255"],
                ["192.168.1.254", "192.168.2.255"],
            ),
            (
                "10.0.5.20",
                "255.255.252.0",
                ["10.0.4.0", "10.0.7.255"],
                ["10.0.4.255", "10.0.5.0"],
            ),
            (
                "192.168.1.130",
                "255.255.255.128",
                ["192.168.1.128", "192.168.1.255"],
                ["192.168.1.0", "192.168.1.127"],
            ),
        ] {
            let own = Network {
                at: at.parse().unwrap(),
                mask: mask.parse().unwrap(),
            };
            assert_eq!(
                none.map(|ip| own.is_no_device(ip.parse().unwrap())),
                [true; 2]
            );
            assert_eq!(
                devices.map(|ip| own.is_no_device(ip.parse().unwrap())),
                [false; 2]
            );
        }
    }

    #[test]
    fn a_line_between_two_has_no_address_for_all() {
        for mask in ["255.255.255.254", "255.255.255.255"] {
            let own = Network {
                at: "10.8.0.2".parse().unwrap(),
                mask: mask.parse().unwrap(),
            };
            let near = ["10.8.0.2", "10.8.0.3"].map(|ip| own.is_no_device(ip.parse().unwrap()));
            assert_eq!(near, [false; 2], "{mask}");
        }
    }

    #[test]
    fn this_computer_says_its_networks() {
        // The one every computer has.
        let own = Network::own();
        assert!(own
            .iter()
            .any(|own| own.at.is_loopback() && own.mask.octets() == [255, 0, 0, 0]));
    }
}
