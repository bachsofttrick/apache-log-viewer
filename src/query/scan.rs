use super::bandwidth::Agg;
use super::{Compiled, QueryParams, matches};
use crate::model::LogData;
use rayon::prelude::*;

const CHUNK: usize = 1_000_000;

#[derive(Default)]
pub(super) struct Scan {
    pub(super) matched: Vec<u32>,
    pub(super) by_ip: Vec<Agg>,
    pub(super) by_country: Vec<Agg>,
    pub(super) bytes_sum: i64,
    pub(super) bytes_count: usize,
    pub(super) status_totals: [usize; 6],
}

impl Scan {
    fn new(data: &LogData) -> Scan {
        Scan {
            by_ip: vec![Agg::default(); data.dict_ip.values.len()],
            by_country: vec![Agg::default(); data.dict_country.values.len()],
            ..Scan::default()
        }
    }

    fn add(&mut self, data: &LogData, params: &QueryParams, f: &Compiled, row: usize) {
        if !matches(data, row, params, f, None) {
            return;
        }
        self.matched.push(row as u32);
        let row_bytes = data.bytes[row].max(0);
        if data.bytes[row] >= 0 {
            self.bytes_sum += data.bytes[row];
            self.bytes_count += 1;
        }

        let ip_stat = &mut self.by_ip[data.ip[row] as usize];
        ip_stat.bytes += row_bytes;
        ip_stat.requests += 1;
        *ip_stat.uas.entry(data.ua[row]).or_default() += row_bytes;

        let country_stat = &mut self.by_country[data.country[row] as usize];
        country_stat.bytes += row_bytes;
        country_stat.requests += 1;
        *country_stat.ips.entry(data.ip[row]).or_default() += row_bytes;

        let class = data.status[row] / 100;
        if (1..=5).contains(&class) {
            self.status_totals[class as usize] += 1;
        }
    }

    fn merge(&mut self, other: Scan) {
        self.matched.extend(other.matched);
        for (slot, agg) in self.by_ip.iter_mut().zip(other.by_ip) {
            slot.merge(agg);
        }
        for (slot, agg) in self.by_country.iter_mut().zip(other.by_country) {
            slot.merge(agg);
        }
        self.bytes_sum += other.bytes_sum;
        self.bytes_count += other.bytes_count;
        for (slot, count) in self.status_totals.iter_mut().zip(other.status_totals) {
            *slot += count;
        }
    }
}

pub(super) fn scan_rows(data: &LogData, params: &QueryParams, f: &Compiled) -> Scan {
    let n = data.time_ms.len();
    let rows: Vec<usize> = if f.sort == "time" {
        if f.asc {
            data.order.iter().map(|&row| row as usize).collect()
        } else {
            (0..n).rev().map(|k| data.order[k] as usize).collect()
        }
    } else {
        (0..n).collect()
    };

    let folded: Vec<Scan> = rows
        .par_chunks(CHUNK)
        .map(|chunk| {
            let mut scan = Scan::new(data);
            for &row in chunk {
                scan.add(data, params, f, row);
            }
            scan
        })
        .collect();
    folded.into_par_iter().reduce(
        || Scan::new(data),
        |mut left, right| {
            left.merge(right);
            left
        },
    )
}
