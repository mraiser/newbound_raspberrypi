// /etc/os-release as {KEY: value}, quotes removed; empty when the file is absent.
let mut o = DataObject::new();
for line in std::fs::read_to_string("/etc/os-release").unwrap_or_default().lines() {
    if let Some((k, v)) = line.split_once('=') {
        let k = k.trim();
        if k.is_empty() || k.starts_with('#') { continue; }
        o.put_string(k, v.trim().trim_matches('"'));
    }
}
o