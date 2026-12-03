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
#[path = "tests/country.rs"]
mod tests;
