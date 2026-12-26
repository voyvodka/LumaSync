# Philips Hue

LumaSync works with Philips Hue. It is not made or approved by Signify, the maker of Philips Hue.

**Before you start:** in Ambilight and in some effects the lights can change fast. That can cause discomfort and, in people
with photosensitive epilepsy, seizures. If you or someone in the room feels unwell, press **Off** at once and stop using it.
In Ambilight's settings on the Lights page, **Response → Subtle** makes the changes softer.

## What you need

- A square Hue Bridge or a Hue Bridge Pro on the same network as your computer. The first, round bridge and lights used over
  Bluetooth do not work.
- Colour lights that can be in an entertainment area. LumaSync makes the area itself; one from the Hue app works as well.

## Pair

1. The bridge turns up on the **Lights** page while you have no light, else under **Devices → Add a light**. LumaSync asks
   your own network for it. **Not in the list?** also asks Philips' service at `discovery.meethue.com`.
2. Press **Connect**, then the button on the bridge within a minute. LumaSync notices it by itself.
3. Press **Light it** beside your room. Its lights come on and follow the screen. LumaSync makes an entertainment area for it on
   the bridge, with ten lights at most. With a single room, or a single area for a screen, this step does itself.
4. Wrong room? Press **Change**. If LumaSync asks where a lamp is, say so, and press **Done**.

Bridge not found? Press **Not in the list?** and type its address. The Hue app shows it in the bridge's settings.

## Good to know

- **When off** says what the lights do when you press Off: turn off, or go back to how they were. Quitting LumaSync
  puts them back; after a crash, or with a bridge that answers slowly, some can keep the colour LumaSync gave them.
- **Colour** on the bridge's page evens out the lights against each other. It is one setting for Hue and strips alike;
  **Adjust → Reset to defaults** takes an old one away.
- With more than one screen, choose the one to follow under **Followed screen**, at the foot of Outputs on the Lights page.
- One app at a time can use an entertainment area. Stop Hue Sync or a game that uses it.
- Place your lights in **Room** if they should follow the part of the picture they stand next to.
- LumaSync keeps the bridge's keys in the system keychain. To take them away, press **…** beside the bridge, then
  **Forget**. The bridge still lists LumaSync; remove it there at
  [account.meethue.com/apps](https://account.meethue.com/apps).

## If something goes wrong

| You see | Do this |
|---|---|
| No light that can join | Those lights cannot follow the screen. It takes Hue colour lights |
| Timed out | Press **Try again**, then the button on the bridge within a minute |
| Area in use | Stop the other app. The page updates by itself |
| Key refused | Press **Re-pair**, then the button on the bridge |
| Unreachable | Check the bridge's power and network. If its address changed, type the new one; the pairing stays |
| A light follows the wrong part of the picture | Check where it stands in **Room**, and which area is chosen |
