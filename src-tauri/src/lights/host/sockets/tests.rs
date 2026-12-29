//! The sockets, over addresses of this computer.

use super::*;
#[test]
fn only_the_local_network_is_written_to() {
    let sockets = Sockets::default();
    let opens = |ip: [u8; 4]| sockets.reaches(&Place::Net(Ipv4Addr::from(ip)));
    for ip in [
        [192, 168, 1, 7],
        [10, 0, 0, 1],
        [172, 16, 3, 4],
        [169, 254, 1, 1],
    ] {
        assert!(opens(ip), "{ip:?}");
    }
    for ip in [
        [8, 8, 8, 8],
        [127, 0, 0, 1],
        [0, 0, 0, 0],
        [255, 255, 255, 255],
        [239, 255, 255, 250],
        [172, 32, 0, 1],
    ] {
        assert!(!opens(ip), "{ip:?}");
    }
}

#[test]
fn a_question_to_everybody_goes_into_each_home_network_beside_a_vpn() {
    let network = |at: [u8; 4], bits: u32| Network {
        at: at.into(),
        mask: Ipv4Addr::from_bits(u32::MAX << (32 - bits)),
        is_home: true,
    };
    let tunnel = |at: [u8; 4], bits: u32| Network {
        is_home: false,
        ..network(at, bits)
    };
    let own = [
        network([127, 0, 0, 1], 8),
        network([172, 16, 0, 2], 32),
        network([100, 97, 1, 1], 10),
        tunnel([10, 8, 0, 2], 24),
        tunnel([169, 254, 83, 107], 16),
        network([192, 168, 1, 7], 24),
        network([10, 0, 4, 9], 23),
    ];
    let group = [239, 255, 255, 250];
    let asked = everybody(&[To::Multicast(group), To::Broadcast], &own);
    let to = |ip: [u8; 4], by: Option<[u8; 4]>| (Ipv4Addr::from(ip), by.map(Ipv4Addr::from));
    let expected = [
        to(group, Some([192, 168, 1, 7])),
        to(group, Some([10, 0, 4, 9])),
        to([192, 168, 1, 255], None),
        to([10, 0, 5, 255], None),
    ];
    assert_eq!(asked, expected);
    let nowhere = everybody(&[To::Multicast(group), To::Broadcast], &own[..5]);
    assert_eq!(nowhere, [to(group, None), to([255; 4], None)]);
}
