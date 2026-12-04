
use super::*;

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
fn facet_top_values_use_highest_counts_not_first_keys() {
    let paths: [&str; 15] = [
        "/p00", "/p01", "/p02", "/p03", "/p04", "/p05", "/p06", "/p07", "/p08", "/p09", "/p10",
        "/p11", "/p12", "/p13", "/p14",
    ];
    let mut specs = Vec::new();
    for (index, path) in paths.iter().enumerate() {
        for _ in 0..=index {
            specs.push(Spec {
                path,
                ..spec("1.1.1.1", 200, 1, "UA-A", 1)
            });
        }
    }
    let data = build(&specs);
    let result = query(&data, QueryParams::default());
    let expected: Vec<(&str, usize)> = paths
        .iter()
        .rev()
        .take(12)
        .enumerate()
        .map(|(rank, path)| (*path, 15 - rank))
        .collect();
    assert_eq!(values(&result.facets["path"]), expected);
    assert_eq!(result.facets["path"].distinct, 15);
}

#[test]
fn facet_limit_expands_only_the_requested_facet() {
    let paths: [&str; 15] = [
        "/p00", "/p01", "/p02", "/p03", "/p04", "/p05", "/p06", "/p07", "/p08", "/p09", "/p10",
        "/p11", "/p12", "/p13", "/p14",
    ];
    let specs: Vec<Spec> = paths
        .iter()
        .map(|path| Spec {
            path,
            ..spec("1.1.1.1", 200, 1, "UA-A", 1)
        })
        .collect();
    let data = build(&specs);
    let result = query(
        &data,
        QueryParams {
            facet_limits: [("path".to_string(), 60)].into_iter().collect(),
            ..Default::default()
        },
    );
    assert_eq!(result.facets["path"].values.len(), 15);
    assert_eq!(result.facets["path"].distinct, 15);
    assert_eq!(result.facets["ip"].values.len(), 1);
}

#[test]
fn facet_ties_keep_lexicographically_smallest_values() {
    let paths: [&str; 14] = [
        "/a00", "/a01", "/a02", "/a03", "/a04", "/a05", "/a06", "/a07", "/a08", "/a09", "/a10",
        "/a11", "/a12", "/a13",
    ];
    let mut specs: Vec<Spec> = paths
        .iter()
        .map(|path| Spec {
            path,
            ..spec("1.1.1.1", 200, 1, "UA-A", 1)
        })
        .collect();
    for _ in 0..20 {
        specs.push(Spec {
            path: "/zzz",
            ..spec("1.1.1.1", 200, 1, "UA-A", 1)
        });
    }
    let data = build(&specs);
    let result = query(&data, QueryParams::default());
    let mut expected: Vec<(&str, usize)> = vec![("/zzz", 20)];
    expected.extend(paths[..11].iter().map(|path| (*path, 1)));
    assert_eq!(values(&result.facets["path"]), expected);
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
    // Unknown selections resolve to an empty id set, which selects nothing.
    assert_eq!(absent.total, 6);
}
