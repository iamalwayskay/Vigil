use jiff::{civil::Date, tz::TimeZone, Timestamp};
use serde_json::{json, Value};
use trackerd::{
    period::{civil_day_bounds, read_period_at},
    store::{ContextStore, Decision, Observation},
};
fn sample(store: &mut ContextStore, start: &str, seconds: i64, app: &str, category: &str) {
    let at = trackerd::pytime::parse_iso_micros(start).unwrap() / 1000;
    store
        .connection
        .execute(
            "INSERT INTO window_events(timestamp_ms,duration_ms,app,title) VALUES (?,?,?,?)",
            rusqlite::params![at, seconds * 1000, app, "Project"],
        )
        .unwrap();
    store
        .connection
        .execute(
            "INSERT INTO afk_events(timestamp_ms,duration_ms,status) VALUES (?,?,'not-afk')",
            rusqlite::params![at, seconds * 1000],
        )
        .unwrap();
    let id = store
        .add_observation(&Observation {
            timestamp: start.into(),
            duration: seconds as f64,
            app: app.into(),
            title: "Project".into(),
            ..Default::default()
        })
        .unwrap();
    store
        .mark_classified(
            id,
            &Decision {
                category: vec![category.into()],
                category_confidence: 1.0,
                same_task: false,
                same_task_confidence: 1.0,
            },
            "decider",
        )
        .unwrap();
}
#[test]
fn civil_days_keep_both_dst_transitions_exact() {
    let zone = TimeZone::get("Europe/London").unwrap();
    for (date, hours) in [("2026-03-29", 23), ("2026-10-25", 25), ("2026-10-26", 24)] {
        let (a, b) = civil_day_bounds(date.parse::<Date>().unwrap(), &zone).unwrap();
        assert_eq!(b - a, hours * 3_600_000);
    }
}
#[test]
fn native_period_matches_rollup_contract_and_comparison_span() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let goals = dir.path().join("dayflow-goals.json");
    let mut store = ContextStore::open(&database).unwrap();
    sample(&mut store, "2026-10-19T10:00:00Z", 1800, "kate", "Focused work");
    sample(&mut store, "2026-10-26T10:00:00Z", 3600, "kate", "Focused work");
    sample(&mut store, "2026-10-27T10:00:00Z", 1800, "firefox", "Distraction");
    let zone = TimeZone::get("Europe/London").unwrap();
    let now = "2026-10-28T12:00:00Z".parse::<Timestamp>().unwrap();
    let value = read_period_at(&database, &goals, "week", "2026-10-28", &zone, now).unwrap();
    assert_eq!(value["startDate"], "2026-10-26");
    assert_eq!(value["endDate"], "2026-11-01");
    assert_eq!(value["throughDate"], "2026-10-28");
    assert_eq!(value["days"].as_array().unwrap().len(), 3);
    assert_eq!(value["totals"]["activeMs"], 5_400_000);
    assert_eq!(value["totals"]["focusedMs"], 3_600_000);
    assert_eq!(value["totals"]["distractedMs"], 1_800_000);
    assert_eq!(value["totals"]["daysWithData"], 2);
    assert_eq!(value["previous"]["startDate"], "2026-10-19");
    assert_eq!(value["previous"]["endDate"], "2026-10-21");
    assert_eq!(value["previous"]["totals"]["focusedMs"], 1_800_000);
    assert_eq!(value["heatmap"]["mode"], "sum");
    assert_eq!(value["heatmap"]["cells"][0][10], 3_600_000);
    assert_eq!(value["focusTargetMs"], 270 * 60_000);
    assert_eq!(value["apps"][0]["name"], "kate");
    assert_eq!(value["apps"][0]["category"], "focused_work");
    assert!(value["days"][0].get("apps").is_none());
    let keys: Vec<_> = value.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys.len(), 13);
    assert!(read_period_at(&database, &goals, "week", "2026-10-29", &zone, now).is_err());
    assert!(read_period_at(&database, &goals, "invalid", "2026-10-28", &zone, now).is_err());
}
#[test]
fn dst_heatmap_keeps_repeated_hours_and_month_average() {
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    sample(&mut store, "2026-10-25T00:00:00Z", 7200, "kate", "Focused work");
    let zone = TimeZone::get("Europe/London").unwrap();
    let now = "2026-10-26T12:00:00Z".parse::<Timestamp>().unwrap();
    let value = read_period_at(&database, &dir.path().join("goals"), "month", "2026-10-26", &zone, now).unwrap();
    let day = &value["days"][24];
    assert_eq!(day["hours"], 25.0);
    assert_eq!(day["hourlyFocusedMs"][1], 7_200_000);
    assert_eq!(day["focusedMs"], 7_200_000);
    assert_eq!(value["heatmap"]["mode"], "average");
    assert_eq!(value["heatmap"]["cells"][6][1], 7_200_000);
}
#[test]
fn empty_all_and_leap_year_ranges_remain_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("context.sqlite3");
    let goal = dir.path().join("goals");
    ContextStore::open(&db).unwrap();
    let zone = TimeZone::UTC;
    let now = "2024-03-01T12:00:00Z".parse::<Timestamp>().unwrap();
    let all = read_period_at(&db, &goal, "all", "2024-02-01", &zone, now).unwrap();
    assert_eq!(all["startDate"], "2024-03-01");
    assert_eq!(all["previous"], Value::Null);
    assert_eq!(all["apps"], json!([]));
    let year = read_period_at(&db, &goal, "year", "2024-03-01", &zone, now).unwrap();
    assert_eq!(year["endDate"], "2024-12-31");
    assert_eq!(year["days"].as_array().unwrap().len(), 61);
    assert_eq!(year["previous"]["endDate"], "2023-03-02");
}

