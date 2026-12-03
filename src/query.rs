use crate::model::{Dictionary, LogData, UNKNOWN_COUNTRY};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct QueryParams {
    pub q: String,
    pub ip: Vec<String>,
    pub method: Vec<String>,
    pub status: Vec<String>,
    pub path: Vec<String>,
    pub referer: Vec<String>,
    pub ua: Vec<String>,
    pub country: Vec<String>,
    #[serde(rename = "statusClass")]
    pub status_class: Vec<i32>,
    #[serde(rename = "dateFrom")]
    pub date_from: Option<i64>,
    #[serde(rename = "dateTo")]
    pub date_to: Option<i64>,
    #[serde(rename = "bytesMin")]
    pub bytes_min: Option<i64>,
    #[serde(rename = "bytesMax")]
    pub bytes_max: Option<i64>,
    pub sort: String,
    pub dir: String,
    pub offset: usize,
    pub limit: usize,
    #[serde(rename = "facetFocus")]
    pub facet_focus: String,
    #[serde(rename = "facetQuery")]
    pub facet_query: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FacetValue {
    pub value: String,
    pub count: usize,
    pub key: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Facet {
    pub values: Vec<FacetValue>,
    pub distinct: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Row {
    pub index: u32,
    pub time: String,
    pub ip: String,
    pub country: String,
    #[serde(rename = "countryName")]
    pub country_name: String,
    pub method: String,
    pub status: String,
    pub bytes: String,
    pub path: String,
    pub referer: String,
    pub ua: String,
    pub raw: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct UaBytes {
    pub ua: String,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct IpBytes {
    pub ip: String,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BandwidthLeader {
    pub ip: String,
    pub country: String,
    #[serde(rename = "countryName")]
    pub country_name: String,
    pub bytes: i64,
    pub requests: usize,
    pub share: f64,
    pub uas: Vec<UaBytes>,
    pub ips: Vec<IpBytes>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Bandwidth {
    #[serde(rename = "totalBytes")]
    pub total_bytes: i64,
    pub leaders: Vec<BandwidthLeader>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Stats {
    #[serde(rename = "bytesSum")]
    pub bytes_sum: i64,
    #[serde(rename = "bytesAvg")]
    pub bytes_avg: i64,
    pub bytes_count: usize,
    #[serde(rename = "statusTotals")]
    pub status_totals: [usize; 6],
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryResult {
    pub total: usize,
    pub facets: BTreeMap<String, Facet>,
    pub rows: Vec<Row>,
    pub bandwidth: Bandwidth,
    #[serde(rename = "countryBandwidth")]
    pub country_bandwidth: Bandwidth,
    pub stats: Stats,
    #[serde(rename = "elapsedMs")]
    pub elapsed_ms: u64,
}

const FACET_FIELDS: [&str; 8] = [
    "ip",
    "method",
    "status",
    "statusClass",
    "path",
    "referer",
    "ua",
    "country",
];

struct Compiled {
    q: String,
    ip: BTreeSet<u32>,
    method: BTreeSet<u16>,
    status: BTreeSet<i32>,
    path: BTreeSet<u32>,
    referer: BTreeSet<u32>,
    ua: BTreeSet<u32>,
    country: BTreeSet<u16>,
    status_class: BTreeSet<i32>,
    sort: String,
    asc: bool,
    offset: usize,
    limit: usize,
    facet_focus: String,
    facet_query: String,
}

fn intern_ids(dict: &Dictionary, values: &[String]) -> BTreeSet<u32> {
    values
        .iter()
        .filter_map(|value| dict.map.get(value).copied())
        .collect()
}

fn compile(data: &LogData, params: &QueryParams) -> Compiled {
    let mut status = BTreeSet::new();
    for value in &params.status {
        if let Ok(code) = value.parse::<i32>() {
            status.insert(code);
        }
    }
    Compiled {
        q: params.q.to_lowercase(),
        ip: intern_ids(&data.dict_ip, &params.ip),
        method: intern_ids(&data.dict_method, &params.method)
            .into_iter()
            .map(|id| id as u16)
            .collect(),
        status,
        path: intern_ids(&data.dict_path, &params.path),
        referer: intern_ids(&data.dict_referer, &params.referer),
        ua: intern_ids(&data.dict_ua, &params.ua),
        country: intern_ids(&data.dict_country, &params.country)
            .into_iter()
            .map(|id| id as u16)
            .collect(),
        status_class: params
            .status_class
            .iter()
            .copied()
            .filter(|class| *class != 0)
            .collect(),
        sort: if params.sort.is_empty() {
            "time".to_string()
        } else {
            params.sort.clone()
        },
        asc: params.dir == "asc",
        offset: params.offset,
        limit: if params.limit == 0 {
            50
        } else {
            params.limit.min(200)
        },
        facet_focus: params.facet_focus.clone(),
        facet_query: params.facet_query.to_lowercase(),
    }
}

fn matches(
    data: &LogData,
    row: usize,
    params: &QueryParams,
    f: &Compiled,
    skip: Option<&str>,
) -> bool {
    if skip != Some("date") {
        if let Some(from) = params.date_from
            && data.time_ms[row] < from
        {
            return false;
        }
        if let Some(to) = params.date_to
            && data.time_ms[row] > to
        {
            return false;
        }
    }
    if skip != Some("bytes") {
        if let Some(min) = params.bytes_min
            && data.bytes[row] < min
        {
            return false;
        }
        if let Some(max) = params.bytes_max
            && data.bytes[row] > max
        {
            return false;
        }
    }
    if !f.q.is_empty() && skip != Some("q") {
        let found = data.dict_ip.lower[data.ip[row] as usize].contains(&f.q)
            || data.dict_method.lower[data.method[row] as usize].contains(&f.q)
            || data.dict_path.lower[data.path[row] as usize].contains(&f.q)
            || data.dict_referer.lower[data.referer[row] as usize].contains(&f.q)
            || data.dict_ua.lower[data.ua[row] as usize].contains(&f.q)
            || data.dict_country.lower[data.country[row] as usize].contains(&f.q)
            || data.status[row].to_string().contains(&f.q);
        if !found {
            return false;
        }
    }
    if skip != Some("ip") && !f.ip.is_empty() && !f.ip.contains(&data.ip[row]) {
        return false;
    }
    if skip != Some("method") && !f.method.is_empty() && !f.method.contains(&data.method[row]) {
        return false;
    }
    if skip != Some("status") && !f.status.is_empty() && !f.status.contains(&data.status[row]) {
        return false;
    }
    if skip != Some("path") && !f.path.is_empty() && !f.path.contains(&data.path[row]) {
        return false;
    }
    if skip != Some("referer") && !f.referer.is_empty() && !f.referer.contains(&data.referer[row]) {
        return false;
    }
    if skip != Some("ua") && !f.ua.is_empty() && !f.ua.contains(&data.ua[row]) {
        return false;
    }
    if skip != Some("country") && !f.country.is_empty() && !f.country.contains(&data.country[row]) {
        return false;
    }
    if skip != Some("statusClass") && !f.status_class.is_empty() {
        let class = data.status[row] / 100;
        if !f.status_class.contains(&class) {
            return false;
        }
    }
    true
}

fn column_value(data: &LogData, field: &str, row: usize) -> i64 {
    match field {
        "ip" => data.ip[row] as i64,
        "method" => data.method[row] as i64,
        "status" => data.status[row] as i64,
        "bytes" => data.bytes[row],
        "path" => data.path[row] as i64,
        "referer" => data.referer[row] as i64,
        "ua" => data.ua[row] as i64,
        "country" => data.country[row] as i64,
        _ => data.time_ms[row],
    }
}

fn dict_for<'a>(data: &'a LogData, field: &str) -> Option<&'a Dictionary> {
    match field {
        "ip" => Some(&data.dict_ip),
        "method" => Some(&data.dict_method),
        "path" => Some(&data.dict_path),
        "referer" => Some(&data.dict_referer),
        "ua" => Some(&data.dict_ua),
        "country" => Some(&data.dict_country),
        _ => None,
    }
}

fn selected_values<'a>(field: &str, params: &'a QueryParams, f: &'a Compiled) -> Vec<String> {
    match field {
        "ip" => params.ip.clone(),
        "method" => params.method.clone(),
        "status" => params.status.clone(),
        "path" => params.path.clone(),
        "referer" => params.referer.clone(),
        "ua" => params.ua.clone(),
        "country" => params.country.clone(),
        "statusClass" => f.status_class.iter().map(ToString::to_string).collect(),
        _ => Vec::new(),
    }
}

fn facet_values(data: &LogData, field: &str, params: &QueryParams, f: &Compiled) -> Facet {
    let focused = f.facet_focus == field && !f.facet_query.is_empty();
    let limit = if focused { 60 } else { 12 };
    let mut counts: BTreeMap<i64, usize> = BTreeMap::new();
    for row in 0..data.time_ms.len() {
        if !matches(data, row, params, f, Some(field)) {
            continue;
        }
        let key = if field == "statusClass" {
            (data.status[row] / 100) as i64
        } else {
            column_value(data, field, row)
        };
        *counts.entry(key).or_insert(0) += 1;
    }
    let distinct = counts.len();
    let dict = dict_for(data, field);
    let mut values: Vec<FacetValue> = counts
        .into_iter()
        .map(|(key, count)| {
            let value = match dict {
                Some(d) => d
                    .values
                    .get(key as usize)
                    .cloned()
                    .unwrap_or_else(|| key.to_string()),
                None => key.to_string(),
            };
            FacetValue {
                value,
                count,
                key: key.to_string(),
            }
        })
        .collect();
    if focused {
        values.retain(|entry| entry.value.to_lowercase().contains(&f.facet_query));
    }
    let mut seen: BTreeSet<String> = values.iter().map(|entry| entry.value.clone()).collect();
    for value in selected_values(field, params, f) {
        if seen.insert(value.clone()) {
            values.push(FacetValue {
                key: value.clone(),
                value,
                count: 0,
            });
        }
    }
    values.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    values.truncate(limit);
    Facet { values, distinct }
}

#[derive(Default)]
struct Agg {
    bytes: i64,
    requests: usize,
    uas: BTreeMap<u32, i64>,
    ips: BTreeMap<u32, i64>,
}

fn sorted_uas(data: &LogData, uas: &BTreeMap<u32, i64>) -> Vec<UaBytes> {
    let mut result: Vec<UaBytes> = uas
        .iter()
        .map(|(id, bytes)| UaBytes {
            ua: data
                .dict_ua
                .values
                .get(*id as usize)
                .cloned()
                .unwrap_or_default(),
            bytes: *bytes,
        })
        .collect();
    result.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.ua.cmp(&b.ua)));
    result
}

fn sorted_ips(data: &LogData, ips: &BTreeMap<u32, i64>) -> Vec<IpBytes> {
    let mut result: Vec<IpBytes> = ips
        .iter()
        .map(|(id, bytes)| IpBytes {
            ip: data
                .dict_ip
                .values
                .get(*id as usize)
                .cloned()
                .unwrap_or_default(),
            bytes: *bytes,
        })
        .collect();
    result.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.ip.cmp(&b.ip)));
    result
}

fn share(bytes: i64, total: i64) -> f64 {
    if total == 0 {
        0.0
    } else {
        bytes as f64 / total as f64
    }
}

fn bandwidth_of(data: &LogData, by_ip: &BTreeMap<u32, Agg>) -> Bandwidth {
    let total_bytes: i64 = by_ip.values().map(|stat| stat.bytes).sum();
    let mut leaders: Vec<BandwidthLeader> = by_ip
        .iter()
        .map(|(ip_id, stat)| {
            let country_id = *data.country_by_ip.get(*ip_id as usize).unwrap_or(&0) as usize;
            BandwidthLeader {
                ip: data
                    .dict_ip
                    .values
                    .get(*ip_id as usize)
                    .cloned()
                    .unwrap_or_default(),
                country: data
                    .country_codes
                    .get(country_id)
                    .cloned()
                    .unwrap_or_default(),
                country_name: data
                    .dict_country
                    .values
                    .get(country_id)
                    .cloned()
                    .unwrap_or_default(),
                bytes: stat.bytes,
                requests: stat.requests,
                share: share(stat.bytes, total_bytes),
                uas: sorted_uas(data, &stat.uas),
                ips: Vec::new(),
            }
        })
        .collect();
    leaders.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.ip.cmp(&b.ip)));
    leaders.truncate(5);
    Bandwidth {
        total_bytes,
        leaders,
    }
}

