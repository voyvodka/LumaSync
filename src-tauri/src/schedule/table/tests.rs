//! The clock's rules, by a clock that is handed in and a zone that changes to summer time and back.

use chrono::{
    DateTime, FixedOffset, MappedLocalTime, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta,
    TimeZone, Utc,
};

use super::{Due, Table};
use crate::app_light::saved::AppLight;
use crate::commands::lighting_mode::LightingModeKind;
use crate::schedule::saved::{Entry, Note};

/// Central Europe in 2026: forward on 29 March at 02:00, back on 25 October at 03:00.
#[derive(Clone, Copy, Debug)]
struct Europe;

const HOUR: i32 = 3600;

fn at(text: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
}

impl TimeZone for Europe {
    type Offset = FixedOffset;

    fn from_offset(_: &FixedOffset) -> Self {
        Self
    }

    fn offset_from_local_date(&self, _: &NaiveDate) -> MappedLocalTime<FixedOffset> {
        unreachable!("the schedule asks for times")
    }

    fn offset_from_local_datetime(&self, local: &NaiveDateTime) -> MappedLocalTime<FixedOffset> {
        let (winter, summer) = (offset(1), offset(2));
        let is = |offset: FixedOffset| self.offset_from_utc_datetime(&(*local - offset)) == offset;
        match (is(summer), is(winter)) {
            (true, true) => MappedLocalTime::Ambiguous(summer, winter),
            (true, false) => MappedLocalTime::Single(summer),
            (false, true) => MappedLocalTime::Single(winter),
            (false, false) => MappedLocalTime::None,
        }
    }

    fn offset_from_utc_date(&self, _: &NaiveDate) -> FixedOffset {
        unreachable!("the schedule asks for times")
    }

    fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> FixedOffset {
        let summer = at("2026-03-29 01:00")..at("2026-10-25 01:00");
        offset(if summer.contains(utc) { 2 } else { 1 })
    }
}

fn offset(hours: i32) -> FixedOffset {
    FixedOffset::east_opt(hours * HOUR).unwrap()
}

fn utc(text: &str) -> DateTime<Utc> {
    at(text).and_utc()
}

/// Local time, for a day whose hours come once.
fn local(text: &str) -> DateTime<Utc> {
    let there = Europe.from_local_datetime(&at(text)).unwrap();
    there.with_timezone(&Utc)
}

fn entry(id: &str, time: &str, days: &[u32]) -> Entry {
    Entry {
        id: id.to_string(),
        on: true,
        time: NaiveTime::parse_from_str(time, "%H:%M").unwrap(),
        days: days.to_vec(),
        light: Some(AppLight::Kind(LightingModeKind::Off)),
        lights: None,
    }
}

const EVERY_DAY: [u32; 7] = [1, 2, 3, 4, 5, 6, 7];

fn table(list: Vec<Entry>, looked_at: DateTime<Utc>) -> Table {
    let mut table = Table::default();
    let note = Note {
        looked_at: Some(looked_at),
        ..Note::default()
    };
    table.begin(list, note, looked_at);
    table
}

fn id(due: Option<Due>) -> Option<String> {
    due.map(|due| due.entry.id)
}

