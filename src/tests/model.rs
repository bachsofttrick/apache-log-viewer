
use super::*;

fn empty_data() -> LogData {
    LogData {
        files: Vec::new(),
        file_names: Vec::new(),
        spans: Vec::new(),
        time_ms: Vec::new(),
        ip: Vec::new(),
        method: Vec::new(),
        status: Vec::new(),
        bytes: Vec::new(),
        path: Vec::new(),
        referer: Vec::new(),
        ua: Vec::new(),
        country: Vec::new(),
        order: Vec::new(),
        dict_ip: Dictionary::default(),
        dict_method: Dictionary::default(),
        dict_path: Dictionary::default(),
        dict_referer: Dictionary::default(),
        dict_ua: Dictionary::default(),
        dict_country: Dictionary::default(),
        country_codes: Vec::new(),
        country_by_ip: Vec::new(),
        tz_offset_min: 0,
        min_time: 0,
        max_time: 0,
        parse_errors: 0,
    }
}

#[test]
fn dictionary_interns_values_and_lowercase_copies() {
    let mut dict = Dictionary::default();
    assert_eq!(dict.id_for("MiXeD"), 0);
    assert_eq!(dict.id_for("plain"), 1);
    assert_eq!(dict.id_for("MiXeD"), 0);
    assert_eq!(dict.values, ["MiXeD", "plain"]);
    assert_eq!(dict.lower, ["mixed", "plain"]);
    assert_eq!(dict.map.get("plain"), Some(&1));
    assert_eq!(dict.map.len(), 2);
}

#[test]
fn raw_line_uses_span_and_decodes_lossily() {
    let mut data = empty_data();
    let line = b"1.1.1.1 - - [x] \"GET /a HTTP/1.1\" 200 1 \"-\" \"UA\"\r";
    data.files.push(line.to_vec());
    data.spans.push(RawSpan {
        file: 0,
        start: 0,
        end: (line.len() - 1) as u32,
    });

    assert_eq!(
        data.raw_line(0),
        String::from_utf8_lossy(line).trim_end_matches('\r')
    );
    assert_eq!(data.raw_line(99), "");

    data.files = vec![vec![b'a', 0xff, b'z']];
    data.spans = vec![RawSpan {
        file: 0,
        start: 0,
        end: 3,
    }];
    assert_eq!(data.raw_line(0), "a\u{fffd}z");
}

#[test]
fn format_time_shifts_by_stored_offset_without_host_timezone() {
    let mut data = empty_data();
    data.time_ms = vec![0, 1_795_939_247_000, -60_000];
    data.tz_offset_min = -480;

    assert_eq!(data.format_time(0), "-");
    assert_eq!(data.format_time(1), "2026-11-29 00:00:47");
    assert_eq!(data.format_time(2), "1969-12-31 15:59:00");
    assert_eq!(data.format_time(99), "-");

    data.tz_offset_min = -60;
    assert_eq!(data.format_time(2), "1969-12-31 22:59:00");

    data.tz_offset_min = 330;
    data.time_ms = vec![1_577_818_800_000];
    assert_eq!(data.format_time(0), "2020-01-01 00:30:00");
}

#[test]
fn format_time_handles_leap_day() {
    let mut data = empty_data();
    data.time_ms = vec![1_709_164_800_000];
    data.tz_offset_min = 0;
    assert_eq!(data.format_time(0), "2024-02-29 00:00:00");
}

#[test]
fn meta_reports_valid_rows_and_distinct_counts() {
    let mut data = empty_data();
    data.time_ms = vec![10, 20];
    data.parse_errors = 3;
    data.min_time = 10;
    data.max_time = 20;
    data.tz_offset_min = -480;
    data.dict_ip.id_for("1.1.1.1");
    data.dict_ip.id_for("2.2.2.2");
    data.dict_method.id_for("GET");
    data.dict_method.id_for("GET");
    data.dict_country.id_for(UNKNOWN_COUNTRY);
    data.dict_country.id_for("United States");

    let meta = data.meta("a.log".to_string(), 123, 2, 7, true);
    assert_eq!(meta.name, "a.log");
    assert_eq!((meta.size, meta.file_count, meta.total_lines), (123, 2, 2));
    assert_eq!(
        (meta.parse_errors, meta.min_time, meta.max_time),
        (3, 10, 20)
    );
    assert_eq!((meta.tz_offset_min, meta.elapsed_ms), (-480, 7));
    assert!(meta.country_available);
    assert_eq!(meta.distinct.ip, 2);
    assert_eq!(meta.distinct.method, 1);
    assert_eq!(meta.distinct.path, 0);
    assert_eq!(meta.distinct.referer, 0);
    assert_eq!(meta.distinct.ua, 0);
    assert_eq!(meta.distinct.country, 1);
}

#[test]
fn meta_country_distinct_never_underflows() {
    let data = empty_data();
    let meta = data.meta(String::new(), 0, 0, 0, false);
    assert_eq!(meta.distinct.country, 0);
    assert!(!meta.country_available);
}

#[test]
fn civil_from_days_matches_known_epoch_dates() {
    assert_eq!(civil_from_days(0), (1970, 1, 1));
    assert_eq!(civil_from_days(-1), (1969, 12, 31));
    assert_eq!(civil_from_days(19_782), (2024, 2, 29));
}
