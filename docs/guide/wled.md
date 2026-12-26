# WLED

LumaSync sends colours to a [WLED](https://kno.wled.ge/) device over your home network. Set the strip up in WLED first: LED
type, number of LEDs and data pin.

## Add it

1. The first light is added on the **Lights** page, every later one under **Devices → Add a light**. LumaSync looks for
   WLED devices while the page is open.
2. Press **Light it** beside your device. If it is not there, press **Not in the list?**, type its address and press
   **Search**. The address is on WLED's Info page, for example `192.168.1.42`.
3. The light comes on in one colour and LED setup opens. The number of LEDs comes from the device: press **Place them**,
   then **Save**.

It runs beside your USB strips and Hue. Until its LEDs are set up it is lit in one colour. One WLED device runs at a time:
if another one is on, LumaSync asks before it is turned off; it stays in your list.

Beside a USB strip the same colour can look a little different, since WLED may correct it once more.

## If it is not found or does not answer

- Computer and device must be on the same network. A guest network usually keeps them apart.
- On macOS 15 and newer: **System Settings → Privacy & Security → Local Network**, turn LumaSync on.
- Open `http://<address>/json/info` in your browser. If that does not load, LumaSync cannot reach the device either.
- The router may have given the device another address. When it does not answer, the device's page has a **New address** row:
  type the new one there and the strip keeps its layout. A fixed address in your router stops it from happening again.
- **Health check** on the device's page sends a test frame and asks the device whether it is showing it.

LumaSync sends DDP to UDP port 4048 and reads the device's details over HTTP. It accepts IPv4 addresses only.
