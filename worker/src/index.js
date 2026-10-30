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
const allowedAgencies = new Set(["KJTOU", "1H6XC", "OP1VZ", "VZAS3", "8NDX4"]);

async function getLiveVehicles() {
  const upstreams = [
    {
      url: "https://go.tmlmobilidade.pt/hub/api/v1/realtime/vehicles/positions",
      normalize: (payload) => (payload?.data ?? []).map((vehicle) => ({
        agencyId: vehicle.agency_id,
        id: vehicle.vehicle_id,
        lat: vehicle.latitude,
        lng: vehicle.longitude,
        routeId: vehicle.route_short_name || vehicle.route_id,
        tripId: `:${vehicle.direction_id ?? 0}:0000`,
        timestamp: Number(vehicle.created_at ?? vehicle.received_at ?? payload.timestamp) / 1000,
      })),
    },
    {
      url: "https://go.tmlmobilidade.pt/hub/api/v1/vehicles/positions/gtfs",
      normalize: (payload) => (payload?.data?.entity ?? []).map(({ vehicle }) => ({
        agencyId: vehicle?.trip?.route_id?.match(/^\[([^\]]+)\]/)?.[1],
        id: vehicle?.vehicle?.id,
        lat: vehicle?.position?.latitude,
        lng: vehicle?.position?.longitude,
        routeId: vehicle?.trip?.route_id,
        tripId: `:${vehicle?.trip?.direction_id ?? 0}:0000`,
        timestamp: vehicle?.timestamp,
      })),
    },
  ];

  for (const upstream of upstreams) {
    try {
      const response = await fetch(upstream.url, { headers: { accept: "application/json" } });
      if (!response.ok) continue;
      const payload = await response.json();
      const vehicles = upstream.normalize(payload).filter((vehicle) =>
        allowedAgencies.has(String(vehicle.agencyId ?? "").toUpperCase()) &&
        vehicle.id != null && Number.isFinite(Number(vehicle.lat)) && Number.isFinite(Number(vehicle.lng))
      );
      if (vehicles.length) return vehicles;
    } catch {}
  }

  return null;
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
      return json({ endpoints: ["/routes/list?operator=unir", "/stops/list?operator=unir", "/route/{route_id}/stops?direction=0&operator=unir", "/route/{route_id}/shape?direction=0&operator=unir", "/stop/{stop_id}/schedule?date=YYYY-MM-DD&limit=300&operator=unir", "/vehicles/unir", "/all-stops", "/lines", "/meta"] });
    }
    if (parts.length === 2 && parts[0] === "vehicles" && parts[1] === "unir") {
      const vehicles = await getLiveVehicles();
      if (!vehicles) return liveJson({ error: "live vehicle positions unavailable" }, 502);
      return new Response(req.method === "HEAD" ? null : JSON.stringify({ vehicles }), {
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
