use maxminddb::geoip2::{self, Names};
use std::net::IpAddr;

pub trait CountryLookup: Send + Sync {
    fn lookup(&self, ip: &str) -> Option<(String, String)>;
}

pub struct MmdbCountryLookup {
    reader: maxminddb::Reader<Vec<u8>>,
}

impl MmdbCountryLookup {
    pub fn open(path: &str) -> Result<Self, String> {
        let reader = maxminddb::Reader::open_readfile(path).map_err(|error| format!("{error}"))?;
        Ok(Self { reader })
    }
}

impl CountryLookup for MmdbCountryLookup {
    fn lookup(&self, ip: &str) -> Option<(String, String)> {
        let address: IpAddr = ip.parse().ok()?;
        let located = self
            .reader
            .lookup(address)
            .ok()?
            .decode::<geoip2::Country>()
            .ok()??;
        let record = if !located.country.is_empty() {
            &located.country
        } else {
            &located.registered_country
        };
        let name = preferred_name(&record.names)?;
        Some((name.to_string(), record.iso_code.unwrap_or("").to_string()))
    }
}

fn preferred_name<'a>(names: &Names<'a>) -> Option<&'a str> {
    names
        .english
        .or(names.brazilian_portuguese)
        .or(names.simplified_chinese)
        .or(names.german)
        .or(names.spanish)
        .or(names.french)
        .or(names.japanese)
        .or(names.russian)
}

pub struct NoCountryLookup;

impl CountryLookup for NoCountryLookup {
    fn lookup(&self, _ip: &str) -> Option<(String, String)> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DB_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/db/GeoLite2-Country.mmdb");

    #[test]
    fn no_country_lookup_always_returns_none() {
        let lookup = NoCountryLookup;
        assert_eq!(lookup.lookup("8.8.8.8"), None);
        assert_eq!(lookup.lookup("not-an-ip"), None);
    }

    #[test]
    fn open_reports_missing_database() {
        let missing = concat!(env!("CARGO_MANIFEST_DIR"), "/missing-country.mmdb");
        let error = match MmdbCountryLookup::open(missing) {
            Ok(_) => panic!("missing database must fail to open"),
            Err(error) => error,
        };
        assert!(!error.is_empty());
    }

    #[test]
    fn preferred_name_uses_english_then_brazilian_then_any_other() {
        let mut names = Names {
            brazilian_portuguese: Some("Brasil"),
            simplified_chinese: Some("中国"),
            german: Some("Deutschland"),
            ..Names::default()
        };
        assert_eq!(preferred_name(&names), Some("Brasil"));
        names.english = Some("Brazil");
        assert_eq!(preferred_name(&names), Some("Brazil"));
        names.english = None;
        names.brazilian_portuguese = None;
        assert_eq!(preferred_name(&names), Some("中国"));
        assert_eq!(preferred_name(&Names::default()), None);
    }

    #[test]
    fn mmdb_lookup_returns_names_and_codes_from_bundled_database() {
        if !std::path::Path::new(DB_PATH).exists() {
            eprintln!("skipping MMDB lookup test: {DB_PATH} not present");
            return;
        }
        let lookup = MmdbCountryLookup::open(DB_PATH).unwrap();
        assert_eq!(
            lookup.lookup("8.8.8.8"),
            Some(("United States".to_string(), "US".to_string()))
        );
        assert_eq!(
            lookup.lookup("1.1.1.1"),
            Some(("Australia".to_string(), "AU".to_string()))
        );
        assert_eq!(
            lookup.lookup("104.22.182.85"),
            Some(("Brazil".to_string(), "BR".to_string()))
        );
        assert_eq!(lookup.lookup("garbage"), None);
    }
}
