"""Build static JSON files for the UNIR map page's TML transit API."""
import csv, glob, hashlib, io, json, os, sys, time, urllib.error, urllib.parse, urllib.request, zipfile
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

PLANS_URL = "https://go.tmlmobilidade.pt/hub/api/v1/53JAZ/plans"
AGENCY_IDS = ["KJTOU", "1H6XC", "OP1VZ", "VZAS3", "8NDX4"]
ID_FIELDS = ("_id", "id", "plan_id", "code")
URL_FIELDS = ("operation_gtfs_normalized_url", "gtfs_url", "gtfs", "download_url", "file_url", "url")
DROP_FILES = set()
DROP_COLS = set()
KEYS = {
    "agency.txt": ("agency_id",), "stops.txt": ("stop_id",),
    "routes.txt": ("route_id",), "trips.txt": ("trip_id",),
    "calendar.txt": ("service_id",), "calendar_dates.txt": ("service_id", "date"),
    "shapes.txt": ("shape_id", "shape_pt_sequence"),
    "stop_times.txt": ("trip_id", "stop_sequence"),
}

def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "tml-gtfs-api/1.0"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            if exc.code not in (408, 425, 429) and exc.code < 500:
                raise
            error = exc
        except (TimeoutError, urllib.error.URLError, OSError) as exc:
            error = exc
        if attempt == 2:
            raise error
        delay = 2 ** (attempt + 1)
        print(f"Download failed ({error}); retrying in {delay}s ({attempt + 2}/3)", file=sys.stderr)
        time.sleep(delay)

def first(d, fields):
    return next((d[f] for f in fields if d.get(f)), None)

def set_output(k, v):
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f: f.write(f"{k}={v}\n")

state = None
if os.environ.get("LOCAL_DIR"):
    zip_paths = sorted(glob.glob(os.path.join(os.environ["LOCAL_DIR"], "*.zip")))
    zip_paths = [p for p in zip_paths if "merged" not in os.path.basename(p)]
else:
    plans = json.loads(get(PLANS_URL))
    if isinstance(plans, dict): plans = next((v for v in plans.values() if isinstance(v, list)), [plans])
    active_by_agency = {}
    for plan in plans:
        agency_id = str(plan.get("agency_id") or "").strip().upper()
        if agency_id not in AGENCY_IDS:
            continue
        if plan.get("is_active") is True:
            active_by_agency.setdefault(agency_id, []).append(plan)
    missing = [agency_id for agency_id in AGENCY_IDS if not active_by_agency.get(agency_id)]
    duplicates = [agency_id for agency_id in AGENCY_IDS if len(active_by_agency.get(agency_id, [])) > 1]
    if missing or duplicates:
        details = []
        if missing: details.append(f"no active plan for agency IDs: {missing}")
        if duplicates: details.append(f"multiple active plans for agency IDs: {duplicates}")
        sys.exit("Invalid active plans: " + "; ".join(details))
    selected = [active_by_agency[agency_id][0] for agency_id in AGENCY_IDS]
    urls = [first(plan, URL_FIELDS) for plan in selected]
    if any(not url for url in urls):
        missing_urls = [plan.get("agency_id") for plan, url in zip(selected, urls) if not url]
        sys.exit(f"Active plans have no GTFS download URL for agency IDs: {missing_urls}")
    state = hashlib.sha256(json.dumps(selected, sort_keys=True).encode()).hexdigest()
    if os.path.exists("last_state.txt") and open("last_state.txt").read() == state and not os.environ.get("FORCE"):
        set_output("changed", "false"); sys.exit(0)
    os.makedirs("zips", exist_ok=True)
    zip_paths = []
    for agency_id, plan, url in zip(AGENCY_IDS, selected, urls):
        path = f"zips/{agency_id}.zip"
        with open(path, "wb") as f: f.write(get(url))
        zip_paths.append(path)

zips = [zipfile.ZipFile(p) for p in zip_paths]
files = {n for z in zips for n in z.namelist() if n.endswith(".txt")} - DROP_FILES
def reader(z, name): return csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8-sig", newline=""))
feed_end_dates = []
for z in zips:
    if "feed_info.txt" in z.namelist():
        info = next(reader(z, "feed_info.txt"), {})
        if info.get("feed_end_date", "").isdigit():
            feed_end_dates.append(info["feed_end_date"])
