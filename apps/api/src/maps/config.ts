/**
 * The map tile configuration declared in `.env.schema`.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";

export interface MapTilesConfig {
  /** The object key of the PMTiles archive in the `MapTiles` bucket. */
  readonly archiveKey: string;
  /** The absolute tile URL template of another tile host, or `null` when this API serves the tiles. */
  readonly tilesUrl: string | null;
}

/** Reads `PMTILES_KEY` and `MAP_TILES_URL`. */
export const mapTilesConfig: Effect.Effect<MapTilesConfig> = Effect.gen(function* () {
  const archiveKey = yield* Config.String("PMTILES_KEY").pipe(
    Config.withDefault("leveret.pmtiles"),
  );
  const tilesUrl = Str.trim(yield* Config.String("MAP_TILES_URL").pipe(Config.withDefault("")));
  return { archiveKey, tilesUrl: tilesUrl === "" ? null : tilesUrl };
}).pipe(Effect.orDie);
