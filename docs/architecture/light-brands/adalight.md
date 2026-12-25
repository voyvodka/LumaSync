# Adalight

`Ada`, the count less one high byte first, those two XOR `55`, then red, green, blue. No fourth byte, so
a strip with white LEDs still gets three, and no brightness, so the colours carry it. It shares its USB
ids with [`lumasync`](lumasync.md).

Brightness is applied to the light before it is rounded to a byte, as the app does it.

Above 115,200 baud the board gets time to show a frame, 30 µs an LED and 0.3 ms: 164 LEDs at 500,000 are sent
every 15.4 ms and not every 10.2. The common sketches switch their interrupts off meanwhile and would lose what
arrives.
