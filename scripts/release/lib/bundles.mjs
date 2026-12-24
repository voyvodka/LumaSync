// The one list of files a release carries. Collecting, signing and the updater feed
// all read it, so a bundle cannot be in one and missing from another.

const release = "src-tauri/target/release/bundle";
const universal = "src-tauri/target/universal-apple-darwin/release/bundle";

/** `{v}` is the full version. `from` is what the bundler writes, `keys` are the feed entries that
 *  point at the file; a file without `keys` is for people only and gets no updater signature. */
const BUNDLES = [
  {
    os: "macOS",
    from: `${universal}/macos/LumaSync.app.tar.gz`,
    file: "LumaSync_{v}_universal.app.tar.gz",
    keys: [
      "darwin-aarch64",
      "darwin-x86_64",
      "darwin-universal",
      "darwin-aarch64-app",
      "darwin-x86_64-app",
      "darwin-universal-app",
    ],
  },
  { os: "macOS", from: `${universal}/dmg/LumaSync_{v}_universal.dmg`, file: "LumaSync_{v}_universal.dmg" },
  {
    os: "Linux",
    from: `${release}/appimage/LumaSync_{v}_amd64.AppImage`,
    file: "LumaSync_{v}_amd64.AppImage",
    keys: ["linux-x86_64", "linux-x86_64-appimage"],
  },
  {
    // Written by appimage-libraries.mjs. The notes link it, so it is published or nothing is.
    os: "Linux",
    from: `${release}/appimage/LumaSync_{v}_amd64.AppImage-libraries.txt`,
    file: "LumaSync_{v}_amd64.AppImage-libraries.txt",
  },
  {
    os: "Linux",
    from: `${release}/deb/LumaSync_{v}_amd64.deb`,
    file: "LumaSync_{v}_amd64.deb",
    keys: ["linux-x86_64-deb"],
  },
  {
    os: "Linux",
    from: `${release}/rpm/LumaSync-{v}-1.x86_64.rpm`,
    file: "LumaSync-{v}-1.x86_64.rpm",
    keys: ["linux-x86_64-rpm"],
  },
  {
    // The plain key stays on the MSI: a copy that cannot tell how it was installed reads it.
    os: "Windows",
    from: `${release}/msi/LumaSync_{v}_x64_en-US.msi`,
    file: "LumaSync_{v}_x64_en-US.msi",
    keys: ["windows-x86_64", "windows-x86_64-msi"],
  },
  {
    // Copies installed with it ask for their own key; without one they would get the MSI beside it.
    os: "Windows",
    from: `${release}/nsis/LumaSync_{v}_x64-setup.exe`,
    file: "LumaSync_{v}_x64-setup.exe",
    keys: ["windows-x86_64-nsis"],
  },
];

export function bundlesFor(version) {
  const fill = (pattern) => pattern.replaceAll("{v}", version);
  return BUNDLES.map(({ os, from, file, keys = [] }) => ({ os, from: fill(from), file: fill(file), keys }));
}
