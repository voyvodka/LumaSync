//! The native items. `muda` belongs to the main thread: everything here is called there, and a call
//! made elsewhere would block until the main thread ran it, which a quit can hold.

use std::sync::{Mutex, MutexGuard};

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Runtime};

use super::bar::Shade;
use super::menu::{Change, Line, MenuView, Slot, BRIGHTNESS_STEPS, LIT_MODES};
use super::sign::{self, Sign};
use super::TRAY_ICON_ID;

pub(super) struct NativeItems<R: Runtime> {
    pub(super) menu: Menu<R>,
    open: MenuItem<R>,
    /// In the menu only while it says something, as is the rule under it.
    trouble: MenuItem<R>,
    trouble_rule: PredefinedMenuItem<R>,
    power: MenuItem<R>,
    modes: Vec<CheckMenuItem<R>>,
    scenes: Submenu<R>,
    /// As many as the list has.
    scene_items: Mutex<Vec<CheckMenuItem<R>>>,
    brightness: Submenu<R>,
    steps: Vec<CheckMenuItem<R>>,
    show_preview: CheckMenuItem<R>,
    close_overlays: MenuItem<R>,
    quit: MenuItem<R>,
}

fn plain<R: Runtime>(app: &AppHandle<R>, slot: Slot, line: &Line) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(app, slot.id(), &line.text, line.enabled, None::<&str>)
}

fn check<R: Runtime>(
    app: &AppHandle<R>,
    slot: Slot,
    line: &Line,
) -> tauri::Result<CheckMenuItem<R>> {
    CheckMenuItem::with_id(
        app,
        slot.id(),
        &line.text,
        line.enabled,
        line.checked.unwrap_or(false),
        None::<&str>,
    )
}

/// Linux scales the largest one to its panel. The bar of Windows is on the main display.
fn coloured<R: Runtime>(app: &AppHandle<R>, sign: Sign, bar: Option<Shade>) -> Image<'static> {
    let scale = if cfg!(target_os = "windows") {
        let main = app.primary_monitor().ok().flatten();
        main.map_or(1.0, |monitor| monitor.scale_factor())
    } else {
        f64::INFINITY
    };
    sign::in_colour(sign, sign::side_at(scale), bar)
}

/// The icon as it is first shown.
pub(super) fn with_sign<R: Runtime>(
    tray: TrayIconBuilder<R>,
    app: &AppHandle<R>,
    sign: Sign,
    bar: Option<Shade>,
) -> TrayIconBuilder<R> {
    if cfg!(target_os = "macos") {
        tray.icon_templated(sign::as_template(sign))
    } else {
        tray.icon(coloured(app, sign, bar))
    }
}

impl<R: Runtime> NativeItems<R> {
    pub(super) fn build(app: &AppHandle<R>, view: &MenuView) -> tauri::Result<Self> {
        let line = |slot: Slot| &view.lines[&slot];
        let plain = |slot| plain(app, slot, line(slot));
        let check = |slot| check(app, slot, line(slot));
        let checks = |slots: Vec<Slot>| {
            slots
                .into_iter()
                .map(check)
                .collect::<tauri::Result<Vec<_>>>()
        };
        let submenu = |slot: Slot| {
            let line = line(slot);
            Submenu::with_id(app, slot.id(), &line.text, line.enabled)
        };
        let items = Self {
            menu: Menu::new(app)?,
            open: plain(Slot::Open)?,
            trouble: MenuItem::with_id(app, Slot::Trouble.id(), "", true, None::<&str>)?,
            trouble_rule: PredefinedMenuItem::separator(app)?,
            power: plain(Slot::Power)?,
            modes: checks((0..LIT_MODES.len()).map(Slot::Mode).collect())?,
            scenes: submenu(Slot::Scenes)?,
            scene_items: Mutex::new(checks((0..view.scenes.len()).map(Slot::Scene).collect())?),
            brightness: submenu(Slot::Brightness)?,
            steps: checks((0..BRIGHTNESS_STEPS.len()).map(Slot::Step).collect())?,
            show_preview: check(Slot::ShowPreview)?,
            close_overlays: plain(Slot::CloseOverlays)?,
            quit: plain(Slot::Quit)?,
        };
        for scene in items.scene_items().iter() {
            items.scenes.append(scene)?;
        }
        for step in &items.steps {
            items.brightness.append(step)?;
        }
        let rule = || PredefinedMenuItem::separator(app);
        items.menu.append(&items.open)?;
        items.menu.append(&rule()?)?;
        items.menu.append(&items.power)?;
        for mode in &items.modes {
            items.menu.append(mode)?;
        }
        items.menu.append(&rule()?)?;
        items.menu.append(&items.scenes)?;
        items.menu.append(&items.brightness)?;
        items.menu.append(&rule()?)?;
        items.menu.append(&items.show_preview)?;
        items.menu.append(&items.close_overlays)?;
        items.menu.append(&rule()?)?;
        items.menu.append(&items.quit)?;
        Ok(items)
    }

