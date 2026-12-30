# Map files

The API serves the vector tiles and the label glyphs of the Leveret maps from the `MapTiles` R2 bucket. This folder holds the manual step that builds and uploads those files. CI never runs it. Without the files, the manifest says `available: false`, and each map shows its SVG fallback.

## What the bucket holds

| R2 key | Content |
| --- | --- |
| `leveret.pmtiles` (or the value of `PMTILES_KEY`) | A PMTiles v3 archive of the Protomaps basemap, cut to the Netherlands box `3.2,50.7,7.3,53.6`, zoom 0 to 15. |
| `places.json` | The place search index built from `leveret.pmtiles` for `GET /map/places`. |
| `fonts/<fontstack>/<range>.pbf` | The glyph files of `MAP_FONTS` for the ranges of `MAP_GLYPH_RANGES` (`packages/tokens/src/mapStyle.ts`). |

The manifest sets `labels: true` only when `fonts/Noto Sans Regular/0-255.pbf` exists. The map then draws the label layers.

## Build

Requirements:

- go-pmtiles `1.31.2` (`pmtiles` on the `PATH`), from <https://github.com/protomaps/go-pmtiles/releases>;
- `curl`.

Pick a recent build date from <https://maps.protomaps.com/builds/>. Protomaps deletes old daily builds. Then run:

```bash
tooling/maps/build-netherlands.sh 20261221 /tmp/leveret-maps
```

The script reads only the byte ranges of the Netherlands from the remote planet archive, so it does not download the planet.

Then build the place search index from the extracted archive:

```bash
node tooling/maps/build-places-index.ts /tmp/leveret-maps/leveret.pmtiles /tmp/leveret-maps/places.json
```

The script scans zoom 14 (capped at the archive maximum) for `places`, named green `pois`, and named `water` points, and excludes road names. Zoom 14 is chosen intentionally for `water` and `pois` so build time stays short and `places.json` stays well under 5 MB. If `places.json` exceeds 5 MB, the script falls back to the `places` layer only and logs the entry count and byte size; if even that exceeds 5 MB, it fails with an error.

## Upload

The archive is too large for one upload request through the Cloudflare API. Use the S3 API of R2 with an R2 access key that can write to the `MapTiles` bucket.

1. Find the bucket name of the stage in the Cloudflare dashboard (R2, the bucket that Alchemy created for `MapTiles`).
2. Set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` to the R2 access key. Set `R2_ENDPOINT` to the S3 endpoint of the account (`https://<account-id>.r2.cloudflarestorage.com`).
3. Upload the archive and the glyph files:

```bash
aws s3 cp /tmp/leveret-maps/leveret.pmtiles "s3://<bucket>/leveret.pmtiles" --endpoint-url "$R2_ENDPOINT"
aws s3 cp /tmp/leveret-maps/places.json "s3://<bucket>/places.json" --content-type "application/json" --endpoint-url "$R2_ENDPOINT"
aws s3 cp /tmp/leveret-maps/fonts "s3://<bucket>/fonts" --recursive --endpoint-url "$R2_ENDPOINT"
```

The API reads the new archive at the next request: the R2 `etag` of the archive changes, and the tile reader drops its cached directories.

## Local development

`alchemy dev` starts with an empty local bucket. To see real tiles locally, set `MAP_TILES_URL` in `.env` to the absolute tile URL template of a deployed stage, such as `https://<api-host>/tiles/{z}/{x}/{y}.mvt`. The local map then loads the tiles from that host. Labels need the glyph files in the local bucket.

## Record

| Field | Value |
| --- | --- |
| Source | Protomaps basemap daily build, <https://maps.protomaps.com/builds/> |
| Build date | Not uploaded yet. Write the build date here after each upload. |
| Box | `3.2,50.7,7.3,53.6` |
| Zoom | 0 to 15 |
| Data licence | Open Database License (ODbL). Attribution: © OpenStreetMap contributors. |
| Glyph licence | SIL Open Font License (Noto Sans), from `protomaps/basemaps-assets`. |

Every map shows the attribution "© OpenStreetMap contributors" with a link to <https://www.openstreetmap.org/copyright> (`MAP_ATTRIBUTION` in `packages/tokens/src/mapStyle.ts`).
