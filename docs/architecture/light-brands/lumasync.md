# LumaSync firmware

The frame is specified in [`serial-protocol.md`](../serial-protocol.md). Brightness is a byte of the
header, so it is left out of the colours, and a white LED is a fourth byte per pixel.

The twelve USB ids are the chips such boards carry, not the firmware's own: a port is opened only when the
user chose it. `BOARDS` is the one list: the app's `SUPPORTED_USB_DEVICE_ALLOWLIST` is it by another name.
