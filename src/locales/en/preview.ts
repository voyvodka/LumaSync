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
    PREVIEW_SCENE_NO_OUTPUT: "Nothing to light: connect a strip or WLED panel, or start Hue first.",
    PREVIEW_SCENE_CAPTURE_DENIED: "Screen recording is off, so Ambilight cannot see the picture.",
    PREVIEW_SCENE_START_FAILED: "The picture could not start. Your lights are as they were.",
    PREVIEW_SCENE_TEST_PATTERN_ACTIVE: "A test is running in LED Setup or Devices. Stop it first.",
    PREVIEW_DISPLAY_NOT_FOUND: "The screen the picture would be on is gone.",
    PREVIEW_RESTORE_FAILED: "Your lights could not go back to their mode.",
  },
};
