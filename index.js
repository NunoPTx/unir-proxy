// Static JSON router compatible with unir.html; files are bundled as Worker assets.
const headers = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "*",
  "cache-control": "public, max-age=3600",
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "method not allowed" }, 405);

    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const dir = url.searchParams.get("direction") ?? "0";
    let target;

    if (parts.length === 0) {
      return json({ endpoints: ["/routes/list?operator=unir", "/stops/list?operator=unir", "/route/{route_id}/stops?direction=0&operator=unir", "/route/{route_id}/shape?direction=0&operator=unir", "/all-stops", "/lines", "/meta"] });
    }
    if (parts[0] === "routes" && parts[1] === "list") target = "/routes/list.json";
    else if (parts[0] === "stops" && parts[1] === "list") target = "/stops/list.json";
    else if (parts[0] === "route" && parts.length === 3 && ["shape", "stops"].includes(parts[2])) {
      if (!/^\d+$/.test(dir)) return json({ error: "bad direction" }, 400);
      let routeId;
      try { routeId = decodeURIComponent(parts[1]); } catch { return json({ error: "bad route id" }, 400); }
      const encodedRoute = encodeURIComponent(routeId);
      target = `/route/${encodedRoute}/${encodeURIComponent(dir)}/${parts[2]}.json`;
    }
    // Backward-compatible endpoints from the starter project.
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
