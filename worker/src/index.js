const headers = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "*",
  "cache-control": "public, max-age=3600",
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
const encodeAssetId = (value) => encodeURIComponent(value);
const liveHeaders = { ...headers, "cache-control": "no-store" };
const liveJson = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: liveHeaders });
const agencyPrefixes = new Map(["KJTOU", "1H6XC", "OP1VZ", "VZAS3", "8NDX4"].map((agency, index) => [agency, index + 1]));
const liveCacheTtl = 5000;
let liveCache = null;
let liveCacheExpiresAt = 0;
const realtimeCacheTtl = 5000;
const realtimeMatchWindow = 60;
const realtimeMaxAge = 600;
const realtimeMaxQueries = 80;
let realtimeCache = null;
let realtimeCacheExpiresAt = 0;
const stripBrackets = (value) => String(value ?? "").replace(/^(?:\[[^\]]+\])+/, "");
const toNumber = (value) => {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

async function getLiveVehicles() {
  if (liveCache && Date.now() < liveCacheExpiresAt) return liveCache;
  const vehicles = await loadLiveVehicles();
  if (vehicles) {
    liveCache = vehicles;
    liveCacheExpiresAt = Date.now() + liveCacheTtl;
  }
  return vehicles ?? liveCache;
}

async function loadLiveVehicles() {
  try {
    const response = await fetch("https://go.tmlmobilidade.pt/hub/api/v1/53JAZ/vehicles/positions/gtfs", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;

    const payload = await response.json();
    const vehicles = (payload?.data?.entity ?? []).map(({ vehicle }) => {
      const routeId = vehicle?.trip?.route_id ?? "";
      const agencyId = routeId.match(/^\[([^\]]+)\]/)?.[1]?.toUpperCase();
      const prefix = agencyPrefixes.get(agencyId);
      const vehicleId = vehicle?.vehicle?.id;
      const id = vehicleId == null ? "" : String(vehicleId).replace(/^\[[^\]]+\]/, "");
      const tripId = String(vehicle?.trip?.trip_id ?? "").replace(/^(?:\[[^\]]+\])+/, "");

      return {
        agencyId,
        id: prefix && id ? `${prefix}|${id}` : "",
        routeId: routeId.replace(/^\[[^\]]+\]/, ""),
        lat: vehicle?.position?.latitude,
        lng: vehicle?.position?.longitude,
        bearing: vehicle?.position?.bearing ?? null,
        timestamp: vehicle?.timestamp,
        tripId,
      };
    }).filter((vehicle) =>
      vehicle.agencyId && vehicle.id && Number.isFinite(Number(vehicle.lat)) && Number.isFinite(Number(vehicle.lng))
    ).map(({ agencyId, ...vehicle }) => vehicle);

    return vehicles.length ? vehicles : null;
  } catch {
    return null;
  }
}

async function getRealtimeIndex() {
  if (realtimeCache && Date.now() < realtimeCacheExpiresAt) return realtimeCache;
  const index = await loadRealtimeIndex();
  if (index) {
    realtimeCache = index;
    realtimeCacheExpiresAt = Date.now() + realtimeCacheTtl;
  }
  return index ?? realtimeCache;
}