os.makedirs("merged", exist_ok=True)
for name in sorted(files):
    cols = []
    for z in zips:
        if name in z.namelist():
            for c in reader(z, name).fieldnames or []:
                if c not in DROP_COLS and c not in cols: cols.append(c)
    seen, key_cols = set(), KEYS.get(name, ())
    with open(f"merged/{name}", "w", newline="", encoding="utf-8") as out:
        w = csv.DictWriter(out, cols, extrasaction="ignore", restval="", lineterminator="\n"); w.writeheader()
        for z in zips:
            if name not in z.namelist(): continue
            for row in reader(z, name):
                if row.get("agency_id"): row["agency_id"] = row["agency_id"].upper()
                if key_cols:
                    key = tuple(row.get(c, "") for c in key_cols)
                    if key in seen: continue
                    seen.add(key)
                elif name == "feed_info.txt":
                    if seen: continue
                    seen.add(1)
                w.writerow(row)
            
def rows(name):
    path = f"merged/{name}"
    return list(csv.DictReader(open(path, encoding="utf-8", newline=""))) if os.path.exists(path) else []
def dump(obj, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f: json.dump(obj, f, separators=(",", ":"), ensure_ascii=False)
def safe_id(value): return str(value).replace("/", "_").replace("\\", "_")

stops = [{"stop_id": r.get("stop_id", ""), "stop_name": r.get("stop_name", ""),
          "stop_lat": r.get("stop_lat", ""), "stop_lon": r.get("stop_lon", "")} for r in rows("stops.txt")]
stop_by_id = {s["stop_id"]: s for s in stops}
dump({"stops": stops}, "site/stops/list.json")
dump(stops, "site/all-stops.json")

route_rows = rows("routes.txt")
route_by_id = {r.get("route_id", ""): r for r in route_rows}
routes = []
for r in route_rows:
    rid = r.get("route_id", "")
    if not rid: continue
    routes.append({"route_id": rid, "route_short_name": r.get("route_short_name") or r.get("line_short_name") or r.get("line_id") or rid,
                   "route_long_name": r.get("route_long_name") or r.get("line_long_name", ""),
                   "route_color": r.get("route_color", ""), "route_text_color": r.get("route_text_color", ""),
                   "operator_id": str(r.get("agency_id") or "").strip().lower(),
                   "agency_id": r.get("agency_id", ""), "line_id": r.get("line_id", "")})
dump({"routes": routes}, "site/routes/list.json")

trips_by_key = {}
for t in rows("trips.txt"):
    rid = t.get("route_id", "")
    if not rid: continue
    direction = t.get("direction_id") or "0"
    trips_by_key.setdefault((rid, direction), t)
stop_times = {}
for st in rows("stop_times.txt"):
    stop_times.setdefault(st.get("trip_id", ""), []).append(st)
shapes = {}
for p in rows("shapes.txt"):
    shapes.setdefault(p.get("shape_id", ""), []).append(p)
for points in shapes.values(): points.sort(key=lambda p: int(p.get("shape_pt_sequence") or 0))

today = datetime.now(ZoneInfo("Europe/Lisbon")).date()
end_key = max(feed_end_dates, default=today.strftime("%Y%m%d"))
try:
    schedule_end = datetime.strptime(end_key, "%Y%m%d").date()
except ValueError:
    schedule_end = today
if schedule_end < today:
    schedule_end = today
    
calendar_by_service = {r.get("service_id", ""): r for r in rows("calendar.txt")}
exceptions_by_date = {}
for exception in rows("calendar_dates.txt"):
    exceptions_by_date.setdefault(exception.get("date", ""), []).append(exception)
trips_by_service = {}
for trip in rows("trips.txt"):
    trips_by_service.setdefault(trip.get("service_id", ""), []).append(trip)
schedule_by_stop = {stop_id: {} for stop_id in stop_by_id}
schedule_date = today
while schedule_date <= schedule_end:
    date_key = schedule_date.strftime("%Y%m%d")
    weekday = schedule_date.strftime("%A").lower()
    active_services = {
        service_id for service_id, cal in calendar_by_service.items()
        if cal.get("start_date", "") <= date_key <= cal.get("end_date", "") and cal.get(weekday) == "1"
    }
    for exception in exceptions_by_date.get(date_key, []):
        service_id = exception.get("service_id", "")
        if exception.get("exception_type") == "1": active_services.add(service_id)
        elif exception.get("exception_type") == "2": active_services.discard(service_id)

    departures_by_stop = {}
    for service_id in active_services:
        for trip in trips_by_service.get(service_id, []):
            route = route_by_id.get(trip.get("route_id", ""), {})
            for st in stop_times.get(trip.get("trip_id", ""), []):
                stop_id = st.get("stop_id", "")
                if stop_id not in stop_by_id: continue
                departure = st.get("departure_time") or st.get("arrival_time", "")
                departures_by_stop.setdefault(stop_id, []).append({
                    "stop_id": stop_id,
                    "route_short_name": route.get("route_short_name") or route.get("line_short_name") or route.get("line_id", ""),
                    "trip_headsign": trip.get("trip_headsign", ""), "trip_id": trip.get("trip_id", ""),
                    "departure_time": departure, "arrival_time": st.get("arrival_time", departure),
                })
    date_iso = schedule_date.isoformat()
    for stop_id, departures in departures_by_stop.items():
        departures.sort(key=lambda d: tuple(int(n) for n in (d["departure_time"] or "0:0:0").split(":")))
        schedule_by_stop[stop_id][date_iso] = departures
    schedule_date += timedelta(days=1)

for stop_id, schedules in schedule_by_stop.items():
    dump({"start_date": today.isoformat(), "end_date": schedule_end.isoformat(), "schedules": schedules},
         f"site/stops/{safe_id(stop_id)}/schedules.json")

for (rid, direction), trip in trips_by_key.items():
    points = [{"shape_pt_lat": p.get("shape_pt_lat", ""), "shape_pt_lon": p.get("shape_pt_lon", ""),
               "shape_pt_sequence": p.get("shape_pt_sequence", "")} for p in shapes.get(trip.get("shape_id", ""), [])]
    ordered = sorted(stop_times.get(trip.get("trip_id", ""), []), key=lambda x: int(x.get("stop_sequence") or 0))
    route_stops = [stop_by_id[s.get("stop_id", "")] for s in ordered if s.get("stop_id") in stop_by_id]
    base = f"site/route/{safe_id(rid)}/{safe_id(direction)}"
    dump({"shape": points, "shape_id": trip.get("shape_id", ""), "route_id": rid, "direction_id": int(direction)}, base + "/shape.json")
    dump({"stops": route_stops, "route_id": rid, "direction_id": int(direction)}, base + "/stops.json")

line_index = {}
for r in routes:
    line_id = r["line_id"] or r["route_short_name"]
    entry = line_index.setdefault(line_id, {"line_id": line_id, "name": r["route_long_name"], "color": r["route_color"], "text_color": r["route_text_color"], "directions": set(), "variants": []})
    entry["variants"].append(r["route_id"])
for rid, direction in trips_by_key:
    route = route_by_id.get(rid, {}); line_id = route.get("line_id") or route.get("route_short_name") or rid
    if line_id in line_index: line_index[line_id]["directions"].add(int(direction))
for entry in line_index.values(): entry["directions"] = sorted(entry["directions"])
dump(sorted(line_index.values(), key=lambda x: x["line_id"]), "site/lines.json")
for line_id, entry in line_index.items():
    by_direction = {}
    for (rid, direction), trip in trips_by_key.items():
        route = route_by_id.get(rid, {})
        route_line = route.get("line_id") or route.get("route_short_name") or rid
        if route_line != line_id: continue
        ordered = sorted(stop_times.get(trip.get("trip_id", ""), []), key=lambda x: int(x.get("stop_sequence") or 0))
        ordered_stops = [stop_by_id[s.get("stop_id", "")] for s in ordered if s.get("stop_id") in stop_by_id]
        by_direction.setdefault(direction, []).append({
            "route_id": rid, "pattern_id": trip.get("pattern_id", ""),
            "headsign": trip.get("trip_headsign", ""), "shape_id": trip.get("shape_id", ""),
            "stops": ordered_stops,
        })
    for direction, variants in by_direction.items():
        dump({"line_id": line_id, "direction": int(direction), "variants": variants},
             f"site/lines/{safe_id(line_id)}/{safe_id(direction)}.json")
dump({"built_at": int(time.time()), "feeds": len(zips), "stops": len(stops), "lines": len(line_index)}, "site/meta.json")
if state: open("last_state.txt", "w").write(state)
set_output("changed", "true")
print("Built", len(stops), "stops,", len(routes), "routes,", len(trips_by_key), "route directions")
