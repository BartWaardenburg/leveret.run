/**
 * The map entry: the browser loads `/map.js` only when a page shows a map
 * with tiles. It is the one entry that imports MapLibre, and it imports no
 * Effect code, so the client bundle and the server bundle hold no MapLibre
 * code (docs/architecture/decisions/0007-maps-and-routes.md).
 *
 * The page talks to it through `app/map/protocol.ts`: `MapCanvas` calls
 * `mountLeveretMap` with a host element and gets the map events back.
 */
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

export { mountLeveretMap } from "./app/map/mountMap.ts";

setWorkerUrl(workerUrl);