async function loadRealtimeIndex() {
  try {
    const response = await fetch("https://go.tmlmobilidade.pt/hub/api/v1/53JAZ/eta/gtfs", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;

    const payload = await response.json();
    const entities = payload?.data?.entity;
    if (!Array.isArray(entities)) return null;

    const byTrip = new Map();
    for (const entity of entities) {
      const update = entity?.trip_update;
      const tripId = stripBrackets(update?.trip?.trip_id);
      if (!tripId || !Array.isArray(update.stop_time_update)) continue;

      const stops = [];
      for (const stopUpdate of update.stop_time_update) {
        const relationship = stopUpdate?.schedule_relationship;
        if (relationship && relationship !== "SCHEDULED") continue;
        const event = stopUpdate?.arrival ?? stopUpdate?.departure;
        const time = toNumber(event?.time);
        const delay = toNumber(event?.delay);
        if (time == null || time <= 0 || delay == null) continue;
        stops.push({ arrival: time, delay, scheduled: time - delay });
      }
      if (!stops.length) continue;

      stops.sort((a, b) => a.scheduled - b.scheduled);
      byTrip.set(tripId, { updated: toNumber(update.timestamp), stops });
    }
    return byTrip;
  } catch {
    return null;
  }
}

function matchRealtime(entry, scheduled) {
  const { stops } = entry;
  if (scheduled < stops[0].scheduled - realtimeMatchWindow) return { status: "passed" };
  let best = stops[0];
  let bestDiff = Math.abs(best.scheduled - scheduled);
  for (const stop of stops) {
    const diff = Math.abs(stop.scheduled - scheduled);
    if (diff < bestDiff) {
      best = stop;
      bestDiff = diff;
    }
  }
  if (bestDiff <= realtimeMatchWindow) return { status: "live", arrival_epoch: best.arrival, delay: best.delay };
  return { status: "estimated", arrival_epoch: scheduled + best.delay, delay: best.delay };
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "method not allowed" }, 405);

    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const dir = url.searchParams.get("direction") ?? "0";
    let target;
    let requestedScheduleDate = null;

    if (parts.length === 0) {
      return json({ endpoints: ["/routes/list?operator=unir", "/stops/list?operator=unir", "/route/{route_id}/stops?direction=0&operator=unir", "/route/{route_id}/shape?direction=0&operator=unir", "/stop/{stop_id}/schedule?date=YYYY-MM-DD&limit=300&operator=unir", "/realtime?q={trip_id}@{scheduled_epoch}", "/vehicles/unir", "/all-stops", "/lines", "/meta"] });
    }
    if (parts.length === 2 && parts[0] === "vehicles" && parts[1] === "unir") {
      const vehicles = await getLiveVehicles();
      if (!vehicles) return liveJson({ error: "live vehicle positions unavailable" }, 502);
      return new Response(req.method === "HEAD" ? null : JSON.stringify({ vehicles }), {
        status: 200,
        headers: liveHeaders,
      });
    }
    if (parts.length === 1 && parts[0] === "realtime") {
      const queries = [...new Set(url.searchParams.getAll("q"))].slice(0, realtimeMaxQueries);
      const index = await getRealtimeIndex();
      if (!index) return liveJson({ error: "realtime unavailable" }, 502);
      const nowSeconds = Date.now() / 1000;
      const realtime = [];
      for (const q of queries) {
        const at = q.lastIndexOf("@");
        const scheduled = toNumber(q.slice(at + 1));
        const entry = at > 0 && scheduled != null ? index.get(stripBrackets(q.slice(0, at))) : null;
        if (!entry || (entry.updated != null && nowSeconds - entry.updated > realtimeMaxAge)) continue;
        realtime.push({ q, ...matchRealtime(entry, scheduled) });
      }
      return new Response(req.method === "HEAD" ? null : JSON.stringify({ realtime }), {
        status: 200,
        headers: liveHeaders,
      });
    }
    if (parts[0] === "routes" && parts[1] === "list") target = "/routes/list.json";
    else if (parts[0] === "stops" && parts[1] === "list") target = "/stops/list.json";
    else if (parts[0] === "stop" && parts.length === 3 && parts[2] === "schedule") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "")) return json({ error: "date must be YYYY-MM-DD" }, 400);
      let stopId;
      try { stopId = decodeURIComponent(parts[1]); } catch { return json({ error: "bad stop id" }, 400); }
      requestedScheduleDate = url.searchParams.get("date");
      target = `/stops/${encodeAssetId(stopId)}/schedules.json`;
    }
    else if (parts[0] === "route" && parts.length === 3 && ["shape", "stops"].includes(parts[2])) {
      if (!/^\d+$/.test(dir)) return json({ error: "bad direction" }, 400);
      let routeId;
      try { routeId = decodeURIComponent(parts[1]); } catch { return json({ error: "bad route id" }, 400); }
      const encodedRoute = encodeAssetId(routeId);
      target = `/route/${encodedRoute}/${encodeURIComponent(dir)}/${parts[2]}.json`;
    }
    else if (parts[0] === "all-stops") target = "/all-stops.json";
    else if (parts[0] === "lines") target = "/lines.json";
    else if (parts[0] === "meta") target = "/meta.json";
    else if (parts[0] && /^[\w.-]+$/.test(parts[0])) {
      if (!/^\d+$/.test(dir)) return json({ error: "bad direction" }, 400);
      target = `/lines/${encodeURIComponent(parts[0])}/${dir}.json`;
    } else return json({ error: "not found" }, 404);

    const assetUrl = new URL(target, url.origin);
    const assetRequest = requestedScheduleDate
      ? new Request(assetUrl, { method: "GET", headers: req.headers })
      : new Request(assetUrl, req);
    const response = await env.ASSETS.fetch(assetRequest);
    if (!response.ok) return json({ error: "not found" }, 404);
    if (requestedScheduleDate) {
      const asset = await response.json();
      if (requestedScheduleDate < asset.start_date || requestedScheduleDate > asset.end_date) {
        return json({ error: "date outside available GTFS period", start_date: asset.start_date, end_date: asset.end_date }, 404);
      }
      const body = { date: requestedScheduleDate, departures: asset.schedules?.[requestedScheduleDate] ?? [] };
      return new Response(req.method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
    }
    return new Response(req.method === "HEAD" ? null : response.body, { status: 200, headers });
  },
};
