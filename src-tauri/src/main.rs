// SPDX-License-Identifier: GPL-3.0-or-later
// Additional permission under GPL section 7: see NOTICE.md.

// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    lumasync_lib::run()
}
