
use super::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

fn line(day: u32, ip: &str, status: &str, target: &str) -> String {
    format!(
        "{ip} - - [{day:02}/Nov/2026:00:00:47 -0800] \"GET {target} HTTP/1.1\" {status} 100 \"-\" \"UA\""
    )
}

fn input(name: &str, text: &str) -> InputFile {
    InputFile {
        name: name.to_string(),
        bytes: text.as_bytes().to_vec(),
    }
}

struct StubLookup {
    names: HashMap<&'static str, (&'static str, &'static str)>,
    calls: AtomicUsize,
}

impl StubLookup {
    fn new(names: Vec<(&'static str, (&'static str, &'static str))>) -> Self {
        Self {
            names: names.into_iter().collect(),
            calls: AtomicUsize::new(0),
        }
    }
}

impl CountryLookup for StubLookup {
    fn lookup(&self, ip: &str) -> Option<(String, String)> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.names
            .get(ip)
            .map(|&(name, code)| (name.to_string(), code.to_string()))
    }
}

#[test]
fn parse_line_extracts_fields_and_allows_trailing_text() {
    let text = line(1, "1.1.1.1", "200", "/a");
    assert_eq!(
        parse_line(&text),
        Some((
            "1.1.1.1",
            "01/Nov/2026:00:00:47 -0800",
            "GET /a HTTP/1.1",
            "200",
            "100",
            "-",
            "UA"
        ))
    );
    assert_eq!(
        parse_line(&format!("{text} trailing")),
        Some((
            "1.1.1.1",
            "01/Nov/2026:00:00:47 -0800",
            "GET /a HTTP/1.1",
            "200",
            "100",
            "-",
            "UA"
        ))
    );
    assert_eq!(parse_line("1.1.1.1 - -"), None);
}

#[test]
fn multi_file_crlf_garbage_and_raw_lines() {
    let first = format!(
        "{}\n{}\n",
        line(1, "1.1.1.1", "200", "/a"),
        line(2, "2.2.2.2", "404", "/b")
    );
    let second = format!(
        "{}\r\n{}",
        line(3, "3.3.3.3", "500", "/c"),
        line(4, "4.4.4.4", "301", "/d")
    );
    let data = parse_files(
        vec![input("a.log", &first), input("b.log", &second)],
        &NoLookup,
    );

    assert_eq!(data.file_names, ["a.log", "b.log"]);
    assert_eq!(data.time_ms.len(), 4);
    assert_eq!(data.parse_errors, 0);
    assert_eq!(data.tz_offset_min, -480);
    assert_eq!(data.min_time, 1_793_520_047_000);
    assert_eq!(data.max_time, 1_793_779_247_000);
    assert_eq!(data.dict_ip.values.len(), 4);
    assert_eq!(
        data.spans.iter().map(|span| span.file).collect::<Vec<_>>(),
        [0, 0, 1, 1]
    );
    assert_eq!(
        data.raw_lines(),
        [
            line(1, "1.1.1.1", "200", "/a"),
            line(2, "2.2.2.2", "404", "/b"),
            line(3, "3.3.3.3", "500", "/c"),
            line(4, "4.4.4.4", "301", "/d"),
        ]
    );
    assert_eq!(data.order, [0, 1, 2, 3]);
}

#[test]
fn garbage_lines_are_counted_and_excluded() {
    let text = format!(
        "garbage\n{}\n\n{}\n",
        line(1, "1.1.1.1", "200", "/a"),
        line(3, "3.3.3.3", "500", "/c")
    );
    let data = parse_files(vec![input("a.log", &text)], &NoLookup);
    assert_eq!(data.time_ms.len(), 2);
    assert_eq!(data.parse_errors, 2);
    assert_eq!(data.dict_ip.values, ["1.1.1.1", "3.3.3.3"]);
    assert_eq!(
        data.raw_lines(),
        [
            line(1, "1.1.1.1", "200", "/a"),
            line(3, "3.3.3.3", "500", "/c")
        ]
    );
}

#[test]
fn empty_files_and_missing_final_newline() {
    let empty = parse_files(vec![input("empty.log", "")], &NoLookup);
    assert!(empty.time_ms.is_empty());
    assert_eq!(
        (
            empty.parse_errors,
            empty.min_time,
            empty.max_time,
            empty.tz_offset_min
        ),
        (0, 0, 0, 0)
    );

    let one_line = line(1, "1.1.1.1", "200", "/a");
    let data = parse_files(vec![input("a.log", &one_line)], &NoLookup);
    assert_eq!(data.time_ms.len(), 1);
    assert_eq!(data.parse_errors, 0);

    let two_empty = parse_files(
        vec![
            input("empty.log", ""),
            input(
                "b.log",
                &format!(
                    "{}\r\n{}\r\n",
                    line(3, "3.3.3.3", "500", "/c"),
                    line(4, "4.4.4.4", "301", "/d")
                ),
            ),
        ],
        &NoLookup,
    );
    assert_eq!(two_empty.time_ms.len(), 2);
    assert_eq!(two_empty.parse_errors, 0);
}

