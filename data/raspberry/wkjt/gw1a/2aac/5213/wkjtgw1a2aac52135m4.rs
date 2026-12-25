// One read of the whole machine, from procfs/sysfs. Nothing here may panic:
// a missing file or tool leaves its field out. No distro tools (dpkg, apt);
// vcgencmd is used only on a Raspberry Pi and only for what sysfs lacks.
fn read(p: &str) -> String { std::fs::read_to_string(p).unwrap_or_default() }
fn run(cmd: &str, args: &[&str]) -> String {
    match std::process::Command::new(cmd).args(args)
        .stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output() {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => String::new(),
    }
}
// (total, idle) jiffies: the aggregate line first, then one per core
fn cpu_sample() -> Vec<(u64, u64)> {
    let mut v = Vec::new();
    for line in read("/proc/stat").lines() {
        if !line.starts_with("cpu") { break; }
        let n: Vec<u64> = line.split_whitespace().skip(1).filter_map(|x| x.parse().ok()).collect();
        if n.len() < 4 { continue; }
        let idle = n[3] + n.get(4).copied().unwrap_or(0);
        let total: u64 = n.iter().take(8).sum();
        v.push((total, idle));
    }
    v
}
fn usage(a: &(u64, u64), b: &(u64, u64)) -> Option<f64> {
    let dt = b.0.saturating_sub(a.0);
    if dt == 0 { return None; }
    let di = b.1.saturating_sub(a.1).min(dt);
    Some(1.0 - (di as f64 / dt as f64))
}

let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
let mut out = DataObject::new();
out.put_int("time", now);

// --- identity
let mut model = read("/proc/device-tree/model").trim_matches(|c: char| c == '\0' || c.is_whitespace()).to_string();
let is_pi = model.contains("Raspberry Pi");
if model.is_empty() { model = read("/sys/devices/virtual/dmi/id/product_name").trim().to_string(); }
out.put_string("model", &model);
out.put_boolean("is_pi", is_pi);
out.put_string("hostname", read("/proc/sys/kernel/hostname").trim());
out.put_string("kernel", read("/proc/sys/kernel/osrelease").trim());
out.put_string("arch", std::env::consts::ARCH);
let mut os = DataObject::new();
for line in read("/etc/os-release").lines() {
    if let Some((k, v)) = line.split_once('=') {
        let k = k.trim();
        if ["NAME", "PRETTY_NAME", "ID", "ID_LIKE", "VERSION_ID", "VERSION_CODENAME"].contains(&k) {
            os.put_string(k, v.trim().trim_matches('"'));
        }
    }
}
out.put_object("os", os);
let up = read("/proc/uptime");
out.put_int("uptime_s", up.split_whitespace().next().and_then(|x| x.parse::<f64>().ok()).unwrap_or(0.0) as i64);

// --- cpu: usage since the previous call (the baseline is kept in globals),
// so a poll costs no sleep. Only a first call, or one after a minute of
// silence, waits 250 ms to have something to measure from.
let mut globals = DataStore::globals();
let mut prev: Vec<(u64, u64)> = Vec::new();
let mut prev_t = 0i64;
let mut last_usage = -1.0f64;
let mut last_cores: Vec<f64> = Vec::new();
if let Ok(p) = globals.try_get_object("raspberry_cpu") {
    prev_t = p.try_get_int("t").unwrap_or(0);
    last_usage = p.try_get_float("usage").unwrap_or(-1.0);
    let s = p.try_get_string("s").unwrap_or_default();
    for pair in s.split(';') {
        if let Some((a, b)) = pair.split_once(',') {
            if let (Ok(a), Ok(b)) = (a.parse(), b.parse()) { prev.push((a, b)); }
        }
    }
    let c = p.try_get_string("cores").unwrap_or_default();
    last_cores = c.split(',').filter_map(|x| x.parse().ok()).collect();
}
let mut cur = cpu_sample();
if prev.len() != cur.len() || now - prev_t > 60000 || now < prev_t {
    prev = cur;
    prev_t = 0;
    std::thread::sleep(std::time::Duration::from_millis(250));
    cur = cpu_sample();
}
let mut cpu = DataObject::new();
let mut cores = DataArray::new();
let mut core_vals: Vec<f64> = Vec::new();
let mut total_usage = last_usage;
// two viewers polling at once: under half a second there are too few
// ticks to measure, so that call answers with the last measurement
let fresh = prev_t == 0 || now - prev_t >= 500;
for i in 0..cur.len().min(prev.len()) {
    let u = if fresh { usage(&prev[i], &cur[i]) } else { None };
    if i == 0 { if let Some(u) = u { total_usage = u; } }
    else { core_vals.push(u.unwrap_or_else(|| last_cores.get(i - 1).copied().unwrap_or(0.0))); }
}
if total_usage < 0.0 { total_usage = 0.0; }
if fresh {
    let mut keep = DataObject::new();
    keep.put_int("t", now);
    keep.put_float("usage", total_usage);
    keep.put_string("s", &cur.iter().map(|(a, b)| format!("{},{}", a, b)).collect::<Vec<_>>().join(";"));
    keep.put_string("cores", &core_vals.iter().map(|x| format!("{:.4}", x)).collect::<Vec<_>>().join(","));
    globals.put_object("raspberry_cpu", keep);
}
for v in &core_vals { cores.push_float(*v); }
cpu.put_int("count", cur.len().saturating_sub(1) as i64);
cpu.put_float("usage", total_usage);
cpu.put_array("cores", cores);
let mut load = DataArray::new();
for x in read("/proc/loadavg").split_whitespace().take(3) { load.push_float(x.parse::<f64>().unwrap_or(0.0)); }
cpu.put_array("load", load);
if let Ok(khz) = read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq").trim().parse::<i64>() { cpu.put_int("freq_mhz", khz / 1000); }
out.put_object("cpu", cpu);

