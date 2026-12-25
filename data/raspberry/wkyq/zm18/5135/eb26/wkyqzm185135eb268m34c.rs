// Kept for older viewers' tiles: {temp_c, temp_f} as numbers, or the
// strings "N/A" when the machine reports no temperature. New code calls stats.
let t = stats().get_object("temp");
let mut o = DataObject::new();
if t.has("c") {
    o.put_float("temp_c", t.get_float("c"));
    o.put_float("temp_f", t.get_float("f"));
}
else {
    o.put_string("temp_c", "N/A");
    o.put_string("temp_f", "N/A");
}
o