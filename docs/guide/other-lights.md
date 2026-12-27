# Other lights

Beside USB strips, WLED and Philips Hue, LumaSync talks to lights of these makers directly, over your home network, USB or
the computer itself. No account and no cloud is used.

A light that answers is listed by itself while **Add a light** is open: press **Light it**. If yours is not there, press
**Not in the list?** and pick its brand. The page then says what it still needs.

## On your network

The computer and the light have to be on the same network, and the light on its maker's Wi-Fi setup first.

| Brand | What it needs |
|---|---|
| Govee | A Wi-Fi model with **LAN Control**, turned on in the Govee Home app, in the light's settings. Models LumaSync does not know ask how many parts they have |
| Nanoleaf | Hold its power button for 5 to 7 seconds. Essentials have none: press **Connect to API** in the Nanoleaf app. Lights over Thread or Bluetooth are not found |
| WiZ | A bulb or lamp with colours. Newer ones need **Allow local control** in the WiZ app, under Settings, Security |
| Twinkly | Nothing. The Twinkly app is signed out while LumaSync uses the lights |
| Yeelight | A colour lamp that takes a live picture, with **LAN Control** turned on in the Yeelight app. The Cube is not supported |
| ESPHome | Its `wled` effect, switched on, with the light at full brightness. You type its address and number of LEDs |
| Tasmota and other DDP controllers | The DDP scheme, for up to 480 LEDs on Tasmota. You type the address and number of LEDs |
| sACN (E1.31) | You type the address, the first universe and the number of LEDs |

## On USB

| Brand | What it needs |
|---|---|
| Nanoleaf | The PC Screen Mirror strip or the Pegboard Desk Dock, with the Nanoleaf app closed |
| Skydimo | Nothing. A model LumaSync does not know asks for its number of LEDs |
| Lytmi, Beelight | Nothing |
| HyperSerial (AWA) | An ESP32 or Pico with that firmware, and its number of LEDs |
| TPM2 | A controller at 115200 baud, and its number of LEDs |
| SP616E | Press **M** on the box, then type its number of LEDs |

Close the maker's own program first: two programs that write to one light paint over each other.

## In your computer

| Brand | What it needs |
|---|---|
| ASUS, Gigabyte | A strip on an addressable header of the mainboard, on Windows or Linux, and its number of LEDs |
| Dynamic Lighting | A keyboard, mouse or lamp that Windows can light by itself. Turn **Use Dynamic Lighting on my devices** off in Windows' settings. Not on Linux |
| OpenRGB | OpenRGB running on this computer, with **Start Server** pressed on its SDK Server tab. It brings memory, graphics cards and other parts |

A light on a mainboard header draws its power from the board, so a very bright picture is dimmed.

## Where it stands

A strip of many zones follows the edge of the picture once it is placed in the **Room**. Until then the light takes its
colour from the whole picture. When you turn LumaSync off or forget the light, it goes back to what it showed before, where
it can say what that was.

## If it is not found or does not light

- The first time it looks for lights, Windows may ask whether LumaSync may communicate on your network. Allow it on private
  networks. Without that a Govee is found and does not light; its row then opens the right settings page.
- A guest network, and some routers, keep devices apart. Try with the computer and the light on the same Wi-Fi.
- A light that goes dark or shows the wrong colours: open its page under **Devices** and send a report. It is shown to you
  before you send it, and says nothing of who you are.
