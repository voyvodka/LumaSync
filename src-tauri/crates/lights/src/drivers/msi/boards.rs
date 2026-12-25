// The list is taken from hyperion.ng, `UsbRgbMsiMysticLight.cpp`:
//
// MIT License
//
// Copyright (c) 2014-2026 Hyperion Project
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
use crate::driver::{Hid, Outcome, Trouble, UsbDevice};

/// The boards whose headers take a colour per LED with the 185-byte settings, by the number in their name
/// (MS-7D90). A board that is not here may take them zone by zone, or have another report under the same
/// number.
const WITH_TWO: [u16; 69] = [
    0x7C02, 0x7C60, 0x7C71, 0x7C73, 0x7C75, 0x7C77, 0x7C79, 0x7C80, 0x7C81, 0x7C87, 0x7C90, 0x7C91,
    0x7C94, 0x7C95, 0x7D03, 0x7D06, 0x7D07, 0x7D08, 0x7D09, 0x7D13, 0x7D15, 0x7D17, 0x7D25, 0x7D27,
    0x7D28, 0x7D30, 0x7D31, 0x7D32, 0x7D37, 0x7D38, 0x7D41, 0x7D42, 0x7D43, 0x7D46, 0x7D50, 0x7D51,
    0x7D52, 0x7D53, 0x7D54, 0x7D59, 0x7D67, 0x7D69, 0x7D70, 0x7D74, 0x7D75, 0x7D76, 0x7D77, 0x7D78,
    0x7D86, 0x7D89, 0x7D90, 0x7D91, 0x7D93, 0x7D96, 0x7D97, 0x7D98, 0x7D99, 0x7E01, 0x7E06, 0x7E07,
    0x7E09, 0x7E10, 0x7E12, 0x7E16, 0x7E24, 0x7E25, 0x7E26, 0x7E27, 0x7E30,
];

/// The same with the first header only.
const WITH_ONE: [u16; 14] = [
    0x7C67, 0x7C82, 0x7C92, 0x7C98, 0x7D14, 0x7D18, 0x7D19, 0x7D20, 0x7D29, 0x7D33, 0x7D36, 0x7D40,
    0x7D73, 0x7E03,
];

const MSI: u16 = 0x1462;
/// Newer boards share this id and begin their serial number with the board's: 7D9022120204.
const SHARED: (u16, u16) = (0x0DB0, 0x0076);

const COUNT: usize = WITH_TWO.len() + WITH_ONE.len() + 1;

pub(super) const BOARDS: [Hid; COUNT] = {
    let mut boards = [Hid::id(SHARED.0, SHARED.1).usage(1, 0); COUNT];
    let mut at = 0;
    while at < COUNT - 1 {
        let id = if at < WITH_TWO.len() {
            WITH_TWO[at]
        } else {
            WITH_ONE[at - WITH_TWO.len()]
        };
        boards[at] = Hid::id(MSI, id).usage(1, 0);
        at += 1;
    }
    boards
};

/// How many addressable headers the board has. One that cannot be told is asked for the first alone: a
/// mode for a header it does not have is not known to be safe.
pub(super) fn headers(usb: Option<&UsbDevice>) -> Outcome<usize> {
    let Some(usb) = usb else {
        return Ok(1);
    };
    let id = if (usb.vid, usb.pid) == SHARED {
        let number = usb.serial.as_deref().and_then(|serial| serial.get(..4));
        number.and_then(|number| u16::from_str_radix(number, 16).ok())
    } else {
        Some(usb.pid)
    };
    match id {
        Some(id) if WITH_TWO.contains(&id) => Ok(2),
        Some(id) if WITH_ONE.contains(&id) => Ok(1),
        _ => Err(Trouble::Unsupported),
    }
}
