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

/** The read access to the archive object that the reader needs. */
interface ArchiveStore {
  /** Reads `length` bytes at `offset` of the archive object, or `null` when the object is absent. */
  readonly readRange: (
    offset: number,
    length: number,
  ) => Effect.Effect<ArchiveBytes | null, TileArchiveError>;
  /** The etag of the archive object now, or `null` when the object is absent. */
  readonly readEtag: Effect.Effect<string | null, TileArchiveError>;
}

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
 * requests, so the cache keeps resolved values only. `pmtiles` keys each
 * directory by the etag of the header. A new archive object has a new etag:
 *
 * - a range read with the old etag fails with `EtagMismatch`, and `pmtiles`
 *   then drops the cached header and reads again;
 * - a tile that the cached directory does not hold makes the reader compare
 *   the etag of the object with the etag of the cached header. A tile that
 *   only the new archive holds is then not a miss.
 */
const directoryCache = new ResolvedValueCache();

const clamp = (value: number, limit: number): number => Math.min(limit, Math.max(-limit, value));

const archiveError = (cause: unknown): TileArchiveAbsent | TileArchiveError =>
  Schema.is(TileArchiveAbsent)(cause) || Schema.is(TileArchiveError)(cause)
    ? cause
    : new TileArchiveError({ message: String(cause) });

/** One read of the archive, and the etag of the last range that the read got. */
interface ArchiveRead {
  readonly archive: PMTiles;
  readonly source: Source;
  readonly lastEtag: () => string | null;
}

/** Runs a store effect inside the calling request's Effect context. */
type RunStorePromise = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;

/**
 * The archive under `key`. Each read passes the calling fiber's context to
 * `store.readRange`, so one archive instance can serve every request of an isolate.
 */
export const makeTileArchive = (store: ArchiveStore, key: string): TileArchive => {
  /**
   * A reader with its own source. Each range that the source gives has the
   * etag of the object that held the bytes, so the etag of a tile is the
   * etag of the archive that served the tile, and never the etag of a header
   * that another request cached later.
   */
  const open = (runPromise: RunStorePromise): ArchiveRead => {
    let lastEtag: string | null = null;
    const source: Source = {
      getKey: () => key,
      getBytes: (offset, length, _signal, etag) =>
        runPromise(
          store.readRange(offset, length).pipe(
            Effect.filterOrFail(
              (range): range is ArchiveBytes => range !== null,
              () => new TileArchiveAbsent({ key }),
            ),
          ),
        ).then((range) => {
          if (etag !== undefined && etag !== range.etag) {
            return Promise.reject(new EtagMismatch());
          }
          lastEtag = range.etag;
          return { data: new Uint8Array(range.bytes).buffer, etag: range.etag };
        }),
    };
    return { archive: new PMTiles(source, directoryCache), source, lastEtag: () => lastEtag };
  };

  const header = Effect.flatMap(Effect.context<never>(), (context) =>
    Effect.tryPromise({
      try: () => open(Effect.runPromiseWith(context)).archive.getHeader(),
      catch: archiveError,
    }),
  );

  /**
   * Drops the cached header and directories when `current`, the etag of the
   * archive object, differs from the etag of the cached header. Tells if it
   * dropped them.
   */
  const revalidate = (
    current: string,
  ): Effect.Effect<boolean, TileArchiveAbsent | TileArchiveError> =>
    Effect.flatMap(header, (cached) =>
      cached.etag === current
        ? Effect.succeed(false)
        : Effect.flatMap(Effect.context<never>(), (context) =>
            Effect.tryPromise({
              try: () => directoryCache.invalidate(open(Effect.runPromiseWith(context)).source),
              catch: archiveError,
            }).pipe(Effect.as(true)),
          ),
    );

  const summary = (
    expectedEtag: string | null,
  ): Effect.Effect<ArchiveSummary | null, TileArchiveError> =>
    (expectedEtag === null ? header : Effect.andThen(revalidate(expectedEtag), header)).pipe(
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

  /** One tile with the etag of the range that held its bytes, or `null` for a miss. */
  const readTile = (
    z: number,
    x: number,
    y: number,
  ): Effect.Effect<ArchiveBytes | null, TileArchiveAbsent | TileArchiveError> =>
    Effect.flatMap(Effect.context<never>(), (context) => {
      const read = open(Effect.runPromiseWith(context));
      return Effect.tryPromise({
        try: () => read.archive.getZxy(z, x, y),
        catch: archiveError,
      }).pipe(
        Effect.flatMap((response) => {
          const etag = read.lastEtag();
          if (response === undefined) {
            return Effect.succeed(null);
          }
          return etag === null
            ? Effect.fail(new TileArchiveError({ message: "The tile read returned no etag." }))
            : Effect.succeed({ bytes: new Uint8Array(response.data), etag });
        }),
      );
    });

  /**
   * A miss can come from the cached directory of an older archive. The tile
   * is a miss only when the cached header has the etag of the object now.
   */
  const tile = (
    z: number,
    x: number,
    y: number,
  ): Effect.Effect<ArchiveBytes | null, TileArchiveError> =>
    readTile(z, x, y).pipe(
      Effect.filterOrElse(
        (found): found is ArchiveBytes => found !== null,
        () =>
          Effect.flatMap(store.readEtag, (current) =>
            current === null
              ? Effect.succeed(null)
              : Effect.flatMap(revalidate(current), (changed) =>
                  changed ? readTile(z, x, y) : Effect.succeed(null),
                ),
          ),
      ),
      Effect.catchTag("@leveret/api/TileArchiveAbsent", () => Effect.succeed(null)),
    );

  return { summary, tile };
};
