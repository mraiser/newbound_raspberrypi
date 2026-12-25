// Kept for older viewers' tiles: {count, usage (0..1)}. New code calls stats.
let s = stats();
let c = s.get_object("cpu");
let mut o = DataObject::new();
o.put_int("count", c.get_int("count"));
o.put_float("usage", c.get_float("usage"));
o