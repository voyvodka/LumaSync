# Copyright and licence

LumaSync — copyright © 2026 voyvodka.

LumaSync is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as
published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. The
full text is in [LICENSE](LICENSE).

It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

## Additional permission for the Windows build

Additional permission under GNU GPL version 3 section 7: if you modify this Program, or any covered work, by linking or
combining it with the Microsoft WebView2 loader or the Microsoft Visual C++ runtime libraries (or a modified version of
those libraries), containing parts covered by the terms of their own licences, the licensors of this Program grant you
additional permission to convey the resulting work.

## Earlier versions

Versions 1.0.3 to 1.5.5-rc.6 were released under the MIT License and stay available under it. So does any other code that
was published in the public repository with the MIT License before this change, including the branch `feat/light-engine` up
to commit bc68932f. Code first published after that is under the licence above.

## Name and logo

The GNU GPL covers the whole program, the icon files included. Under section 7(e) of the GPL, no rights are granted under
trademark law to use the name LumaSync, its logo or its icon as a trademark. You may say that your work is based on
LumaSync. As a request, not a condition: please publish a changed version under a name and an icon of its own.

## Third-party parts

Libraries and fonts inside LumaSync keep their own licences. IBM Plex is under the SIL Open Font License 1.1.

`THIRD-PARTY-NOTICES.txt` lists every one of them with its copyright lines, its licence text and where its source is. It is
made for each installer and is not kept in the repository. In an installed copy it is beside this file:

| System | Folder |
|---|---|
| Windows | where LumaSync is installed, beside `lumasync.exe` |
| macOS | `LumaSync.app/Contents/Resources` (Control-click the app, then **Show Package Contents**) |
| Linux | `/usr/lib/LumaSync`; for the AppImage run it with `--appimage-extract`, then `squashfs-root/usr/lib/LumaSync` |

The AppImage also carries libraries of Ubuntu, some of them under the GNU GPL and LGPL. They are listed, with their exact
versions and where their source is, in `LumaSync_<version>_amd64.AppImage-libraries.txt` beside it on the release page.

## Source code

The page of each [release](https://github.com/voyvodka/LumaSync/releases) says where the source of exactly that version is.
