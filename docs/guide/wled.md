# WLED

LumaSync sends colours to a [WLED](https://kno.wled.ge/) device over your home network. Set the strip up in WLED first: LED
type, number of LEDs and data pin.

## Add it

1. Open **Devices → Add a strip**. LumaSync looks for WLED devices for a few seconds each time you open this page.
2. Press **Add** beside your device. If none is found, type its address and press **Add**. The address is in WLED's Info
   panel, for example `192.168.1.42`.
3. The strip blinks; answer whether it did.
4. Press **Set up**. The number of LEDs comes from the device.

It runs beside your USB strips and Hue. Beside a USB strip it stays dark until its LEDs are set up. One WLED device runs at a
time: switching another one on switches the first off, and its layout and settings stay.

Beside a USB strip the same colour can look a little different, since WLED may correct it once more.

## If it is not found or does not answer

- Computer and device must be on the same network. A guest network usually keeps them apart.
- On macOS 15 and newer: **System Settings → Privacy & Security → Local Network**, turn LumaSync on.
- Open `http://<address>/json/info` in your browser. If that does not load, LumaSync cannot reach the device either.
- The router may have given the device another address. When it does not answer, the device's page has a **New address** row:
  type the new one there and the strip keeps its layout. A fixed address in your router stops it from happening again.
- **Health check** on the device's page sends a test frame and asks the device whether it is showing it.

LumaSync sends DDP to UDP port 4048 and reads the device's details over HTTP. It accepts IPv4 addresses only.
