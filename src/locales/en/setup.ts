export default {
  title: "Your lights",
  light: "Light it",
  lightNamed: "Light it: {{name}}",
  connect: "Connect",
  connectNamed: "Connect: {{name}}",
  againNamed: "Try again: {{name}}",
  opening: "Opening…",
  notAdded: "Not added",
  searching: "Searching…",
  back: "Back",
  noLights: "No lights, see the room",
  row: {
    usb: "USB device",
    justPlugged: "Just plugged in",
    onNetwork: "On your network",
  },
  missing: {
    usb: {
      title: "Plug in the USB cable",
      text: "Not one that only charges",
    },
    hue: "Plug in the Hue Bridge",
    wled: "Turn WLED on",
    sameNetwork: "On the same network as this computer",
  },
  askNetwork: {
    title: "Search the network",
    what: "Philips Hue and WLED. macOS may ask about it.",
  },
  search: {
    failed: "The search didn't run",
    unsupported: "This computer can't search the network",
    again: "Search again",
  },
  notInList: {
    open: "Not in the list?",
    title: "Not in the list",
  },
  address: {
    label: "Address",
    placeholder: "Address, e.g. 192.168.1.50",
    ask: "Search",
    hint: "WLED shows its address on its Info page, the Hue app in the settings of the Hue Bridge.",
    nobody: "No light answers at this address. Is it on, and on this network?",
  },
  unknown: {
    title: "Unknown USB device",
    refused: "this board isn't supported",
  },
  same: {
    question: "Is this “{{name}}”?",
    usb: "It is unplugged.",
    wled: "It doesn't answer.",
    noController: "It has no controller.",
    yes: "Yes",
    no: "No, a new one",
  },
  goesOff: {
    one: "Turn “{{name}}” off?",
    oneWled: "Only one WLED device can light for now.",
    yes: "Turn off",
  },
  replaceBridge: {
    question: "Replace your Hue Bridge?",
    why: "LumaSync uses one at a time.",
    yes: "Replace",
    running: "Turn Hue off first",
  },
  bridge: {
    title: "Philips Hue",
    press: "Press the button on the Hue Bridge",
  },
};
