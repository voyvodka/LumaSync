/**
 * Where Settings → Help sends the user. Each is opened by the opener plugin's
 * `<a target="_blank">` handler, so each must stay inside the `opener:allow-open-url`
 * scope in `src-tauri/capabilities/default.json`.
 *
 * Nothing here sends anything: the issue link only pre-fills a form in the
 * user's browser, where they read, edit and submit it — or close the tab.
 */

import { REPO_URL } from "@/shared/lib/issueReport";

export { buildIssueReportUrl, detectOsName, REPO_URL, type OsName } from "@/shared/lib/issueReport";

export const SITE_URL = "https://lumasync.app";
/** The user guides' index. English, as the repository is. */
export const GUIDES_URL = `${REPO_URL}/blob/main/docs/guide/README.md`;
export const DISCUSSIONS_URL = `${REPO_URL}/discussions`;

/** The release page of the running build; tags are `v` + the version, prereleases included. */
export function releaseNotesUrl(appVersion: string): string {
  return `${REPO_URL}/releases/tag/v${appVersion}`;
}

/** Copyright, licence, no warranty and where the third-party notices are, as they were for the running
 *  build: `main` may carry a later version. It links the licence's full text. */
export function licenseUrl(appVersion: string): string {
  return `${REPO_URL}/blob/v${appVersion}/NOTICE.md`;
}