#[test]
fn empty_referer_status_and_bytes_dashes() {
    let text = "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" - - \"\" \"\"\n";
    let data = parse_files(vec![input("a.log", text)], &NoLookup);
    assert_eq!(data.time_ms.len(), 1);
    assert_eq!((data.status[0], data.bytes[0]), (0, -1));
    assert_eq!(data.dict_referer.values, [""]);
    assert_eq!(data.dict_ua.values, [""]);
}

#[test]
fn method_and_path_splitting() {
    let text = concat!(
        "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"POST /submit HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
        "1.1.1.1 - - [02/Nov/2026:00:00:47 -0800] \"GET /raw\" 200 1 \"-\" \"UA\"\n",
        "1.1.1.1 - - [03/Nov/2026:00:00:47 -0800] \"GET /a b  HTTP/2.0\" 200 1 \"-\" \"UA\"\n",
        "1.1.1.1 - - [04/Nov/2026:00:00:47 -0800] \"OPTIONS * HTTP/1.0\" 200 1 \"-\" \"UA\"\n",
    );
    let data = parse_files(vec![input("a.log", text)], &NoLookup);
    assert_eq!(data.dict_method.values, ["POST", "GET", "OPTIONS"]);
    assert_eq!(data.dict_path.values, ["/submit", "/raw", "/a b", "*"]);
    assert_eq!(data.dict_ip.values.len(), 1);
}

#[test]
fn timezone_conversion_and_first_valid_offset() {
    let text = concat!(
        "1.1.1.1 - - [01/Jan/2020:00:30:00 +0530] \"GET /a HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
        "2.2.2.2 - - [29/Nov/2026:00:00:47 -0800] \"GET /b HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
        "3.3.3.3 - - [bogus/time] \"GET /c HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
    );
    let data = parse_files(vec![input("a.log", text)], &NoLookup);
    assert_eq!(data.tz_offset_min, 330);
    assert_eq!(data.time_ms, [1_577_818_800_000, 1_795_939_247_000, 0]);
    assert_eq!(data.min_time, 0);
    assert_eq!(data.max_time, 1_795_939_247_000);
    assert_eq!(data.parse_errors, 0);
}

#[test]
fn invalid_status_or_byte_count_is_not_a_row() {
    let text = concat!(
        "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 2000 1 \"-\" \"UA\"\n",
        "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 200 x \"-\" \"UA\"\n",
        "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 200 12 \"-\" \"UA\" trailing\n",
    );
    let data = parse_files(vec![input("a.log", text)], &NoLookup);
    assert_eq!(data.time_ms.len(), 1);
    assert_eq!(data.bytes, [12]);
    assert_eq!(data.parse_errors, 2);
}

#[test]
fn order_is_stable_for_equal_timestamps() {
    let text = format!(
        "{}\n{}\n{}\n",
        line(1, "3.3.3.3", "200", "/a"),
        line(1, "2.2.2.2", "200", "/b"),
        line(1, "1.1.1.1", "200", "/c"),
    );
    let data = parse_files(vec![input("a.log", &text)], &NoLookup);
    assert_eq!(data.order, [0, 1, 2]);
}

#[test]
fn country_enrichment_uses_one_lookup_per_distinct_ip() {
    let first = format!(
        "{}\n{}\n",
        line(1, "1.1.1.1", "200", "/a"),
        line(2, "2.2.2.2", "200", "/b")
    );
    let second = format!(
        "{}\n{}\n",
        line(3, "3.3.3.3", "200", "/a"),
        line(4, "1.1.1.1", "200", "/a")
    );
    let lookup = StubLookup::new(vec![
        ("1.1.1.1", ("Australia", "AU")),
        ("2.2.2.2", ("Australia", "wrong-code")),
    ]);
    let data = parse_files(
        vec![input("a.log", &first), input("b.log", &second)],
        &lookup,
    );

    assert_eq!(lookup.calls.load(Ordering::SeqCst), 3);
    assert_eq!(data.dict_country.values, [UNKNOWN_COUNTRY, "Australia"]);
    assert_eq!(data.country_codes, ["", "AU"]);
    assert_eq!(data.country_by_ip, [1, 1, 0]);
    assert_eq!(data.country, [1, 1, 0, 1]);
    assert_eq!(data.meta(String::new(), 0, 2, 0, true).distinct.country, 1);
}

struct NoLookup;

impl CountryLookup for NoLookup {
    fn lookup(&self, _ip: &str) -> Option<(String, String)> {
        None
    }
}

trait RawLines {
    fn raw_lines(&self) -> Vec<String>;
}

impl RawLines for LogData {
    fn raw_lines(&self) -> Vec<String> {
        (0..self.time_ms.len() as u32)
            .map(|row| self.raw_line(row))
            .collect()
    }
}
