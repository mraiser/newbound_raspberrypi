// Kept for older viewers' tiles: every /proc/meminfo line as {key: kB}.
// New code calls stats. A line that does not parse is skipped, never a panic.
let mut mem = DataObject::new();
let s = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
for line in s.lines() {
    if let Some((k, v)) = line.split_once(':') {
        if let Some(n) = v.split_whitespace().next().and_then(|x| x.parse::<i64>().ok()) { mem.put_int(k.trim(), n); }
    }
}
if s.is_empty() { mem.put_string("err", "N/A"); }
mem