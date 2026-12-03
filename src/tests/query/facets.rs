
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
