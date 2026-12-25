export default {
  title: "Settings",
  pages: {
    general: "General",
    appearance: "Appearance",
    updates: "Updates",
    help: "Help",
    about: "About",
  },
  help: {
    guide: {
      label: "Setup guide",
      description: "The first-run steps: connect a light, set up the LEDs, turn on Ambilight.",
      action: "Show again",
      shown: "The guide is back at the top of the window",
      alreadyDone: "Every step is already done — there's nothing left to show",
    },
    guides: {
      label: "Guides",
      description: "How to install LumaSync, set up each kind of light and fix common problems, on GitHub.",
      action: "Read",
    },
    logs: {
      label: "Log folder",
      description: "LumaSync's log files, for a bug report. They stay on this computer unless you share them.",
      action: "Open folder",
      error: "Couldn't open the log folder",
    },
    diagnostics: {
      label: "Diagnostics",
      description:
        "Copies the app version, your system and what is connected, for a bug report. No addresses, device ids or keys, and nothing is sent.",
      action: "Copy",
      copied: "Copied",
    },
    issue: {
      label: "Report an issue",
      description:
        "Opens a new GitHub issue in your browser with the app version and system filled in. Nothing is sent until you submit it there.",
      action: "Report",
    },
    discussions: {
      label: "Questions and ideas",
      description: "Ask, suggest or show your setup in GitHub Discussions.",
      action: "Discussions",
    },
    shortcuts: {
      show: "Show",
      label: "Keyboard shortcuts",
      zoomIn: "Make the interface larger",
      zoomOut: "Make the interface smaller",
      zoomReset: "Interface at normal size",
    },
  },
  language: {
    label: "Interface language",
  },
  about: {
    tagline: "Screen-synced ambient lighting",
    local: "Your screen is processed on this computer and never uploaded. LumaSync goes online only for updates and to find a Hue Bridge. It is not made or approved by Signify, the maker of Philips Hue.",
    copyVersion: "Copy version",
    copied: "Copied",
    site: "Website",
    source: "Source",
    notes: "Release notes",
    license: "GPL-3.0 licence",
  },
  nav: {
    switchToCompact: "Compact window",
    compact: "Compact",
    backToCompact: "Back to the Compact window",
    switchToFull: "Full window",
    sections: {
      lights: "Lights",
      devices: "Devices",
      system: "Settings",
      "room-map": "Room",
    },
  },
  startupTray: {
    launchAtLogin: "Start at login",
    readError: "Couldn't read whether LumaSync launches at login",
    writeError: "Couldn't change launch at login — try again",
  },
  launchLights: {
    label: "When LumaSync starts",
    hint: "What the lights do when LumaSync starts, at login included.",
    resume: "Last mode",
    off: "Lights off",
  },
  awayLights: {
    label: "Off when locked or asleep",
    hint: "Locking the computer, putting it to sleep or turning its display off puts the lights out; coming back brings back what ran. macOS and Windows.",
  },
  closeAction: {
    label: "Close button",
    hint: "What closing the window does. Running in the background keeps its icon in the menu bar (the notification area on Windows); quitting stops the lights.",
    tray: "Keep running",
    quit: "Quit",
  },
  notifications: {
    label: "Notifications",
    hint: "System notifications, such as a choice from the icon's menu that failed while the window was hidden.",
  },
  uiZoom: {
    label: "Interface size",
    hint: "Scales the main window and the test picture bar. The compact window grows with it; the full window only when it would be too small. ⌘/Ctrl and + − 0 change it too.",
    p90: "90%",
    p100: "100%",
    p110: "110%",
    p125: "125%",
  },
  motion: {
    label: "Reduce motion",
    hint: "Turns animations down in every LumaSync window. Off, your system's setting applies.",
  },
  nerdStats: {
    label: "Live stats",
    description: "Show the frame rate beside your lights, and live output numbers here. Off saves a little work.",
  },
};
