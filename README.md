# unir-proxy

UNIR API proxy with real-time bus positions and static GTFS route data in JSON endpoints.

**BASE URL:** https://unir-proxy.nunoptx.workers.dev/

## Content

- `worker/src/index.js` - main app
- `build.py` - downloads and combines the GTFS data
- `.github/workflows/deploy.yml` - builds and deploys the API

## Endpoints

* `GET /` - all endpoints 
* `GET /vehicles` - live bus positions
* `GET /routes/list` - all routes
* `GET /stops/list` - all stops
* `GET /route/{route_id}/stops?direction={id}` - ordered stops for a route variant and direction
* `GET /route/{route_id}/shape?direction={id}` - shape points for a route variant and direction
* `GET /stop/{stop_id}/schedule?date=YYYY-MM-DD` - scheduled departures for a stop and date
* `GET /realtime?q={trip_id}@{scheduled_epoch}` - realtime arrival status
* `GET /info` - information about static GTFS build