#[test]
fn light_day_slices_match_full_readback_across_midnight_and_dst() {
    use trackerd::web::NativeDayData;
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let mut store = ContextStore::open(&database).unwrap();
    sample(&mut store, "2026-10-24T22:30:00Z", 7200, "firefox", "Focused work");
    sample(&mut store, "2026-10-25T01:00:00Z", 3600, "kate", "Distraction");
    sample(&mut store, "2026-10-25T23:30:00Z", 7200, "kate", "Focused work");
    store
        .connection
        .execute_batch(
            "UPDATE observations SET ocr_text='full screen OCR',
        foreground_ocr_text='foreground OCR', screenshot='/private/screen.webp',
        focused_output='DP-1', input_keys=3, input_pointer_motion=4, media_playing=1;",
        )
        .unwrap();
    let browser_at = trackerd::pytime::parse_iso_micros("2026-10-24T22:00:00Z").unwrap() / 1000;
    store
        .connection
        .execute(
            "INSERT INTO browser_events(timestamp_ms,duration_ms,browser,url,domain,title)
        VALUES (?,14400000,'firefox','https://example.com/','example.com','Project')",
            [browser_at],
        )
        .unwrap();
    store
        .connection
        .execute_batch(
            "INSERT INTO system_intervals(timestamp,duration,reason)
        VALUES ('2026-10-24T22:55:00Z',600,'locked'),('2026-10-25T23:55:00Z',600,'locked');",
        )
        .unwrap();
    let zone = TimeZone::get("Europe/London").unwrap();
    let first: Date = "2026-10-24".parse().unwrap();
    let last: Date = "2026-10-26".parse().unwrap();
    let start = civil_day_bounds(first, &zone).unwrap().0;
    let end = civil_day_bounds(last, &zone).unwrap().1;
    let full = NativeDayData::load(&store, start, end).unwrap();
    let light = NativeDayData::load_light(&store, start, end).unwrap();
    assert!(full.contexts.iter().any(|c| c["ocr_text"] == "full screen OCR"));
    assert!(light
        .contexts
        .iter()
        .all(|c| c["ocr_text"] == "" && c["foreground_ocr_text"] == "" && c["screenshot"].is_null()));
    let days = light.split_days(&zone, first, last).unwrap();
    for date in [first, first.tomorrow().unwrap(), last] {
        let (a, b) = civil_day_bounds(date, &zone).unwrap();
        let mut expected = full.day(a, b).unwrap();
        for card in expected["cards"].as_array_mut().unwrap() {
            card["ocr"] = json!("");
            card["foregroundOcr"] = json!("");
            card["screenshot"] = Value::Null;
        }
        assert_eq!(days.get(&date).unwrap().day(a, b).unwrap(), expected, "{date}");
    }
}

