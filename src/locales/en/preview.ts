export default {
  tray: {
    show: "Show LEDs on Screen",
  },
  switch: {
    label: "Show on screen",
    hint: "See your LEDs on the screen, with test pictures",
    held: "LED Setup shows its own LEDs. These come back when you close it.",
  },
  bar: {
    label: "LEDs on the screen",
    pictures: "Pictures",
    drag: "Drag to move",
    close: "Turn off",
    ledsHeld: "The LEDs cannot be on screen while Ambilight runs.",
  },
  lights: {
    off: "Lights are off",
    strip: {
      notConnected: "Strip not connected",
      noLeds: "The strip has no LEDs set up",
      leftOut: "Strip is not lit",
      lit: "Strip is lit",
    },
    hue: {
      notConnected: "Hue not connected",
      leftOut: "Hue is not lit",
      lit: "Hue is lit",
    },
  },
  twin: {
    ariaLabel: "LED strip digital-twin overlay",
  },
  pictures: {
    label: "Test pictures",
    own: "Your screen",
    names: {
      edgeTour: "Edge tour",
      spiral: "Spiral",
      sunset: "Sunset",
      colorFields: "Colour fields",
      letterbox: "Letterbox",
      latency: "Latency",
    },
    stop: "Stop {{name}}",
    playing: "Your lights show this",
    stopPlaying: "Stop",
  },
  latency: {
    label: "Pipeline delay",
    about: "About pipeline delay",
    info: "From the moment a frame is captured to the moment its colours have gone out to the lights, as the median of the last flips. For a USB strip this includes the time on the cable. The display's and the lights' own delays are not included, nor Hue's stream, which sends every 50 ms.",
    measuring: "Measuring…",
    unseen: "No flip has reached the lights yet",
    value: "{{ms}} ms",
  },
  status: {
    PREVIEW_CLOSE_FAILED: "A preview window could not be closed.",
    PREVIEW_SCENE_NO_OUTPUT: "No light to show it on. Check the strip's or the Hue bridge's connection.",
    PREVIEW_SCENE_CAPTURE_DENIED: "Screen recording is off, so Ambilight cannot see the picture.",
    PREVIEW_SCENE_START_FAILED: "The picture could not start. Your lights are as they were.",
    PREVIEW_DISPLAY_NOT_FOUND: "The screen the picture would be on is gone.",
    PREVIEW_RESTORE_FAILED: "Your lights could not go back to their mode.",
  },
};
