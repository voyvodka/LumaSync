//! Which entry is due, by a clock that is handed in. Nothing here waits, reads the time or touches a light.

use std::collections::BTreeMap;
use std::time::Duration;

use chrono::{DateTime, Datelike, Days, NaiveDate, NaiveTime, TimeDelta, TimeZone, Utc};

use super::saved::{Entry, Note, Ran};

/// How late an entry may be for somebody who is there, and at the launch.
const LATE: TimeDelta = TimeDelta::minutes(5);
/// The clock is read again at least this often: nothing says on every system that it was changed.
const ROUND: Duration = Duration::from_secs(60);
/// No gap a clock is put forward by is longer.
const LONGEST_GAP_MINUTES: i64 = 180;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Due {
    pub entry: Entry,
    pub date: NaiveDate,
    pub at: DateTime<Utc>,
}

impl Due {
    fn ran(&self) -> Ran {
        Ran {
            date: self.date,
            time: self.entry.time,
        }
    }
}

/// When `time` comes on `date`: right after the gap where the clock is put forward over it, and the first of the two
/// where it is put back.
fn instant_of<Z: TimeZone>(zone: &Z, date: NaiveDate, time: NaiveTime) -> Option<DateTime<Utc>> {
    (0..=LONGEST_GAP_MINUTES).find_map(|minutes| {
        let local = date.and_time(time) + TimeDelta::minutes(minutes);
        zone.from_local_datetime(&local)
            .earliest()
            .map(|at| at.with_timezone(&Utc))
    })
}

fn times<Z: TimeZone>(zone: &Z, list: &[Entry], from: NaiveDate, to: NaiveDate) -> Vec<Due> {
    let mut all = Vec::new();
    for date in from.iter_days().take_while(|date| *date <= to) {
        let day = date.weekday().number_from_monday();
        for entry in list {
            if !entry.on || entry.light.is_none() || !entry.days.contains(&day) {
                continue;
            }
            if let Some(at) = instant_of(zone, date, entry.time) {
                let entry = entry.clone();
                all.push(Due { entry, date, at });
            }
        }
    }
    all
}

/// The last entry due after `after` and by `now`; of two at once the later in the list.
fn latest<Z: TimeZone>(
    zone: &Z,
    list: &[Entry],
    after: DateTime<Utc>,
    now: DateTime<Utc>,
    ran: &BTreeMap<String, Ran>,
) -> Option<Due> {
    let today = now.with_timezone(zone).date_naive();
    let since = after.with_timezone(zone).date_naive();
    // An entry has a day in every week, so nothing older can be the last one.
    let from = since.max(today - Days::new(7)) - Days::new(1);
    let has_run = |due: &Due| ran.get(&due.entry.id) == Some(&due.ran());
    times(zone, list, from, today)
        .into_iter()
        .filter(|due| due.at > after && due.at <= now && !has_run(due))
        .max_by_key(|due| due.at)
}

#[derive(Debug, Default)]
pub(super) struct Table {
    list: Vec<Entry>,
    looked_at: DateTime<Utc>,
    /// By the entry's id.
    ran: BTreeMap<String, Ran>,
    /// The user has the lights in hand: tried again until they are free, whatever its age.
    waiting: Option<Due>,
    /// The user is away since. What comes due is for the return, at any age.
    pub(super) is_away: bool,
}

impl Table {
    /// As it was saved. With no note nothing of the past is due.
    pub(super) fn begin(&mut self, list: Vec<Entry>, note: Note, now: DateTime<Utc>) {
        self.list = list;
        self.looked_at = note.looked_at.unwrap_or(now);
        self.ran = note.ran;
        self.waiting = None;
    }

    /// Another list, once the old one was asked up to `now`: nothing of the past is due by it.
    pub(super) fn replace(&mut self, list: Vec<Entry>, now: DateTime<Utc>) {
        self.waiting.take_if(|due| !list.contains(&due.entry));
        self.ran
            .retain(|id, _| list.iter().any(|entry| entry.id == *id));
        self.list = list;
        self.looked_at = now;
    }

    pub(super) fn is_idle(&self) -> bool {
        self.waiting.is_none() && !self.has_entries()
    }

    fn has_entries(&self) -> bool {
        self.list
            .iter()
            .any(|entry| entry.on && entry.light.is_some())
    }

    /// The entry to do now, which is out of the table from here on.
    pub(super) fn claim<Z: TimeZone>(&mut self, zone: &Z, now: DateTime<Utc>) -> Option<Due> {
        let after = self.looked_at.min(now);
        let due = latest(zone, &self.list, after, now, &self.ran);
        self.looked_at = now;
        let Some(due) = due else {
            return self.waiting.take();
        };
        self.waiting = None;
        self.ran.insert(due.entry.id.clone(), due.ran());
        if !self.is_away && now - due.at > LATE {
            log::info!("[schedule] an entry is left out: its time was missed");
            return None;
        }
        Some(due)
    }

    /// `due` could not be done yet. A newer one that came meanwhile goes before it.
    pub(super) fn wait_with(&mut self, due: Due) {
        self.waiting.get_or_insert(due);
    }

    pub(super) fn drop_waiting(&mut self) -> bool {
        self.waiting.take().is_some()
    }

    /// What is to be saved. One that waits is not done: a launch a moment later does it.
    pub(super) fn note(&self) -> Note {
        let mut ran = self.ran.clone();
        let looked_at = match &self.waiting {
            Some(due) => {
                ran.remove(&due.entry.id);
                due.at - TimeDelta::milliseconds(1)
            }
            None => self.looked_at,
        };
        Note {
            looked_at: Some(looked_at),
            ran,
            lights: None,
        }
    }

    /// How long to sleep: until the next entry, and no longer than a round. `None` with nothing to do.
    pub(super) fn sleep<Z: TimeZone>(&self, zone: &Z, now: DateTime<Utc>) -> Option<Duration> {
        if self.is_idle() {
            return None;
        }
        let today = now.with_timezone(zone).date_naive();
        let next = times(zone, &self.list, today, today + Days::new(1))
            .into_iter()
            .filter(|due| due.at > now)
            .map(|due| due.at)
            .min();
        let left = next.and_then(|next| (next - now).to_std().ok());
        Some(left.map_or(ROUND, |left| left.min(ROUND)))
    }
}

#[cfg(test)]
mod tests;