#[test]
fn multiweek_period_is_unchanged_by_large_ocr_payloads_and_stays_bounded() {
    use std::time::{Duration, Instant};
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let goals = dir.path().join("goals");
    let store = ContextStore::open(&database).unwrap();
    // 49 days, 48 samples/day; native browser, AFK and lock intervals all
    // participate. Build transactionally without capture or live services.
    store
        .connection
        .execute_batch(
            "BEGIN;
        WITH RECURSIVE samples(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM samples WHERE n<2351)
        INSERT INTO observations(timestamp,duration,app,title,ocr_text,screenshot,image_hash,
            category_json,category_confidence,classification_source)
        SELECT strftime('%Y-%m-%dT%H:%M:%SZ','2026-09-01',printf('+%d minutes',n*30)),
            300,'firefox','Project','','','', '[\"Focused work\"]',1,'decider' FROM samples;
        INSERT INTO window_events(timestamp_ms,duration_ms,app,title)
            SELECT CAST(strftime('%s',timestamp) AS INTEGER)*1000,300000,app,title FROM observations;
        INSERT INTO afk_events(timestamp_ms,duration_ms,status)
            SELECT timestamp_ms,duration_ms,'not-afk' FROM window_events;
        INSERT INTO browser_events(timestamp_ms,duration_ms,browser,url,domain,title)
            SELECT timestamp_ms,duration_ms,'firefox','https://example.com','example.com','Project' FROM window_events;
        INSERT INTO system_intervals(timestamp,duration,reason)
            SELECT timestamp,60,'locked' FROM observations WHERE (id-1)%48=0;
        COMMIT;",
        )
        .unwrap();
    let zone = TimeZone::UTC;
    let now: Timestamp = "2026-10-19T23:00:00Z".parse().unwrap();
    let baseline = read_period_at(&database, &goals, "all", "2026-10-19", &zone, now).unwrap();
    let ocr = "x".repeat(8192);
    store
        .connection
        .execute(
            "UPDATE observations SET ocr_text=?,foreground_ocr_text=?,screenshot='/private/screen.webp'",
            [&ocr, &ocr],
        )
        .unwrap();
    // Deny payload column reads at SQLite's authorizer boundary: the light
    // loader must succeed, while selecting full observations must fail.
    use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
    store
        .connection
        .authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
            AuthAction::Read {
                table_name: "observations",
                column_name: "ocr_text" | "foreground_ocr_text" | "screenshot",
            } => Authorization::Deny,
            _ => Authorization::Allow,
        }))
        .unwrap();
    let light = store
        .observations_in_range_light("2026-09-01T00:00:00Z", "2026-10-20T00:00:00Z")
        .unwrap();
    assert_eq!(light.len(), 2352);
    assert!(light
        .iter()
        .all(|c| c["ocr_text"] == "" && c["foreground_ocr_text"] == "" && c["screenshot"] == ""));
    let start = civil_day_bounds("2026-09-01".parse().unwrap(), &zone).unwrap().0;
    let end = civil_day_bounds("2026-10-19".parse().unwrap(), &zone).unwrap().1;
    assert!(trackerd::web::NativeDayData::load_light(&store, start, end).is_ok());
    assert!(store.observations_in_range("2026-09-01T00:00:00Z", "2026-10-20T00:00:00Z").is_err());
    store.connection.authorizer(None::<fn(AuthContext<'_>) -> Authorization>).unwrap();
    let started = Instant::now();
    let actual = read_period_at(&database, &goals, "all", "2026-10-19", &zone, now).unwrap();
    let elapsed = started.elapsed();
    assert!(elapsed < Duration::from_secs(10), "49-day rollup took {elapsed:?}");
    assert_eq!(actual, baseline);
    assert_eq!(actual["days"].as_array().unwrap().len(), 49);
    assert_eq!(actual["totals"]["activeMs"], 2352 * 300_000i64 - 49 * 60_000);
    assert_eq!(actual["totals"]["focusedMs"], actual["totals"]["activeMs"]);
    eprintln!("49-day / 2352-row OCR-heavy period read: {elapsed:?}");
}

#[test]
fn finished_day_cache_is_reused_and_corrections_invalidate_only_overlapping_days() {
    use std::time::{Duration, Instant};
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("context.sqlite3");
    let goals = dir.path().join("goals");
    let mut store = ContextStore::open(&database).unwrap();
    sample(&mut store, "2026-10-25T23:30:00Z", 3600, "kate", "Focused work");
    sample(&mut store, "2026-10-27T12:00:00Z", 1800, "kate", "Focused work");
    let now: Timestamp = "2026-10-28T12:00:00Z".parse().unwrap();
    let zone = TimeZone::get("Europe/London").unwrap();
    let first = read_period_at(&database, &goals, "all", "2026-10-28", &zone, now).unwrap();
    let rows: Vec<(String, i64)> = store
        .connection
        .prepare("SELECT day,updated_at_ms FROM period_day_cache ORDER BY day")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].0, "2026-10-25");
    assert_eq!(rows[2].0, "2026-10-27");
    // A recognizable timestamp proves cached rows are read, not recomputed and
    // replaced. Deny historical raw reads by renaming raw tables in a second
    // step is unnecessary: corrupt historical category JSON would fail parsing
    // in the day loader, while today's raw evidence must still be readable.
    store.connection.execute("UPDATE period_day_cache SET updated_at_ms=1", []).unwrap();
    store.connection.execute("UPDATE observations SET category_json='deliberately invalid JSON'", []).unwrap();
    let start = Instant::now();
    let second = read_period_at(&database, &goals, "all", "2026-10-28", &zone, now).unwrap();
    let elapsed = start.elapsed();
    assert!(elapsed < Duration::from_millis(50), "cached all-time read took {elapsed:?}");
    assert_eq!(second, first);
    assert_eq!(store.connection.query_row("SELECT min(updated_at_ms) FROM period_day_cache", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    store.connection.execute("UPDATE observations SET category_json='[\"Focused work\"]'", []).unwrap();
    store.mark_reviewed(&[json!(1)], &["Distraction".into()]).unwrap();
    let remaining: Vec<String> = store
        .connection
        .prepare("SELECT day FROM period_day_cache ORDER BY day")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(remaining, ["2026-10-27"]);
    let corrected = read_period_at(&database, &goals, "all", "2026-10-28", &zone, now).unwrap();
    assert_eq!(corrected["totals"]["focusedMs"], 1_800_000);
    assert_eq!(corrected["totals"]["distractedMs"], 3_600_000);
    store.upsert_rule(&json!({"match_app":"kate","category":["Personal"]})).unwrap();
    assert_eq!(store.connection.query_row("SELECT count(*) FROM period_day_cache", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    eprintln!("Cached all-time period read: {elapsed:?}");
}

#[test]
fn year_and_all_time_reuse_a_year_of_finished_summaries_within_budget() {
    use std::time::{Duration, Instant};
    let budget = if std::env::var_os("CI").is_some() { Duration::from_millis(250) } else { Duration::from_millis(100) };
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("context.sqlite3");
    let goals = dir.path().join("goals");
    let store = ContextStore::open(&db).unwrap();
    store.connection.execute_batch("BEGIN;
        WITH RECURSIVE days(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM days WHERE n<364)
        INSERT INTO observations(timestamp,duration,app,title,ocr_text,screenshot,image_hash,category_json,category_confidence,classification_source)
            SELECT strftime('%Y-%m-%dT12:00:00Z','2025-01-01',printf('+%d days',n)),3600,'kate','Project','','','','[\"Focused work\"]',1,'decider' FROM days;
        INSERT INTO window_events(timestamp_ms,duration_ms,app,title) SELECT CAST(strftime('%s',timestamp) AS INTEGER)*1000,3600000,app,title FROM observations;
        INSERT INTO afk_events(timestamp_ms,duration_ms,status) SELECT timestamp_ms,duration_ms,'not-afk' FROM window_events;
        COMMIT;").unwrap();
    let now: Timestamp = "2026-01-01T12:00:00Z".parse().unwrap();
    let zone = TimeZone::UTC;
    let first = read_period_at(&db, &goals, "all", "2026-01-01", &zone, now).unwrap();
    assert_eq!(store.connection.query_row("SELECT count(*) FROM period_day_cache", [], |r| r.get::<_, i64>(0)).unwrap(), 365);
    let start = Instant::now();
    let again = read_period_at(&db, &goals, "all", "2026-01-01", &zone, now).unwrap();
    let all_elapsed = start.elapsed();
    assert_eq!(first, again);
    assert!(all_elapsed < budget, "cached 365-day all read took {all_elapsed:?}");
    let warm_year = read_period_at(&db, &goals, "year", "2025-12-31", &zone, now).unwrap();
    let start = Instant::now();
    let year = read_period_at(&db, &goals, "year", "2025-12-31", &zone, now).unwrap();
    assert_eq!(year,warm_year);
    let year_elapsed = start.elapsed();
    assert_eq!(year["totals"]["focusedMs"], 365 * 3_600_000i64);
    assert!(year_elapsed < budget, "cached year read took {year_elapsed:?}");
    eprintln!("365-day cached all: {all_elapsed:?}; year: {year_elapsed:?}");
}
