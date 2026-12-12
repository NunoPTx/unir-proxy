# unir-proxy

UNIR API proxy with real-time bus positions and static GTFS route data in JSON endpoints.

**BASE URL:** https://unir-proxy.nunoptx.workers.dev/

## Content

- `worker/src/index.js` - main app
- `build.py` - downloads and combines the GTFS data
- `.github/workflows/deploy.yml` - builds and deploys the API

## Endpoints

* `GET /` - all endpoints 
* `GET /vehicles/unir` - live bus positions 
* `GET /routes/list?operator=unir` - all routes
* `GET /stops/list?operator=unir` - all stops
* `GET /route/{route_id}/stops?direction={id}&operator=unir` - ordered stops for a route variant and direction
* `GET /route/{route_id}/shape?direction={id}&operator=unir` - shape points for a route variant and direction
* `GET /stop/{stop_id}/schedule?date=YYYY-MM-DD&operator=unir` - scheduled departures for a stop and date
* `GET /stop/{stop_id}/realtime` - real time arrivals for a stop
* `GET /meta` - information about static GTFS build

