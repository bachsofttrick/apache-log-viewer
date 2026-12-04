use super::{
    Compiled, Facet, FacetValue, QueryParams, column_value, dict_for, matches, selected_values,
};
use crate::model::LogData;
use rayon::prelude::*;
use std::borrow::Cow;
use std::cmp::{Ordering, Reverse};
use std::collections::{BTreeSet, BinaryHeap, HashMap};

#[derive(Eq, PartialEq)]
struct FacetRank<'a> {
    count: usize,
    value: Cow<'a, str>,
    key: i64,
}

impl Ord for FacetRank<'_> {
    fn cmp(&self, other: &Self) -> Ordering {
        self.count
            .cmp(&other.count)
            .then_with(|| other.value.cmp(&self.value))
            .then_with(|| other.key.cmp(&self.key))
    }
}

impl PartialOrd for FacetRank<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn count_field(
    data: &LogData,
    field: &str,
    params: &QueryParams,
    f: &Compiled,
) -> (Vec<(i64, usize)>, usize) {
    if let Some(dict) = dict_for(data, field) {
        let width = dict.values.len();
        let dense: Vec<usize> = (0..data.time_ms.len())
            .into_par_iter()
            .fold(
                || vec![0usize; width],
                |mut counts, row| {
                    if matches(data, row, params, f, Some(field)) {
                        counts[column_value(data, field, row) as usize] += 1;
                    }
                    counts
                },
            )
            .reduce(
                || vec![0usize; width],
                |mut left, right| {
                    for (slot, count) in left.iter_mut().zip(right) {
                        *slot += count;
                    }
                    left
                },
            );
        let distinct = dense.iter().filter(|&&count| count > 0).count();
        let values = dense
            .into_iter()
            .enumerate()
            .filter(|(_, count)| *count > 0)
            .map(|(key, count)| (key as i64, count))
            .collect();
        (values, distinct)
    } else {
        let counts: HashMap<i64, usize> = (0..data.time_ms.len())
            .into_par_iter()
            .fold(HashMap::new, |mut counts, row| {
                if matches(data, row, params, f, Some(field)) {
                    let key = if field == "statusClass" {
                        (data.status[row] / 100) as i64
                    } else {
                        column_value(data, field, row)
                    };
                    *counts.entry(key).or_insert(0) += 1;
                }
                counts
            })
            .reduce(HashMap::new, |mut left, right| {
                for (key, count) in right {
                    *left.entry(key).or_default() += count;
                }
                left
            });
        let distinct = counts.len();
        (counts.into_iter().collect(), distinct)
    }
}

pub(super) fn facet_values(
    data: &LogData,
    field: &str,
    params: &QueryParams,
    f: &Compiled,
) -> Facet {
    let focused = f.facet_focus == field && !f.facet_query.is_empty();
    let base = if focused { 60 } else { 12 };
    let limit = f.facet_limits.get(field).copied().unwrap_or(base).max(base);
    let (counts, distinct) = count_field(data, field, params, f);
    let dict = dict_for(data, field);
    let mut top: BinaryHeap<Reverse<FacetRank<'_>>> = BinaryHeap::with_capacity(limit);
    for (key, count) in counts {
        let value = match dict {
            Some(d) => match d.values.get(key as usize) {
                Some(value) => Cow::Borrowed(value.as_str()),
                None => Cow::Owned(key.to_string()),
            },
            None => Cow::Owned(key.to_string()),
        };
        if focused && !value.to_lowercase().contains(&f.facet_query) {
            continue;
        }
        let entry = Reverse(FacetRank { count, value, key });
        if top.len() < limit {
            top.push(entry);
        } else if entry < *top.peek().unwrap() {
            top.pop();
            top.push(entry);
        }
    }
    let mut values: Vec<FacetValue> = top
        .into_iter()
        .map(|Reverse(rank)| FacetValue {
            value: rank.value.into_owned(),
            count: rank.count,
            key: rank.key.to_string(),
        })
        .collect();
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
