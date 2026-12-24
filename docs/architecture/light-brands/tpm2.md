# TPM2

An open format for home-built controllers, 115 200 baud: `C9 DA`, how many bytes of colour follow, high
byte first, the colours, `36`. Read in [HyperHDR](https://github.com/awawa-dev/HyperHDR) and
[hyperion.ng](https://github.com/hyperion-project/hyperion.ng) (both MIT), and in WLED's receiver (EUPL,
facts only). It has no checksum and shares its USB ids with [`lumasync`](lumasync.md).

**WLED counts it wrong.** It divides the two length bytes by three one by one: 100 LEDs are 300 bytes,
`01 2C`, which gives 85 and 14. The last LED keeps its colour, and its three bytes are then read as
commands. `B0` to `B7` among them change the speed of the port, so one such colour in the last LED ends
the connection. This happens for 86 to 255 LEDs, 342 to 511, and so on. In those cases one black LED is added
at the end: WLED shows all real ones and three zeros mean nothing to it. A controller that counts right
gets one LED more than it has.

`C9 AA` is a ping that WLED answers with `AC`. Not every controller does, so none is asked. For WLED over
USB, [`adalight`](adalight.md) is the plainer choice: its count is right and it is as fast.

The long frame in the test is from the tests of [Ulukun](https://github.com/hasankaraibis/Ulukun) (GPL,
facts only).

**WLED leaves the stream 2.5 s after the last frame**, unless the user set another time, and shows its own
light again. So 500 ms between still pictures is enough, and an Off lasts only when WLED's own light is off
too. The same holds for Adalight's frames.

Only a real controller shows whether one with a fixed buffer minds the added LED, and how long one without
WLED keeps its last picture.
