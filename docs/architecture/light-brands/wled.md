# WLED

What the app knows about WLED is in [`device-output.md`](../device-output.md). Here only what the driver
decides:

- **Two formats, two ports.** DDP goes to 4048; DRGB, and DNRGB above 490 LEDs, to 21324. The driver
  names the second in `Look::port`.
- **16 ms between two frames, and a new picture after 8,** or after the 30 µs an LED that the strip needs to
  show the last one, if that is longer: the app's own numbers ([`output-timing.md`](../output-timing.md)).
- The push flag stands on the last DDP packet alone. WLED shows the frame when it sees it.
- The count is the layout's. WLED drops what lies past its end.
- There is no `Before`: when the stream ends WLED goes back to its own effect. Off needs `on: false`, or
  that effect would come on after an Off.
- Any answer to `/json/info` is a sign of life, whatever it says. A controller busy with a long strip
  answers 503 and still takes frames, so it opens with the count set by hand or the last known one.
- Its mDNS record carries the MAC (`mac=`), the same as `/json/info`, so a device is known before it is
  asked.