fn country_bandwidth_of(data: &LogData, by_country: &BTreeMap<u16, Agg>) -> Bandwidth {
    let mut total_bytes = 0;
    let mut leaders: Vec<BandwidthLeader> = Vec::new();
    for (country_id, stat) in by_country {
        let name = data
            .dict_country
            .values
            .get(*country_id as usize)
            .map(String::as_str)
            .unwrap_or("");
        if name == UNKNOWN_COUNTRY {
            continue;
        }
        total_bytes += stat.bytes;
        leaders.push(BandwidthLeader {
            ip: String::new(),
            country: data
                .country_codes
                .get(*country_id as usize)
                .cloned()
                .unwrap_or_default(),
            country_name: name.to_string(),
            bytes: stat.bytes,
            requests: stat.requests,
            share: 0.0,
            uas: Vec::new(),
            ips: sorted_ips(data, &stat.ips),
        });
    }
    for leader in &mut leaders {
        leader.share = share(leader.bytes, total_bytes);
    }
    leaders.sort_by(|a, b| {
        b.bytes
            .cmp(&a.bytes)
            .then_with(|| a.country_name.cmp(&b.country_name))
    });
    leaders.truncate(5);
    Bandwidth {
        total_bytes,
        leaders,
    }
}

fn average(bytes_sum: i64, bytes_count: usize) -> i64 {
    if bytes_count == 0 {
        return 0;
    }
    let count = bytes_count as i64;
    let quotient = bytes_sum / count;
    let remainder = bytes_sum % count;
    if remainder * 2 >= count {
        quotient + 1
    } else {
        quotient
    }
}

