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

    const byStop = new Map();
    for (const entity of entities) {
      const update = entity?.trip_update;
      const tripId = stripBrackets(update?.trip?.trip_id);
      if (!tripId || !Array.isArray(update.stop_time_update)) continue;
      const vehicleId = update.vehicle?.id == null ? "" : stripBrackets(update.vehicle.id);

      for (const stopUpdate of update.stop_time_update) {
        const relationship = stopUpdate?.schedule_relationship;
        if (relationship && relationship !== "SCHEDULED") continue;
        const stopId = stopUpdate?.stop_id == null ? "" : String(stopUpdate.stop_id);
        const event = stopUpdate?.arrival ?? stopUpdate?.departure;
        const time = toNumber(event?.time);
        if (!stopId || time == null || time <= 0) continue;
        const delay = toNumber(event.delay);

        if (!byStop.has(stopId)) byStop.set(stopId, []);
        byStop.get(stopId).push({
          trip_id: tripId,
          vehicle_id: vehicleId,
          stop_sequence: toNumber(stopUpdate.stop_sequence),
          arrival_epoch: time,
          delay,
          scheduled_epoch: delay == null ? null : time - delay,
          updated: toNumber(update.timestamp),
        });
      }
    }
    return byStop;
  } catch {
    return null;
  }
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "method not allowed" }, 405);

    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const dir = url.searchParams.get("direction") ?? "0";
    let target;

    if (parts.length === 0) {
      return json({ endpoints: ["/routes/list?operator=unir", "/stops/list?operator=unir", "/route/{route_id}/stops?direction=0&operator=unir", "/route/{route_id}/shape?direction=0&operator=unir", "/stop/{stop_id}/schedule?date=YYYY-MM-DD&limit=300&operator=unir", "/stop/{stop_id}/realtime", "/vehicles/unir", "/all-stops", "/lines", "/meta"] });
    }
    if (parts.length === 2 && parts[0] === "vehicles" && parts[1] === "unir") {
      const vehicles = await getLiveVehicles();
      if (!vehicles) return liveJson({ error: "live vehicle positions unavailable" }, 502);
      return new Response(req.method === "HEAD" ? null : JSON.stringify({ vehicles }), {
        status: 200,
        headers: liveHeaders,
      });
    }
    if (parts.length === 3 && parts[0] === "stop" && parts[2] === "realtime") {
      let stopId;
      try { stopId = decodeURIComponent(parts[1]); } catch { return liveJson({ error: "bad stop id" }, 400); }
      const index = await getRealtimeIndex();
      if (!index) return liveJson({ error: "realtime unavailable" }, 502);
      return new Response(req.method === "HEAD" ? null : JSON.stringify({ stop_id: stopId, realtime: index.get(stopId) ?? [] }), {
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
      target = `/stops/${encodeAssetId(stopId)}/schedule/${url.searchParams.get("date")}.json`;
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
    const response = await env.ASSETS.fetch(new Request(assetUrl, req));
    if (!response.ok) return json({ error: "not found" }, 404);
    return new Response(req.method === "HEAD" ? null : response.body, { status: 200, headers });
  },
};
