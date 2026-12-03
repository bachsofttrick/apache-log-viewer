
use super::*;
use crate::country::NoCountryLookup;

fn sample_data() -> LogData {
    let line = b"1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 200 1 \"-\" \"UA\"";
    parse_files(
        vec![InputFile {
            name: "access_log".into(),
            bytes: line.to_vec(),
        }],
        &NoCountryLookup,
    )
}

#[test]
fn storing_a_new_dataset_releases_the_previous_one() {
    let state = AppState {
        datasets: Arc::new(RwLock::new(HashMap::new())),
        country: Arc::new(NoCountryLookup),
        mmdb_path: String::new(),
        static_dir: PathBuf::new(),
    };
    let first_id = "1".to_string();
    let first = {
        let data = Arc::new(sample_data());
        state
            .datasets
            .write()
            .unwrap()
            .insert(first_id.clone(), data.clone());
        data
    };
    assert_eq!(Arc::strong_count(&first), 2);

    let second_id = "2".to_string();
    store_dataset(&state, second_id.clone(), sample_data());

    let datasets = state.datasets.read().unwrap();
    assert_eq!(datasets.len(), 1);
    assert!(!datasets.contains_key(&first_id));
    assert!(datasets.contains_key(&second_id));
    assert_eq!(Arc::strong_count(&first), 1);
}

#[test]
fn label_uses_single_name_or_first_plus_count() {
    let one = vec![InputFile {
        name: "access_log".into(),
        bytes: vec![],
    }];
    assert_eq!(dataset_label(&one), "access_log");

    let many = vec![
        InputFile {
            name: "access_log".into(),
            bytes: vec![],
        },
        InputFile {
            name: "access_log.1".into(),
            bytes: vec![],
        },
        InputFile {
            name: "access_log.2".into(),
            bytes: vec![],
        },
    ];
    assert_eq!(dataset_label(&many), "access_log + 2 more");
}

#[test]
fn availability_flag_tracks_the_loaded_reader() {
    set_country_available(true);
    assert!(country_available());
    set_country_available(false);
    assert!(!country_available());
}