/// Every minute from `from` until `to`, as its thread looks: when something was due.
fn runs(table: &mut Table, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<DateTime<Utc>> {
    let mut now = from;
    let mut ran = Vec::new();
    while now <= to {
        if table.claim(&Europe, now).is_some() {
            ran.push(now);
        }
        now += TimeDelta::minutes(1);
    }
    ran
}

#[test]
fn it_runs_at_its_local_time_on_its_days_in_winter_and_in_summer() {
    // 27 March 2026 is a Friday.
    let from = local("2026-03-27 12:00");
    let mut table = table(vec![entry("night", "23:00", &[5, 1])], from);

    let ran = runs(&mut table, from, local("2026-03-31 12:00"));

    assert_eq!(ran, [utc("2026-03-27 22:00"), utc("2026-03-30 21:00")]);
}

#[test]
fn a_time_that_summer_time_skips_runs_right_after_the_gap() {
    let from = local("2026-03-29 00:00");
    let mut table = table(vec![entry("night", "02:30", &EVERY_DAY)], from);

    let ran = runs(&mut table, from, local("2026-03-29 12:00"));

    assert_eq!(ran, [utc("2026-03-29 01:00")], "03:00 in summer time");
}

#[test]
fn a_time_that_comes_twice_runs_once() {
    let from = local("2026-10-25 00:00");
    let mut table = table(vec![entry("night", "02:30", &EVERY_DAY)], from);

    let ran = runs(&mut table, from, local("2026-10-25 12:00"));

    assert_eq!(ran, [utc("2026-10-25 00:30")]);
}

#[test]
fn a_clock_that_is_set_back_runs_nothing_again() {
    let from = local("2026-06-01 22:59");
    let mut table = table(vec![entry("night", "23:00", &EVERY_DAY)], from);
    assert!(table.claim(&Europe, local("2026-06-01 23:00")).is_some());

    assert!(table.claim(&Europe, local("2026-06-01 22:00")).is_none());
    assert!(table.claim(&Europe, local("2026-06-01 23:01")).is_none());
    assert!(table.claim(&Europe, local("2026-06-02 23:00")).is_some());
}

/// The computer was off, or the thread did not come round: a few minutes late counts, more does not.
#[test]
fn a_missed_time_counts_for_five_minutes() {
    let list = vec![
        entry("evening", "19:00", &EVERY_DAY),
        entry("night", "23:00", &EVERY_DAY),
    ];
    let quit = local("2026-06-01 18:00");

    let mut soon = table(list.clone(), quit);
    assert_eq!(
        id(soon.claim(&Europe, local("2026-06-01 23:04"))).as_deref(),
        Some("night")
    );
    let mut late = table(list, quit);
    assert_eq!(id(late.claim(&Europe, local("2026-06-01 23:06"))), None);
    assert_eq!(
        id(late.claim(&Europe, local("2026-06-01 23:07"))),
        None,
        "nor the one before it"
    );
}

/// Asleep or locked is the same: the last one due since the user left is for the return.
#[test]
fn for_a_user_who_is_away_the_last_one_is_due_at_any_age() {
    let list = vec![
        entry("evening", "19:00", &EVERY_DAY),
        entry("night", "23:00", &EVERY_DAY),
    ];
    let mut table = table(list, local("2026-06-01 18:00"));
    table.is_away = true;

    let due = table.claim(&Europe, local("2026-06-02 08:00"));

    assert_eq!(id(due).as_deref(), Some("night"));
}

#[test]
fn of_two_at_the_same_minute_the_later_in_the_list_runs() {
    let list = vec![
        entry("first", "23:00", &EVERY_DAY),
        entry("second", "23:00", &EVERY_DAY),
    ];
    let mut table = table(list, local("2026-06-01 22:59"));

    let due = table.claim(&Europe, local("2026-06-01 23:00"));

    assert_eq!(id(due).as_deref(), Some("second"));
    assert!(table.claim(&Europe, local("2026-06-01 23:01")).is_none());
}

#[test]
fn a_list_that_is_saved_after_its_time_runs_nothing_of_the_past() {
    let mut table = table(Vec::new(), local("2026-06-01 20:00"));
    let now = local("2026-06-01 23:02");

    table.replace(vec![entry("night", "23:00", &EVERY_DAY)], now);

    assert!(table.claim(&Europe, now).is_none());
    assert!(table.claim(&Europe, local("2026-06-01 23:03")).is_none());
}

/// It ran at 23:00, the user chose another light and restarted the app within the five minutes.
#[test]
fn a_restart_does_not_run_an_entry_again() {
    let list = vec![entry("night", "23:00", &EVERY_DAY)];
    let mut before = table(list.clone(), local("2026-06-01 22:59"));
    assert!(before.claim(&Europe, local("2026-06-01 23:00")).is_some());

    let now = local("2026-06-01 23:02");
    let mut after = Table::default();
    after.begin(list, before.note(), now);

    assert!(after.claim(&Europe, now).is_none());
}

/// A note from a time that has not come yet, by a clock that ran ahead.
#[test]
fn a_note_from_the_future_holds_nothing_up() {
    let mut table = table(
        vec![entry("night", "23:00", &EVERY_DAY)],
        local("2027-01-01 00:00"),
    );
    assert!(table.claim(&Europe, local("2026-06-01 22:59")).is_none());
    assert!(table.claim(&Europe, local("2026-06-01 23:00")).is_some());
}

#[test]
fn one_that_waits_is_tried_again_until_the_user_chooses() {
    let mut table = table(
        vec![entry("night", "23:00", &EVERY_DAY)],
        local("2026-06-01 22:59"),
    );
    let due = table.claim(&Europe, local("2026-06-01 23:00")).unwrap();
    table.wait_with(due);

    let again = table.claim(&Europe, local("2026-06-01 23:40")).unwrap();
    table.wait_with(again);
    let mut restarted = Table::default();
    restarted.begin(
        vec![entry("night", "23:00", &EVERY_DAY)],
        table.note(),
        local("2026-06-01 23:01"),
    );
    assert!(
        restarted
            .claim(&Europe, local("2026-06-01 23:01"))
            .is_some(),
        "it was not done"
    );
    assert!(table.drop_waiting());
    assert!(table.claim(&Europe, local("2026-06-01 23:41")).is_none());
}

/// It ran, or was left out, and then the user gives it a later time the same evening.
#[test]
fn an_entry_that_ran_runs_again_at_the_later_time_it_is_given() {
    for looked in ["2026-06-01 23:00", "2026-06-01 23:10"] {
        let mut table = table(
            vec![entry("night", "23:00", &EVERY_DAY)],
            local("2026-06-01 22:59"),
        );
        let _ = table.claim(&Europe, local(looked));

        table.replace(
            vec![entry("night", "23:30", &EVERY_DAY)],
            local("2026-06-01 23:15"),
        );

        assert!(table.claim(&Europe, local("2026-06-01 23:30")).is_some());
    }
}

#[test]
fn a_clock_that_is_set_back_past_two_entries_runs_neither_again() {
    let list = vec![
        entry("evening", "22:00", &EVERY_DAY),
        entry("night", "23:00", &EVERY_DAY),
    ];
    let mut before = table(list.clone(), local("2026-06-01 21:59"));
    assert!(before.claim(&Europe, local("2026-06-01 22:00")).is_some());
    assert!(before.claim(&Europe, local("2026-06-01 23:00")).is_some());

    let mut table = Table::default();
    table.begin(list, before.note(), local("2026-06-01 21:30"));

    let ran = runs(
        &mut table,
        local("2026-06-01 21:30"),
        local("2026-06-01 23:30"),
    );
    assert!(ran.is_empty(), "{ran:?}");
}
