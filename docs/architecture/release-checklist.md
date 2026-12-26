# Release checklist

What to set up once, what to do for each release, and what to do when one goes wrong. The reasons are in
[`build-and-release.md`](build-and-release.md).

## Set up once, before the first tag

Only an administrator of the repository can do this. Until it is done a tag stops in *Release gates*,
before anything is built; a run started by hand only warns.

1. **Create the environment.** Settings → Environments → New environment, named exactly `release-signing`.
   - *Required reviewers*: on, with the maintainer. *Prevent self-review*: off while there is one maintainer,
     who would otherwise wait for an approval nobody can give.
   - *Deployment branches and tags*: "Selected branches and tags", then one rule of type **Tag** with the
     pattern `v*.*.*`. The form starts on *Branch*: with that type GitHub turns the signing job away. No
     other rule; the check before the build refuses both mistakes.
2. **Put the updater key into that environment**, not into the repository's secrets. The values come from the
   original key file and its password: GitHub never shows a stored secret again.

   ```
   gh secret set UPDATER_SIGNING_KEY --env release-signing < path/to/updater.key
   gh secret set UPDATER_SIGNING_KEY_PASSWORD --env release-signing
   ```

   It has to be the key that belongs to `plugins.updater.pubkey` in `tauri.conf.json`. Every installed copy
   trusts only that one. A different key is noticed before the draft is made, and nothing is published.
3. **After the first release that used it**, delete the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Nothing reads them any more, but every workflow could.

Leave GitHub's *immutable releases* off: the beta feed replaces a file in a published release.

## Try the installers without a tag

Actions → Release → *Run workflow*, or `gh workflow run release.yml --ref <branch>`. GitHub offers it once the
workflow with this trigger is on `main`.

- It builds, checks and launches on all three systems, and leaves `installers-Windows`, `installers-macOS` and
  `installers-Linux` on the run's page for seven days. It signs nothing and creates no tag, draft or release.
- They carry the version of the tree. A copy installed from them is a normal install that updates itself.
- CI launches the program, never the installers. Install the `.msi`, the `-setup.exe`, the `.dmg` and the
  `.deb` by hand, once over the last stable version with real settings.

Run it after any change to the workflow, the shared setup actions, the Tauri packages or the build image, and
on the commit that will be tagged.

## Each release

1. `main` is green, and every device check that a merged change left open is done. `check:i18n` lists no German
   or French text as missing or outdated ([`languages.md`](languages.md)).
2. Bump the four versions and `Cargo.lock`. A candidate reads `X.Y.Z-rc.N` in three of them and `X.Y.Z` in
   `bundle.windows.wix.version`; **a stable release has no suffix left anywhere**. In `SECURITY.md` the range
   beside the version has to hold it: `2.0.x (current: 2.0.0)`.
3. Write the changelog: `## [X.Y.Z]` against the last stable version, and for a candidate `## [X.Y.Z-rc.N]`
   under it. The stable release gets its date and drops the candidate's section.
4. `bun run verify:version-parity`, `bun run check:all`, `bun run test`. Merge the pull request on green CI.
5. Start the release workflow by hand on that commit, and install what it leaves. **On a Mac, look through the
   installed app**: every page, the switch between compact and full from each of them, and the 3D room. No check
   does it: see "Nobody opens the built app any more" in [`testing-and-verification.md`](testing-and-verification.md).
6. Keep the beta feed that is live now, in case it has to come back:
   `gh release download beta-channel -p latest-beta.json -O latest-beta.before.json`
7. Tag the squash commit on `main` and push the tag: `git tag -a vX.Y.Z -m "LumaSync vX.Y.Z"`.
8. **Approve *Sign the updates*** on the run's page when the build is done. Within seven days: then the
   installers are gone. Before approving, check that the tag and the commit are the ones you meant.
9. Look at the result: 15 files, the notes with the line about the source at the end, *Pre-release* for a candidate, *Latest* for a stable version.
10. Update an installed copy from the version before, on each system. On Windows once from the MSI and once
    from the setup.

**Keep the tag and GitHub's source archives for as long as an installer of that version can be downloaded**, and the
AppImage's `-libraries.txt` with the AppImage. The GPL asks for the source as long as the program is offered. To
take a version away, delete its installers first, then the tag. Once a year, open a few of the Launchpad addresses in
the list of the oldest AppImage still offered: if one is gone, take that AppImage down or publish the source beside it.

A candidate reaches only copies on the beta channel. `1.5.5-rc.6` and older follow it only when Beta was
chosen in Settings; later candidates do by default.

## When it goes wrong

**Until *Refresh the beta channel feed* has run nobody sees anything**: a draft is in no feed. After that step
beta copies are offered the new version, and its files can be downloaded only once *Publish the release*,
the next step, is done too.

- *Publish the release* failed: re-run the failed job at once. If the release is not going out after all, put the
  beta feed back first, as in step 2 of the next list. Beta copies get a failed download until then.
- A runner or the network failed: re-run the failed jobs. The draft is filled again.
- The code or a version is wrong: **first cancel the run, or reject it if it waits for approval.** A run left
  waiting also holds back a new one for the same tag. Then fix it by pull request and take the next number. A
  stable number can be tagged again only while nothing was published, the beta feed included: delete the draft
  and the tag first.
- *Verify the tag is still the newest and unmoved* failed: a newer version was tagged during the wait, or the
  tag was deleted or set again. Nothing was published and that run cannot be used any more.
- *Verify the signing environment* failed: the message names what is missing in the setup above.
- *Write the updater feed* failed: the key is not the one the app ships, or a file changed after it was signed.

**After it, an installed version cannot be taken back.** The updater never goes down in version.

1. Stop the offer: `gh release edit vPREVIOUS --latest` points the stable feed at the release before. This
   follows from how the address resolves and has not been tried.
2. Beta: rename the copy from step 6 to `latest-beta.json`, then
   `gh release upload beta-channel latest-beta.json --clobber`.
3. Say it at the top of the release notes, with what to do by hand, and ship the next patch.

## When a Windows certificate exists

**The job signs the installers, not the program inside them.** The installed `lumasync.exe` stays unsigned, so
Smart App Control or an allow-list can still block it. The program can only be signed while the installers are
made: see `build-and-release.md`.

1. Replace the step *Sign the installers* in `codesign-windows` with the provider's. It signs the files in `out`
   in place and leaves their names alone; the next step fails on any file without a valid signature.
2. Give its credentials an environment of their own, never `release-signing`.
3. Set the repository variable `WINDOWS_CODESIGN` to `on`.
4. Install the result from the MSI and from the setup, and read what the installed program carries:
   `Get-AuthenticodeSignature <install folder>\lumasync.exe`. Until it says `Valid`, do not call the app signed.

The updater signature is made after it, over the signed files, without further change.
