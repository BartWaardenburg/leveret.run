# The Valhalla router of Leveret for the Netherlands.
# Stage 1 builds the routing graph and the elevation tiles from public data.
# Stage 2 keeps only the files that `valhalla_service` reads at run time.
# A maintainer builds this image by hand with build-graph.sh. CI never builds or pulls it.

# Build tiles on the host architecture (little-endian 64-bit) to avoid slow emulation on Apple Silicon.
FROM --platform=$BUILDPLATFORM ghcr.io/valhalla/valhalla:3.9.3 AS build
USER root
WORKDIR /data

# West, south, east, north of the Netherlands with a margin, in degrees.
# tooling/maps/build-netherlands.sh uses the same box.
ARG BBOX="3.2,50.7,7.3,53.6"

# OpenStreetMap extract of the Netherlands from Geofabrik (ODbL 1.0).
ADD https://download.geofabrik.de/europe/netherlands-latest.osm.pbf /data/netherlands-latest.osm.pbf

RUN valhalla_build_config \
      --mjolnir-tile-dir /data/valhalla_tiles \
      --mjolnir-tile-extract /data/valhalla_tiles.tar \
      --additional-data-elevation /data/elevation \
      > /data/valhalla.json

# The elevation tiles come from the public terrain tiles on AWS (see README.md).
RUN valhalla_build_elevation --from-bbox "${BBOX}" --outdir /data/elevation

RUN valhalla_build_tiles -c /data/valhalla.json /data/netherlands-latest.osm.pbf \
 && valhalla_build_extract -c /data/valhalla.json -v

FROM ghcr.io/valhalla/valhalla:3.9.3
WORKDIR /data
COPY --from=build /data/valhalla.json /data/valhalla.json
COPY --from=build /data/valhalla_tiles.tar /data/valhalla_tiles.tar
# The `/height` endpoint reads these tiles at run time.
COPY --from=build /data/elevation /data/elevation

EXPOSE 8002
ENTRYPOINT []
CMD ["valhalla_service", "/data/valhalla.json", "2"]
