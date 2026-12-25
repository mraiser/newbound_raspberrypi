// The board's model string, or "UNKNOWN DEVICE" (the word older pages test for).
let m = std::fs::read_to_string("/proc/device-tree/model").unwrap_or_default();
let m = m.trim_matches(|c: char| c == '\0' || c.is_whitespace());
if m.is_empty() { "UNKNOWN DEVICE".to_string() } else { m.to_string() }