/**
 * The reader of the PMTiles archive in the `MapTiles` bucket
 * (docs/architecture/decisions/0007-maps-and-routes.md). The `pmtiles`
 * library reads the header, the directories and the tiles through byte
 * ranges, and this module gives it the ranges of one R2 object.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { EtagMismatch, PMTiles, ResolvedValueCache, type Source } from "pmtiles";

/** A read of the archive failed, or the archive is not a PMTiles v3 archive. */
export class TileArchiveError extends Schema.TaggedError<TileArchiveError>()(
  "@leveret/api/TileArchiveError",
  { message: Schema.String },
) {}

/** The bucket holds no object under the archive key. */
class TileArchiveAbsent extends Schema.TaggedError<TileArchiveAbsent>()(
  "@leveret/api/TileArchiveAbsent",
  { key: Schema.String },
) {}

/**
 * Bytes of the archive and the etag of the archive object: one range of the
 * object, or one tile.
 */
interface ArchiveBytes {
  readonly bytes: Uint8Array;
  readonly etag: string;
}

/** Reads `length` bytes at `offset` of the archive object, or `null` when the object is absent. */
type ReadRange = (
  offset: number,
  length: number,
) => Effect.Effect<ArchiveBytes | null, TileArchiveError>;

/** The zooms and the area of the archive, and the etag of the object. */
interface ArchiveSummary {
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly bounds: {
    readonly west: number;
    readonly south: number;
    readonly east: number;
    readonly north: number;
  };
  readonly etag: string;
}

interface TileArchive {
  /**
   * The summary of the archive, or `null` when the bucket holds no archive.
   * When `expectedEtag` differs from the etag of the cached header, the
   * archive changed: the cached parts go, and the header is read again.
   */
  readonly summary: (
    expectedEtag: string | null,
  ) => Effect.Effect<ArchiveSummary | null, TileArchiveError>;
  /**
   * One tile, or `null` when the archive does not hold the tile, the zoom
   * is outside the archive, or no archive exists.
   */
  readonly tile: (
    z: number,
    x: number,
    y: number,
  ) => Effect.Effect<ArchiveBytes | null, TileArchiveError>;
}

/**
 * The header and the directories of the archive, kept across the requests
 * of one isolate. A Worker cannot share a pending promise between two
 * requests, so the cache keeps resolved values only. A new archive object
 * has a new etag: a range read with the old etag fails with `EtagMismatch`,
 * and `pmtiles` then drops the cached parts and reads again.
 */
const directoryCache = new ResolvedValueCache();

const clamp = (value: number, limit: number): number => Math.min(limit, Math.max(-limit, value));

const archiveError = (cause: unknown): TileArchiveAbsent | TileArchiveError =>
  Schema.is(TileArchiveAbsent)(cause) || Schema.is(TileArchiveError)(cause)
    ? cause
    : new TileArchiveError({ message: String(cause) });

/**
 * The archive under `key`. `readRange` carries the context of one request,
 * so make one archive per request.
 */
export const makeTileArchive = (readRange: ReadRange, key: string): TileArchive => {
  const source: Source = {
    getKey: () => key,
    getBytes: (offset, length, _signal, etag) =>
      Effect.runPromise(
        readRange(offset, length).pipe(
          Effect.filterOrFail(
            (range): range is ArchiveBytes => range !== null,
            () => new TileArchiveAbsent({ key }),
          ),
        ),
      ).then((range) =>
        etag !== undefined && etag !== range.etag
          ? Promise.reject(new EtagMismatch())
          : { data: new Uint8Array(range.bytes).buffer, etag: range.etag },
      ),
  };
  const archive = new PMTiles(source, directoryCache);

  const header = Effect.tryPromise({ try: () => archive.getHeader(), catch: archiveError });

  const summary = (
    expectedEtag: string | null,
  ): Effect.Effect<ArchiveSummary | null, TileArchiveError> =>
    header.pipe(
      Effect.filterOrElse(
        (cached) => expectedEtag === null || cached.etag === expectedEtag,
        () =>
          Effect.tryPromise({
            try: () => directoryCache.invalidate(source),
            catch: archiveError,
          }).pipe(Effect.andThen(header)),
      ),
      Effect.map((current): ArchiveSummary => ({
        minZoom: current.minZoom,
        maxZoom: current.maxZoom,
        bounds: {
          west: clamp(current.minLon, 180),
          south: clamp(current.minLat, 90),
          east: clamp(current.maxLon, 180),
          north: clamp(current.maxLat, 90),
        },
        etag: current.etag ?? "",
      })),
      Effect.catchTag("@leveret/api/TileArchiveAbsent", () => Effect.succeed(null)),
    );

  const tile = (
    z: number,
    x: number,
    y: number,
  ): Effect.Effect<ArchiveBytes | null, TileArchiveError> =>
    Effect.tryPromise({ try: () => archive.getZxy(z, x, y), catch: archiveError }).pipe(
      Effect.flatMap((response) =>
        response === undefined
          ? Effect.succeed(null)
          : Effect.map(header, (current) => ({
              bytes: new Uint8Array(response.data),
              etag: current.etag ?? "",
            })),
      ),
      Effect.catchTag("@leveret/api/TileArchiveAbsent", () => Effect.succeed(null)),
    );

  return { summary, tile };
};