    /// Under the first line and its rule.
    fn show_trouble(&self, line: &Line) -> tauri::Result<()> {
        self.trouble.set_text(&line.text)?;
        self.menu
            .insert_items(&[&self.trouble, &self.trouble_rule], 2)
    }

    fn scene_items(&self) -> MutexGuard<'_, Vec<CheckMenuItem<R>>> {
        self.scene_items
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn on_scene(
        &self,
        at: usize,
        change: impl FnOnce(&CheckMenuItem<R>) -> tauri::Result<()>,
    ) -> tauri::Result<()> {
        self.scene_items().get(at).map_or(Ok(()), change)
    }

    pub(super) fn make(&self, app: &AppHandle<R>, change: &Change) -> tauri::Result<()> {
        match change {
            Change::Text(slot, text) => match slot {
                Slot::Open => self.open.set_text(text),
                Slot::Trouble => self.trouble.set_text(text),
                Slot::Power => self.power.set_text(text),
                Slot::Mode(at) => self.modes[*at].set_text(text),
                Slot::Scenes => self.scenes.set_text(text),
                Slot::Scene(at) => self.on_scene(*at, |item| item.set_text(text)),
                Slot::Brightness => self.brightness.set_text(text),
                Slot::Step(at) => self.steps[*at].set_text(text),
                Slot::ShowPreview => self.show_preview.set_text(text),
                Slot::CloseOverlays => self.close_overlays.set_text(text),
                Slot::Quit => self.quit.set_text(text),
            },
            Change::Enabled(slot, enabled) => match slot {
                Slot::Open => self.open.set_enabled(*enabled),
                Slot::Trouble => self.trouble.set_enabled(*enabled),
                Slot::Power => self.power.set_enabled(*enabled),
                Slot::Mode(at) => self.modes[*at].set_enabled(*enabled),
                Slot::Scenes => self.scenes.set_enabled(*enabled),
                Slot::Scene(at) => self.on_scene(*at, |item| item.set_enabled(*enabled)),
                Slot::Brightness => self.brightness.set_enabled(*enabled),
                Slot::Step(at) => self.steps[*at].set_enabled(*enabled),
                Slot::ShowPreview => self.show_preview.set_enabled(*enabled),
                Slot::CloseOverlays => self.close_overlays.set_enabled(*enabled),
                Slot::Quit => self.quit.set_enabled(*enabled),
            },
            Change::Checked(slot, checked) => match slot {
                Slot::Mode(at) => self.modes[*at].set_checked(*checked),
                Slot::Scene(at) => self.on_scene(*at, |item| item.set_checked(*checked)),
                Slot::Step(at) => self.steps[*at].set_checked(*checked),
                Slot::ShowPreview => self.show_preview.set_checked(*checked),
                _ => Ok(()),
            },
            // Linux shows none.
            Change::Tooltip(_) if cfg!(target_os = "linux") => Ok(()),
            Change::Tooltip(text) => match app.tray_by_id(TRAY_ICON_ID) {
                Some(icon) => icon.set_tooltip(Some(text)),
                None => Ok(()),
            },
            Change::Sign(sign, bar) => match app.tray_by_id(TRAY_ICON_ID) {
                Some(icon) if cfg!(target_os = "macos") => {
                    icon.set_icon_templated(Some(sign::as_template(*sign)))
                }
                Some(icon) => icon.set_icon(Some(coloured(app, *sign, *bar))),
                None => Ok(()),
            },
            Change::Shown(line) => self.show_trouble(line),
            Change::Hidden => {
                self.menu.remove(&self.trouble)?;
                self.menu.remove(&self.trouble_rule)
            }
            Change::Added(at, line) => {
                let item = check(app, Slot::Scene(*at), line)?;
                self.scenes.append(&item)?;
                self.scene_items().push(item);
                Ok(())
            }
            Change::Gone(_) => match self.scene_items().pop() {
                Some(item) => self.scenes.remove(&item),
                None => Ok(()),
            },
        }
    }
}
