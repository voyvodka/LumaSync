# Adalight

`Ada`, the count less one high byte first, those two XOR `55`, then red, green, blue. No fourth byte, so
a strip with white LEDs still gets three, and no brightness, so the colours carry it. It shares its USB
ids with [`lumasync`](lumasync.md).

Brightness is applied to the light before it is rounded to a byte. The app's present encoder rounds first
and scales after, so between the two a value can differ by one.
