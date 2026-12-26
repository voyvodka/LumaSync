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