pub fn run_query(data: &LogData, params: &QueryParams) -> QueryResult {
    let started = Instant::now();
    let f = compile(data, params);
    let n = data.time_ms.len();
    let mut matched: Vec<u32> = Vec::with_capacity(n);
    let mut by_ip: BTreeMap<u32, Agg> = BTreeMap::new();
    let mut by_country: BTreeMap<u16, Agg> = BTreeMap::new();
    let mut bytes_sum = 0;
    let mut bytes_count = 0;
    let mut status_totals = [0usize; 6];

    for k in 0..n {
        let row = if f.sort == "time" {
            if f.asc {
                data.order[k] as usize
            } else {
                data.order[n - 1 - k] as usize
            }
        } else {
            k
        };
        if !matches(data, row, params, &f, None) {
            continue;
        }
        matched.push(row as u32);
        let row_bytes = data.bytes[row].max(0);
        if data.bytes[row] >= 0 {
            bytes_sum += data.bytes[row];
            bytes_count += 1;
        }
        let ip_stat = by_ip.entry(data.ip[row]).or_default();
        ip_stat.bytes += row_bytes;
        ip_stat.requests += 1;
        *ip_stat.uas.entry(data.ua[row]).or_default() += row_bytes;
        let country_stat = by_country.entry(data.country[row]).or_default();
        country_stat.bytes += row_bytes;
        country_stat.requests += 1;
        *country_stat.ips.entry(data.ip[row]).or_default() += row_bytes;
        let class = data.status[row] / 100;
        if (1..=5).contains(&class) {
            status_totals[class as usize] += 1;
        }
    }

    if f.sort != "time" {
        let field = f.sort.as_str();
        matched.sort_by(|a, b| {
            let av = column_value(data, field, *a as usize);
            let bv = column_value(data, field, *b as usize);
            let cmp = av.cmp(&bv).then_with(|| a.cmp(b));
            if f.asc { cmp } else { cmp.reverse() }
        });
    }

    let rows = matched
        .iter()
        .skip(f.offset)
        .take(f.limit)
        .map(|&row| {
            let row = row as usize;
            Row {
                index: row as u32,
                time: data.format_time(row as u32),
                ip: data.dict_ip.values[data.ip[row] as usize].clone(),
                country: data.country_codes[data.country[row] as usize].clone(),
                country_name: data.dict_country.values[data.country[row] as usize].clone(),
                method: data.dict_method.values[data.method[row] as usize].clone(),
                status: if data.status[row] == 0 {
                    "-".to_string()
                } else {
                    data.status[row].to_string()
                },
                bytes: if data.bytes[row] < 0 {
                    "-".to_string()
                } else {
                    data.bytes[row].to_string()
                },
                path: data.dict_path.values[data.path[row] as usize].clone(),
                referer: data.dict_referer.values[data.referer[row] as usize].clone(),
                ua: data.dict_ua.values[data.ua[row] as usize].clone(),
                raw: data.raw_line(row as u32),
            }
        })
        .collect();

    let mut facets = BTreeMap::new();
    for field in FACET_FIELDS {
        facets.insert(field.to_string(), facet_values(data, field, params, &f));
    }

    QueryResult {
        total: matched.len(),
        facets,
        rows,
        bandwidth: bandwidth_of(data, &by_ip),
        country_bandwidth: country_bandwidth_of(data, &by_country),
        stats: Stats {
            bytes_sum,
            bytes_avg: average(bytes_sum, bytes_count),
            bytes_count,
            status_totals,
        },
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::RawSpan;
    use std::collections::HashMap;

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

    #[test]
    fn status_and_status_class_filters() {
        let data = fixture();
        let by_status = query(
            &data,
            QueryParams {
                status: vec!["500".to_string()],
                ..Default::default()
            },
        );
        assert_eq!(by_status.total, 1);
        assert_eq!(indices(&by_status), vec![2]);
        assert_eq!(by_status.rows[0].ip, "2.2.2.2");
        assert_eq!(values(&by_status.facets["ip"]), vec![("2.2.2.2", 1)]);

        let by_class = query(
            &data,
            QueryParams {
                status_class: vec![5],
                ..Default::default()
            },
        );
        assert_eq!(indices(&by_class), indices(&by_status));
        // The statusClass facet skips its own filter, so it counts every class.
        assert_eq!(
            values(&by_class.facets["statusClass"]),
            vec![("2", 2), ("4", 2), ("3", 1), ("5", 1)]
        );

        let mixed = query(
            &data,
            QueryParams {
                status_class: vec![2, 4],
                ..Default::default()
            },
        );
        assert_eq!(mixed.total, 4);
        assert_eq!(mixed.stats.status_totals, [0, 0, 2, 0, 2, 0]);
        let zero_class = query(
            &data,
            QueryParams {
                status_class: vec![0],
                ..Default::default()
            },
        );
        assert_eq!(zero_class.total, 6);
    }

    #[test]
    fn cross_filter_facet_counts() {
        let data = fixture();
        let by_status = query(
            &data,
            QueryParams {
                status: vec!["200".to_string()],
                ..Default::default()
            },
        );
        assert_eq!(
            values(&by_status.facets["ip"]),
            vec![("1.1.1.1", 1), ("2.2.2.2", 1)]
        );
        assert_eq!(values(&by_status.facets["method"]), vec![("GET", 2)]);
        assert_eq!(values(&by_status.facets["statusClass"]), vec![("2", 2)]);

        let by_ip = query(
            &data,
            QueryParams {
                ip: vec!["1.1.1.1".to_string()],
                ..Default::default()
            },
        );
        // The ip facet skips its own dimension, so all IPs are still counted.
        assert_eq!(
            values(&by_ip.facets["ip"]),
            vec![
                ("1.1.1.1", 2),
                ("2.2.2.2", 2),
                ("3.3.3.3", 1),
                ("4.4.4.4", 1)
            ]
        );
        // The status facet sees the ip filter.
        assert_eq!(
            values(&by_ip.facets["status"]),
            vec![("200", 1), ("404", 1)]
        );
        assert_eq!(by_ip.facets["ip"].distinct, 4);
    }

    #[test]
    fn q_search_lowercases_and_searches_dictionaries_and_status() {
        let data = fixture();
        assert_eq!(
            query(
                &data,
                QueryParams {
                    q: "GET".to_string(),
                    ..Default::default()
                }
            )
            .total,
            6
        );
        assert_eq!(
            indices(&query(
                &data,
                QueryParams {
                    q: "ua-c".to_string(),
                    ..Default::default()
                }
            )),
            vec![5, 2]
        );
        assert_eq!(
            indices(&query(
                &data,
                QueryParams {
                    q: "brazil".to_string(),
                    ..Default::default()
                }
            )),
            vec![4]
        );
        assert_eq!(
            indices(&query(
                &data,
                QueryParams {
                    q: "404".to_string(),
                    ..Default::default()
                }
            )),
            vec![1]
        );
        assert_eq!(
            indices(&query(
                &data,
                QueryParams {
                    q: "2.2.2.2".to_string(),
                    ..Default::default()
                }
            )),
            vec![5, 2]
        );
    }

    #[test]
    fn date_and_byte_bounds() {
        let data = fixture();
        let dates = query(
            &data,
            QueryParams {
                date_from: Some(1_700_000_000_000 + 20_000),
                date_to: Some(1_700_000_000_000 + 40_000),
                ..Default::default()
            },
        );
        assert_eq!(indices(&dates), vec![4, 0, 3]);

        let sized = query(
            &data,
            QueryParams {
                bytes_min: Some(200),
                bytes_max: Some(400),
                ..Default::default()
            },
        );
        assert_eq!(indices(&sized), vec![2, 4, 1]);

        let missing = query(
            &data,
            QueryParams {
                bytes_min: Some(-1),
                bytes_max: Some(-1),
                ..Default::default()
            },
        );
        assert_eq!(indices(&missing), vec![3]);
        assert_eq!(missing.rows[0].bytes, "-");
    }

    #[test]
    fn sorting_honors_time_order_columns_and_direction() {
        let data = fixture();
        let desc = query(&data, QueryParams::default());
        assert_eq!(indices(&desc), vec![5, 2, 4, 0, 3, 1]);
        assert_eq!(desc.rows[0].raw, "raw line 5");

        let asc = query(
            &data,
            QueryParams {
                sort: "time".to_string(),
                dir: "asc".to_string(),
                ..Default::default()
            },
        );
        assert_eq!(indices(&asc), vec![1, 3, 0, 4, 2, 5]);
        assert_eq!(asc.rows[0].time, "2023-11-14 14:13:30");

        let bytes_asc = query(
            &data,
            QueryParams {
                sort: "bytes".to_string(),
                dir: "asc".to_string(),
                ..Default::default()
            },
        );
        assert_eq!(indices(&bytes_asc), vec![3, 0, 1, 2, 4, 5]);
        let bytes_desc = query(
            &data,
            QueryParams {
                sort: "bytes".to_string(),
                ..Default::default()
            },
        );
        assert_eq!(indices(&bytes_desc), vec![5, 4, 2, 1, 0, 3]);

        let status_asc = query(
            &data,
            QueryParams {
                sort: "status".to_string(),
                dir: "asc".to_string(),
                ..Default::default()
            },
        );
        assert_eq!(indices(&status_asc), vec![0, 5, 3, 4, 1, 2]);
        let status_desc = query(
            &data,
            QueryParams {
                sort: "status".to_string(),
                ..Default::default()
            },
        );
        assert_eq!(indices(&status_desc), vec![2, 1, 4, 3, 5, 0]);
    }

    #[test]
    fn pagination_clamps_limit_and_offset() {
        let data = fixture();
        assert_eq!(query(&data, QueryParams::default()).rows.len(), 6);
        let page = query(
            &data,
            QueryParams {
                offset: 1,
                limit: 2,
                ..Default::default()
            },
        );
        assert_eq!(indices(&page), vec![2, 4]);
        assert_eq!(page.total, 6);
        let capped = query(
            &data,
            QueryParams {
                limit: 500,
                ..Default::default()
            },
        );
        assert_eq!(capped.rows.len(), 6);
        let past_end = query(
            &data,
            QueryParams {
                offset: 100,
                ..Default::default()
            },
        );
        assert!(past_end.rows.is_empty());
        assert_eq!(past_end.total, 6);
    }

    #[test]
    fn bandwidth_ranks_all_matched_rows_and_uses_shares() {
        let data = fixture();
        let result = query(
            &data,
            QueryParams {
                limit: 1,
                ..Default::default()
            },
        );
        let bandwidth = &result.bandwidth;
        assert_eq!(bandwidth.total_bytes, 1500);
        assert_eq!(
            bandwidth
                .leaders
                .iter()
                .map(|l| l.ip.as_str())
                .collect::<Vec<_>>(),
            vec!["2.2.2.2", "4.4.4.4", "1.1.1.1", "3.3.3.3"]
        );
        assert_eq!(
            bandwidth
                .leaders
                .iter()
                .map(|l| l.bytes)
                .collect::<Vec<_>>(),
            vec![800, 400, 300, 0]
        );
        assert_eq!(bandwidth.leaders[0].requests, 2);
        assert_eq!(bandwidth.leaders[0].share, 800.0 / 1500.0);
        assert_eq!(bandwidth.leaders[3].share, 0.0);
        assert_eq!(bandwidth.leaders[3].requests, 1);
        assert!(bandwidth.leaders[0].ips.is_empty());
        assert_eq!(
            bandwidth.leaders[0]
                .uas
                .iter()
                .map(|u| (u.ua.as_str(), u.bytes))
                .collect::<Vec<_>>(),
            vec![("UA-C", 800)]
        );

        let filtered = query(
            &data,
            QueryParams {
                status: vec!["500".to_string()],
                ..Default::default()
            },
        );
        assert_eq!(filtered.bandwidth.total_bytes, 300);
        assert_eq!(filtered.bandwidth.leaders.len(), 1);
        assert_eq!(filtered.bandwidth.leaders[0].share, 1.0);

        let six = build(&[
            spec("1.1.1.1", 200, 100, "UA-A", 1),
            spec("2.2.2.2", 200, 200, "UA-A", 2),
            spec("3.3.3.3", 200, 300, "UA-A", 3),
            spec("4.4.4.4", 200, 400, "UA-A", 4),
            spec("5.5.5.5", 200, 500, "UA-A", 5),
            spec("6.6.6.6", 200, 600, "UA-A", 6),
        ]);
        let top = query(&six, QueryParams::default());
        assert_eq!(top.bandwidth.leaders.len(), 5);
        assert_eq!(
            top.bandwidth
                .leaders
                .iter()
                .map(|l| l.bytes)
                .collect::<Vec<_>>(),
            vec![600, 500, 400, 300, 200]
        );
    }

    #[test]
    fn country_bandwidth_skips_unknown_country() {
        let data = fixture();
        let result = query(&data, QueryParams::default());
        let countries = &result.country_bandwidth;
        assert_eq!(countries.total_bytes, 1500);
        assert_eq!(
            countries
                .leaders
                .iter()
                .map(|l| (l.country_name.as_str(), l.bytes, l.requests))
                .collect::<Vec<_>>(),
            vec![
                ("Australia", 800, 2),
                ("Brazil", 400, 1),
                ("United States", 300, 2)
            ]
        );
        assert_eq!(countries.leaders[0].country, "AU");
        assert_eq!(countries.leaders[0].share, 800.0 / 1500.0);
        assert!(countries.leaders[0].uas.is_empty());
        assert_eq!(
            countries.leaders[0]
                .ips
                .iter()
                .map(|i| (i.ip.as_str(), i.bytes))
                .collect::<Vec<_>>(),
            vec![("2.2.2.2", 800)]
        );

        let only_unknown = build(&[spec("9.9.9.9", 200, 123, "UA-A", 1)]);
        assert_eq!(
            query(&only_unknown, QueryParams::default())
                .country_bandwidth
                .total_bytes,
            0
        );
    }

    #[test]
    fn stats_count_non_negative_bytes_and_round_half_up() {
        let data = fixture();
        let stats = query(&data, QueryParams::default()).stats;
        assert_eq!(stats.bytes_sum, 1500);
        assert_eq!(stats.bytes_count, 5);
        assert_eq!(stats.bytes_avg, 300);
        assert_eq!(stats.status_totals, [0, 0, 2, 1, 2, 1]);

        let halves = build(&[
            spec("1.1.1.1", 200, 1, "UA-A", 1),
            spec("1.1.1.1", 200, 2, "UA-A", 2),
        ]);
        assert_eq!(query(&halves, QueryParams::default()).stats.bytes_avg, 2);
    }

    #[test]
    fn empty_results_keep_absent_selections_and_zero_stats() {
        let data = fixture();
        let result = query(
            &data,
            QueryParams {
                status: vec!["999".to_string()],
                ..Default::default()
            },
        );
        assert_eq!(result.total, 0);
        assert!(result.rows.is_empty());
        assert_eq!(result.bandwidth.total_bytes, 0);
        assert!(result.bandwidth.leaders.is_empty());
        assert_eq!(result.country_bandwidth.total_bytes, 0);
        assert_eq!(result.stats.bytes_sum, 0);
        assert_eq!(result.stats.bytes_avg, 0);
        assert_eq!(result.stats.bytes_count, 0);
        assert_eq!(result.facets["status"].distinct, 5);
        assert_eq!(
            values(&result.facets["status"]),
            vec![
                ("200", 2),
                ("301", 1),
                ("403", 1),
                ("404", 1),
                ("500", 1),
                ("999", 0)
            ]
        );
        assert_eq!(result.facets["status"].values.last().unwrap().key, "999");

        let empty = build(&[]);
        let result = query(&empty, QueryParams::default());
        assert_eq!(result.total, 0);
        assert!(result.facets.values().all(|facet| facet.values.is_empty()));
    }

    #[test]
    fn focused_facet_filters_values_and_appends_absent_selection() {
        let data = fixture();
        let focused = query(
            &data,
            QueryParams {
                facet_focus: "ua".to_string(),
                facet_query: "UA-C".to_string(),
                ..Default::default()
            },
        );
        assert_eq!(values(&focused.facets["ua"]), vec![("UA-C", 2)]);
        assert_eq!(focused.facets["ua"].distinct, 4);

        let absent = query(
            &data,
            QueryParams {
                ip: vec!["9.9.9.9".to_string()],
                ..Default::default()
            },
        );
        assert_eq!(
            values(&absent.facets["ip"]),
            vec![
                ("1.1.1.1", 2),
                ("2.2.2.2", 2),
                ("3.3.3.3", 1),
                ("4.4.4.4", 1),
                ("9.9.9.9", 0)
            ]
        );
        // Unknown selections resolve to an empty id set, which legacy treats as no filter.
        assert_eq!(absent.total, 6);
    }
}