// --- memory (kB)
let mut mem = DataObject::new();
for line in read("/proc/meminfo").lines() {
    if let Some((k, v)) = line.split_once(':') {
        let k = k.trim();
        if !["MemTotal", "MemAvailable", "MemFree", "Buffers", "Cached", "SwapTotal", "SwapFree"].contains(&k) { continue; }
        if let Some(n) = v.split_whitespace().next().and_then(|x| x.parse::<i64>().ok()) { mem.put_int(k, n); }
    }
}
out.put_object("memory", mem);

// --- temperature: sysfs first, vcgencmd only as a fallback
let mut temp = DataObject::new();
let mut tc: Option<f64> = None;
let mut fallback: Option<f64> = None;
for i in 0..10 {
    let base = format!("/sys/class/thermal/thermal_zone{}", i);
    let v = read(&format!("{}/temp", base));
    if let Ok(m) = v.trim().parse::<f64>() {
        let kind = read(&format!("{}/type", base)).to_lowercase();
        if kind.contains("cpu") || kind.contains("soc") || kind.contains("x86_pkg") { tc = Some(m / 1000.0); temp.put_string("source", kind.trim()); break; }
        if fallback.is_none() { fallback = Some(m / 1000.0); }
    }
}
if tc.is_none() { if let Some(f) = fallback { tc = Some(f); temp.put_string("source", "thermal_zone"); } }
if tc.is_none() && is_pi {
    let s = run("vcgencmd", &["measure_temp"]);
    if let Some(v) = s.split('=').nth(1) {
        if let Ok(c) = v.trim().trim_end_matches("'C").parse::<f64>() { tc = Some(c); temp.put_string("source", "vcgencmd"); }
    }
}
if let Some(c) = tc { temp.put_float("c", c); temp.put_float("f", c * 9.0 / 5.0 + 32.0); }
out.put_object("temp", temp);

// --- fan (hwmon) and the Pi firmware's throttling flags
for i in 0..16 {
    let base = format!("/sys/class/hwmon/hwmon{}", i);
    if let Ok(rpm) = read(&format!("{}/fan1_input", base)).trim().parse::<i64>() {
        let mut fan = DataObject::new();
        fan.put_int("rpm", rpm);
        if let Ok(p) = read(&format!("{}/pwm1", base)).trim().parse::<i64>() { fan.put_int("pwm", p); }
        out.put_object("fan", fan);
        break;
    }
}
if is_pi {
    let s = run("vcgencmd", &["get_throttled"]);
    if let Some(v) = s.trim().split('=').nth(1) {
        if let Ok(bits) = i64::from_str_radix(v.trim().trim_start_matches("0x"), 16) {
            let mut t = DataObject::new();
            t.put_string("raw", v.trim());
            t.put_boolean("under_voltage", bits & 0x1 != 0);
            t.put_boolean("freq_capped", bits & 0x2 != 0);
            t.put_boolean("throttled", bits & 0x4 != 0);
            t.put_boolean("soft_temp_limit", bits & 0x8 != 0);
            t.put_boolean("under_voltage_occurred", bits & 0x10000 != 0);
            t.put_boolean("freq_capped_occurred", bits & 0x20000 != 0);
            t.put_boolean("throttled_occurred", bits & 0x40000 != 0);
            t.put_boolean("soft_temp_limit_occurred", bits & 0x80000 != 0);
            out.put_object("throttled", t);
        }
    }
}

// --- disks: real filesystems only, one row per device (its shortest mount)
let pseudo = ["tmpfs", "devtmpfs", "proc", "sysfs", "squashfs", "overlay", "efivarfs", "ramfs", "devpts", "cgroup", "cgroup2", "autofs", "debugfs", "tracefs", "securityfs", "pstore", "bpf", "configfs", "fusectl", "mqueue", "hugetlbfs", "binfmt_misc", "nsfs", "fuse.portal"];
let mut rows: Vec<(String, String, String, i64, i64, i64)> = Vec::new();
for line in run("df", &["-kPT"]).lines().skip(1) {
    let c: Vec<&str> = line.split_whitespace().collect();
    if c.len() < 7 { continue; }
    let (fs, ty) = (c[0].to_string(), c[1].to_string());
    let total = c[2].parse::<i64>().unwrap_or(0);
    if total <= 0 || pseudo.contains(&ty.as_str()) { continue; }
    let mount = c[6..].join(" ");
    let (used, avail) = (c[3].parse::<i64>().unwrap_or(0), c[4].parse::<i64>().unwrap_or(0));
    if let Some(r) = rows.iter_mut().find(|r| r.0 == fs) {
        if mount.len() < r.2.len() { r.2 = mount; }
        continue;
    }
    rows.push((fs, ty, mount, total, used, avail));
}
let mut disks = DataArray::new();
for (fs, ty, mount, total, used, avail) in rows {
    let mut d = DataObject::new();
    d.put_string("fs", &fs);
    d.put_string("type", &ty);
    d.put_string("mount", &mount);
    d.put_int("total_kb", total);
    d.put_int("used_kb", used);
    d.put_int("avail_kb", avail);
    disks.push_object(d);
}
out.put_array("disks", disks);
out