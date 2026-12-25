// Kept for older viewers' tiles: df's columns as strings
// [{Filesystem, 1K-blocks, Used, Available, Use%, Mounted}], real
// filesystems only. New code calls stats.
let mut out = DataArray::new();
for d in stats().get_array("disks").objects() {
    let d = d.object();
    let (total, used) = (d.get_int("total_kb"), d.get_int("used_kb"));
    let mut o = DataObject::new();
    o.put_string("Filesystem", &d.get_string("fs"));
    o.put_string("1K-blocks", &total.to_string());
    o.put_string("Used", &used.to_string());
    o.put_string("Available", &d.get_int("avail_kb").to_string());
    o.put_string("Use%", &format!("{}%", if total > 0 { (used * 100 + total - 1) / total } else { 0 }));
    o.put_string("Mounted", &d.get_string("mount"));
    out.push_object(o);
}
out