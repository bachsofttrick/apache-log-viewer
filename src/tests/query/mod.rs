
use super::*;
use crate::model::{RawSpan, UNKNOWN_COUNTRY};
use std::collections::HashMap;

mod bandwidth;
mod facets;
mod filters;
mod parallel;
mod sorting;

#[derive(Clone, Copy)]
struct Spec {
    ip: &'static str,
    method: &'static str,
    status: i32,
    bytes: i64,
    path: &'static str,
    referer: &'static str,
    ua: &'static str,
    country: &'static str,
    code: &'static str,
    sec: i64,
}

fn spec(ip: &'static str, status: i32, bytes: i64, ua: &'static str, sec: i64) -> Spec {
    Spec {
        ip,
        method: "GET",
        status,
        bytes,
        path: "/",
        referer: "-",
        ua,
        country: UNKNOWN_COUNTRY,
        code: "",
        sec,
    }
}

fn dict(values: &[&str]) -> Dictionary {
    let mut result = Dictionary::default();
    for (id, value) in values.iter().enumerate() {
        result.values.push((*value).to_string());
        result.lower.push(value.to_lowercase());
        result.map.insert((*value).to_string(), id as u32);
    }
    result
}

fn build(specs: &[Spec]) -> LogData {
    let mut ips: Vec<&str> = Vec::new();
    let mut methods: Vec<&str> = Vec::new();
    let mut paths: Vec<&str> = Vec::new();
    let mut referers: Vec<&str> = Vec::new();
    let mut uas: Vec<&str> = Vec::new();
    let mut countries: Vec<&str> = vec![UNKNOWN_COUNTRY];
    let mut country_codes: Vec<String> = vec![String::new()];
    for s in specs {
        if !ips.contains(&s.ip) {
            ips.push(s.ip);
        }
        if !methods.contains(&s.method) {
            methods.push(s.method);
        }
        if !paths.contains(&s.path) {
            paths.push(s.path);
        }
        if !referers.contains(&s.referer) {
            referers.push(s.referer);
        }
        if !uas.contains(&s.ua) {
            uas.push(s.ua);
        }
        if !countries.contains(&s.country) {
            countries.push(s.country);
            country_codes.push(s.code.to_string());
        }
    }
    let ip_ids: HashMap<&str, u32> = ips
        .iter()
        .enumerate()
        .map(|(id, value)| (*value, id as u32))
        .collect();
    let country_ids: HashMap<&str, u16> = countries
        .iter()
        .enumerate()
        .map(|(id, value)| (*value, id as u16))
        .collect();
    let mut country_by_ip = vec![0u16; ips.len()];
    let mut time_ms = Vec::new();
    let mut ip = Vec::new();
    let mut method = Vec::new();
    let mut status = Vec::new();
    let mut bytes = Vec::new();
    let mut path = Vec::new();
    let mut referer = Vec::new();
    let mut ua = Vec::new();
    let mut country = Vec::new();
    let mut files = vec![Vec::new()];
    let mut spans = Vec::new();
    for (index, s) in specs.iter().enumerate() {
        let ip_id = ip_ids[s.ip];
        country_by_ip[ip_id as usize] = country_ids[s.country];
        time_ms.push(1_700_000_000_000 + s.sec * 1_000);
        ip.push(ip_id);
        method.push(methods.iter().position(|v| *v == s.method).unwrap() as u16);
        status.push(s.status);
        bytes.push(s.bytes);
        path.push(paths.iter().position(|v| *v == s.path).unwrap() as u32);
        referer.push(referers.iter().position(|v| *v == s.referer).unwrap() as u32);
        ua.push(uas.iter().position(|v| *v == s.ua).unwrap() as u32);
        country.push(country_ids[s.country]);
        let raw = format!("raw line {index}");
        spans.push(RawSpan {
            file: 0,
            start: files[0].len() as u32,
            end: (files[0].len() + raw.len()) as u32,
        });
        files[0].extend_from_slice(raw.as_bytes());
        files[0].push(b'\n');
    }
    let mut order: Vec<u32> = (0..specs.len() as u32).collect();
    order.sort_by_key(|row| time_ms[*row as usize]);
    LogData {
        files,
        file_names: vec!["fixture.log".to_string()],
        spans,
        min_time: time_ms.iter().copied().min().unwrap_or(0),
        max_time: time_ms.iter().copied().max().unwrap_or(0),
        time_ms,
        ip,
        method,
        status,
        bytes,
        path,
        referer,
        ua,
        country,
        order,
        dict_ip: dict(&ips),
        dict_method: dict(&methods),
        dict_path: dict(&paths),
        dict_referer: dict(&referers),
        dict_ua: dict(&uas),
        dict_country: dict(&countries),
        country_codes,
        country_by_ip,
        tz_offset_min: -480,
        parse_errors: 0,
    }
}

fn fixture() -> LogData {
    build(&[
        Spec {
            path: "/a",
            country: "United States",
            code: "US",
            ..spec("1.1.1.1", 200, 100, "UA-A", 30)
        },
        Spec {
            path: "/b",
            country: "United States",
            code: "US",
            ..spec("1.1.1.1", 404, 200, "UA-B", 10)
        },
        Spec {
            path: "/c",
            country: "Australia",
            code: "AU",
            ..spec("2.2.2.2", 500, 300, "UA-C", 50)
        },
        spec("3.3.3.3", 301, -1, "UA-A", 20),
        Spec {
            path: "/e",
            country: "Brazil",
            code: "BR",
            ..spec("4.4.4.4", 403, 400, "UA-X", 40)
        },
        Spec {
            path: "/f",
            country: "Australia",
            code: "AU",
            ..spec("2.2.2.2", 200, 500, "UA-C", 60)
        },
    ])
}

fn query(data: &LogData, params: QueryParams) -> QueryResult {
    run_query(data, &params)
}

fn values(facet: &Facet) -> Vec<(&str, usize)> {
    facet
        .values
        .iter()
        .map(|entry| (entry.value.as_str(), entry.count))
        .collect()
}

fn indices(result: &QueryResult) -> Vec<u32> {
    result.rows.iter().map(|row| row.index).collect()
}
