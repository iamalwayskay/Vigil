//! Native period readback. One SQLite snapshot feeds every civil day, including
//! the comparison period. Durations come from timeline, never summed twice.
use crate::py::{PyErr, PyResult};
use crate::store::ContextStore;
use crate::web::{goal_plan, NativeDayData};
use jiff::{
    civil::{Date, Time},
    tz::TimeZone,
    Timestamp,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::Path;
const HOUR: i64 = 3_600_000;
const MAX_DAYS: i64 = 731;
fn err(e: impl std::fmt::Display) -> PyErr {
    PyErr::value(e.to_string())
}
fn add(date: Date, count: i64) -> PyResult<Date> {
    date.checked_add(jiff::Span::new().days(count)).map_err(err)
}
fn midnight(date: Date, zone: &TimeZone) -> PyResult<i64> {
    Ok(zone
        .to_ambiguous_zoned(date.to_datetime(Time::midnight()))
        .compatible()
        .map_err(err)?
        .timestamp()
        .as_millisecond())
}
pub fn civil_day_bounds(date: Date, zone: &TimeZone) -> PyResult<(i64, i64)> {
    Ok((midnight(date, zone)?, midnight(add(date, 1)?, zone)?))
}
fn weekday(date: Date) -> usize {
    date.weekday().to_monday_zero_offset() as usize
}
fn dates(first: Date, last: Date) -> PyResult<Vec<Date>> {
    let mut out = Vec::new();
    let mut at = first;
    while at <= last {
        if out.len() >= MAX_DAYS as usize {
            return Err(err("RANGE_TOO_LONG"));
        }
        out.push(at);
        at = add(at, 1)?;
    }
    Ok(out)
}
fn range(period: &str, date: Date, first: Date) -> PyResult<(Date, Date)> {
    let start = match period {
        "week" => add(date, -(weekday(date) as i64))?,
        "month" => Date::new(date.year(), date.month(), 1).map_err(err)?,
        "year" => Date::new(date.year(), 1, 1).map_err(err)?,
        "all" => first.min(date),
        _ => return Err(err("INVALID_PERIOD")),
    };
    let end = match period {
        "week" => add(start, 6)?,
        "month" => add(start.checked_add(jiff::Span::new().months(1)).map_err(err)?, -1)?,
        "year" => Date::new(date.year(), 12, 31).map_err(err)?,
        _ => date,
    };
    Ok((start, end))
}
fn previous(period: &str, start: Date, count: usize) -> PyResult<Option<(Date, Date)>> {
    if period == "all" {
        return Ok(None);
    }
    let first = match period {
        "week" => add(start, -7)?,
        "month" => start.checked_sub(jiff::Span::new().months(1)).map_err(err)?,
        _ => Date::new(start.year() - 1, 1, 1).map_err(err)?,
    };
    let limit = match period {
        "month" => add(start, -1)?,
        "year" => Date::new(first.year(), 12, 31).map_err(err)?,
        _ => add(first, 6)?,
    };
    Ok(Some((first, add(first, count.saturating_sub(1) as i64)?.min(limit))))
}
fn n(value: &Value, key: &str) -> i64 {
    value[key].as_i64().unwrap_or(0)
}
fn summarise(date: Date, day: Value, goal: Value, zone: &TimeZone) -> PyResult<Value> {
    let specs = crate::classifier::categories::active();
    let categories = day["categories"].as_object().cloned().unwrap_or_default();
    let sum_kind = |kind| {
        categories
            .iter()
            .filter(|(id, _)| crate::classifier::categories::kind(&specs, id) == kind)
            .map(|(_, v)| v.as_i64().unwrap_or(0))
            .sum::<i64>()
    };
    let focused = sum_kind("focus");
    let distracted = sum_kind("distraction");
    let configured_targets: Vec<_> = specs
        .iter()
        .filter(|c| c.kind == "focus")
        .filter_map(|c| c.daily_target_minutes)
        .collect();
    let focus_target = if crate::classifier::categories::categories_path().exists() {
        configured_targets.iter().map(|n| *n as i64).sum::<i64>()
    } else {
        n(&goal, "focusTargetMinutes")
    };
    let mut hourly = vec![0i64; 24];
    let mut apps: Map<String, Value> = Map::new();
    let mut cards: Vec<_> = day["cards"].as_array().into_iter().flatten().collect();
    cards.sort_by_key(|c| n(c, "start"));
    let mut open_end = n(&day, "start");
    let mut previous_key = None;
    let mut switches = 0;
    let mut block: Option<(i64, i64)> = None;
    let mut longest = 0;
    for card in cards {
        let start = n(card, "start").max(open_end);
        let end = n(card, "end").max(start);
        open_end = open_end.max(n(card, "end"));
        let domain = card["browser"]["domain"].as_str().filter(|s| !s.is_empty());
        let app = card["app"].as_str().unwrap_or("Unknown");
        let category = card["category"].as_str().unwrap_or("unclassified");
        let (kind, name) = domain.map(|d| ("site", d)).unwrap_or(("app", app));
        let key = format!("{kind}:{name}");
        if previous_key.as_ref().is_some_and(|p| p != &key) {
            switches += 1;
        }
        previous_key = Some(key.clone());
        if end > start {
            let entry = apps
                .entry(key)
                .or_insert_with(|| json!({"name":name,"kind":kind,"activeMs":0,"byCategory":{}}));
            entry["activeMs"] = json!(n(entry, "activeMs") + end - start);
            let before = n(&entry["byCategory"], category);
            entry["byCategory"][category] = json!(before + end - start);
        }
        if crate::classifier::categories::kind(&specs, category) == "focus" {
            let mut at = start;
            while at < end {
                let zoned = Timestamp::from_millisecond(at).map_err(err)?.to_zoned(zone.clone());
                // Advance in elapsed time to the next actual hour. Repeated DST
                // hours share one cell; skipped hours remain empty.
                let millis_in_hour =
                    (zoned.minute() as i64 * 60 + zoned.second() as i64) * 1000 + zoned.subsec_nanosecond() as i64 / 1_000_000;
                let until = (at + HOUR - millis_in_hour).min(end);
                hourly[zoned.hour() as usize] += until - at;
                at = until;
            }
            let raw_start = n(card, "start");
            let raw_end = n(card, "end");
            block = Some(match block {
                Some((from, to)) if raw_start - to <= 120_000 => (from, to.max(raw_end)),
                _ => (raw_start, raw_end),
            });
            if let Some((from, to)) = block {
                longest = longest.max(to - from);
            }
        } else if end > start {
            block = None;
        }
    }
    let cell_total: i64 = hourly.iter().sum();
    if cell_total != focused && cell_total > 0 {
        for cell in &mut hourly {
            *cell = (*cell as f64 * focused as f64 / cell_total as f64).round() as i64;
        }
        let mut largest = 0;
        for i in 1..24 {
            if hourly[i] > hourly[largest] {
                largest = i;
            }
        }
        hourly[largest] += focused - hourly.iter().sum::<i64>();
    }
    let mut apps: Vec<_> = apps.into_iter().map(|(_, v)| v).collect();
    apps.sort_by_key(|a| -n(a, "activeMs"));
    apps.truncate(40);
    Ok(
        json!({"date":date.to_string(),"from":day["start"],"to":day["end"],"hours":(n(&day,"end")-n(&day,"start")) as f64/HOUR as f64,
        "activeMs":day["totalMs"],"focusedMs":focused,"distractedMs":distracted,"neutralMs":n(&day,"totalMs")-focused-distracted,
        "categories":categories,"hourlyFocusedMs":hourly,"longestFocusMs":longest,"switches":switches,
        "focusTargetMs":focus_target*60_000,"apps":apps}),
    )
}
fn totals(days: &[Value]) -> Value {
    let mut out = Map::new();
    for key in ["activeMs", "focusedMs", "neutralMs", "distractedMs", "switches"] {
        out.insert(key.into(), json!(days.iter().map(|d| n(d, key)).sum::<i64>()));
    }
    let mut longest: Vec<_> = days
        .iter()
        .filter(|d| n(d, "activeMs") > 0)
        .map(|d| n(d, "longestFocusMs"))
        .collect();
    longest.sort();
    let median = if longest.is_empty() {
        0
    } else if longest.len() % 2 == 1 {
        longest[longest.len() / 2]
    } else {
        ((longest[longest.len() / 2 - 1] + longest[longest.len() / 2]) as f64 / 2.0).round() as i64
    };
    let active = out["activeMs"].as_i64().unwrap_or(0);
    out.insert("categories".into(), {
        let mut ids: std::collections::BTreeSet<String> = crate::classifier::categories::active().iter().map(|c| c.id.clone()).collect();
        ids.extend(["break".to_string(), "unclassified".to_string()]);
        for day in days {
            if let Some(map) = day["categories"].as_object() {
                ids.extend(map.keys().cloned());
            }
        }
        json!(ids
            .into_iter()
            .map(|c| json!({"category":c,"activeMs":days.iter().map(|d| n(&d["categories"],&c)).sum::<i64>()}))
            .collect::<Vec<_>>())
    });
    out.insert("daysWithData".into(), json!(longest.len()));
    out.insert(
        "switchesPerHour".into(),
        json!(if active > 0 {
            out["switches"].as_i64().unwrap_or(0) as f64 / (active as f64 / HOUR as f64)
        } else {
            0.0
        }),
    );
    out.insert("medianLongestFocusMs".into(), json!(median));
    Value::Object(out)
}
fn apps(days: &[Value], total: i64) -> Vec<Value> {
    let mut merged: Map<String, Value> = Map::new();
    for day in days {
        for app in day["apps"].as_array().into_iter().flatten() {
            let key = format!("{}:{}", app["kind"], app["name"]);
            let entry = merged
                .entry(key)
                .or_insert_with(|| json!({"name":app["name"],"kind":app["kind"],"activeMs":0,"byCategory":{}}));
            entry["activeMs"] = json!(n(entry, "activeMs") + n(app, "activeMs"));
            if let Some(categories) = app["byCategory"].as_object() {
                for (c, v) in categories {
                    let before = n(&entry["byCategory"], c);
                    entry["byCategory"][c] = json!(before + v.as_i64().unwrap_or(0));
                }
            }
        }
    }
    let mut result: Vec<_> = merged.into_iter().map(|(_, v)| v).collect();
    result.sort_by_key(|a| -n(a, "activeMs"));
    result.truncate(10);
    for app in &mut result {
        let (category, ms) = app["byCategory"]
            .as_object()
            .into_iter()
            .flatten()
            .reduce(|a, b| {
                if b.1.as_i64().unwrap_or(0) > a.1.as_i64().unwrap_or(0) {
                    b
                } else {
                    a
                }
            })
            .map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0)))
            .unwrap_or(("unclassified".into(), 0));
        let active = n(app, "activeMs");
        app.as_object_mut().unwrap().shift_remove("byCategory");
        app["share"] = json!(if total > 0 { active as f64 / total as f64 } else { 0.0 });
        app["category"] = json!(category);
        app["categoryShare"] = json!(if active > 0 { ms as f64 / active as f64 } else { 0.0 });
    }
    result
}
pub fn read_period(database: &Path, goals: &Path, period: &str, date: &str) -> PyResult<Value> {
    let zone = TimeZone::try_system().unwrap_or(TimeZone::UTC);
    read_period_at(database, goals, period, date, &zone, Timestamp::now())
}
pub fn read_period_at(database: &Path, goals: &Path, period: &str, date: &str, zone: &TimeZone, now: Timestamp) -> PyResult<Value> {
    let anchor = crate::pytime::parse_date(date)?;
    let today = now.to_zoned(zone.clone()).date();
    if anchor > today {
        return Err(err("INVALID_DATE"));
    }
    let store = ContextStore::open(database)?;
    // Consistent even when capture/classification commits during this read.
    store.connection.execute_batch("BEGIN DEFERRED")?;
    let epoch = crate::store::read_period_cache_epoch(&store.connection)?;
    let first = store
        .first_tracked_timestamp_ms()?
        .and_then(|ms| Timestamp::from_millisecond(ms).ok())
        .map(|t| t.to_zoned(zone.clone()).date())
        .unwrap_or(today)
        .max(add(today, -(MAX_DAYS - 1))?);
    let (start, end) = range(period, if period == "all" { today } else { anchor }, first)?;
    let through = end.min(today);
    let current_dates = dates(start, through)?;
    let before = previous(period, start, current_dates.len())?;
    let previous_dates = before.map(|(a, b)| dates(a, b)).transpose()?.unwrap_or_default();
    let from = midnight(start, zone)?;
    let to = midnight(add(end, 1)?, zone)?;
    let mut all_dates = previous_dates.clone();
    all_dates.extend(current_dates.iter().copied());
    all_dates.sort();
    all_dates.dedup();
    let mut summaries: BTreeMap<Date, Value> = BTreeMap::new();
    let mut missing = Vec::new();
    let mut cached = store.connection.prepare_cached("SELECT summary_json FROM period_day_cache WHERE day=?")?;
    for d in all_dates {
        let (a, b) = civil_day_bounds(d, zone)?;
        let found = if d < today {
            cached
                .query_row([d.to_string()], |r| r.get::<_, String>(0))
                .optional()?
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .filter(|v| v["date"] == d.to_string() && v["from"] == a && v["to"] == b)
        } else {
            None
        };
        if let Some(value) = found {
            summaries.insert(d, value);
        } else {
            missing.push(d);
        }
    }
    drop(cached);
    // Read only contiguous missing spans. Once cached, a year read touches no
    // historical events; today's still-changing day remains authoritative.
    let mut pending_cache = Vec::new();
    let mut i = 0;
    while i < missing.len() {
        let first = missing[i];
        let mut j = i;
        while j + 1 < missing.len() && missing[j + 1] == add(missing[j], 1)? {
            j += 1;
        }
        let last = missing[j];
        let data =
            NativeDayData::load_light(&store, midnight(first, zone)?, midnight(add(last, 1)?, zone)?)?.split_days(zone, first, last)?;
        let empty = NativeDayData::default();
        for d in &missing[i..=j] {
            let (a, b) = civil_day_bounds(*d, zone)?;
            let summary = summarise(*d, data.get(d).unwrap_or(&empty).day(a, b)?, goal_plan(goals, &json!(d.to_string()))?, zone)?;
            if *d < today {
                pending_cache.push((d.to_string(), summary.to_string()));
            }
            summaries.insert(*d, summary);
        }
        i = j + 1;
    }
    store.connection.execute_batch("COMMIT")?;
    if !pending_cache.is_empty() {
        // Never upgrade the read snapshot while capture is writing. After
        // taking the write lock, only publish if no past-day or global
        // invalidation (rules, goals, corrections, past writes) ran since our
        // snapshot — live heartbeats for today leave the epoch unchanged.
        store.connection.execute_batch("BEGIN IMMEDIATE")?;
        let result = (|| -> PyResult<()> {
            let current = crate::store::read_period_cache_epoch(&store.connection)?;
            if current == epoch {
                let mut insert=store.connection.prepare_cached("INSERT INTO period_day_cache(day,updated_at_ms,summary_json) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET updated_at_ms=excluded.updated_at_ms,summary_json=excluded.summary_json")?;
                for (day, value) in pending_cache {
                    insert.execute(rusqlite::params![day, now.as_millisecond(), value])?;
                }
            }
            Ok(())
        })();
        match result {
            Ok(()) => store.connection.execute_batch("COMMIT")?,
            Err(error) => {
                let _ = store.connection.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
    }
    let days: Vec<_> = current_dates.iter().filter_map(|d| summaries.get(d).cloned()).collect();
    let before_days: Vec<_> = previous_dates.iter().filter_map(|d| summaries.get(d).cloned()).collect();
    let totals = totals(&days);
    let mut cells = vec![vec![0i64; 24]; 7];
    let mut counts = [0i64; 7];
    for day in &days {
        if n(day, "activeMs") <= 0 {
            continue;
        }
        let row = weekday(crate::pytime::parse_date(day["date"].as_str().unwrap())?);
        counts[row] += 1;
        for hour in 0..24 {
            cells[row][hour] += day["hourlyFocusedMs"][hour].as_i64().unwrap_or(0);
        }
    }
    if period != "week" {
        for row in 0..7 {
            if counts[row] > 0 {
                for cell in &mut cells[row] {
                    *cell = (*cell as f64 / counts[row] as f64).round() as i64;
                }
            }
        }
    }
    let focus_target = days.last().map(|d| n(d, "focusTargetMs")).unwrap_or(0);
    let period_apps = apps(&days, n(&totals, "activeMs"));
    let public_days: Vec<_> = days
        .into_iter()
        .map(|mut d| {
            d.as_object_mut().unwrap().shift_remove("apps");
            d
        })
        .collect();
    Ok(
        json!({"period":period,"startDate":start.to_string(),"endDate":end.to_string(),"throughDate":through.to_string(),"today":today.to_string(),"from":from,"to":to,
        "days":public_days,"totals":totals,"previous":before.map(|(a,b)| json!({"startDate":a.to_string(),"endDate":b.to_string(),"totals":self::totals(&before_days)})),
        "heatmap":{"mode":if period=="week" {"sum"} else {"average"},"cells":cells,"weekdayCount":counts},"apps":period_apps,"focusTargetMs":focus_target}),
    )
}
