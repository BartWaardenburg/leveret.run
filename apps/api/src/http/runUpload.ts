/**
 * The write of the files of a run. Each upload has its own object keys, so a
 * repeated or a concurrent upload never touches the files of another one. The
 * user store knows the keys before the first write, and its commit gives them
 * to the run. The files of an upload without a commit go at once, or at a
 * later upload when that fails.
 */
import { InternalError } from "@leveret/contract/Errors";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { randomToken } from "../auth/crypto.ts";
import { removeFiles, type UploadFile } from "../userStore/runFiles.ts";

/**
 * The time that an upload can write its files. It is shorter than the settle
 * time of the account purge and than the time before a cleanup.
 */
const UPLOAD_WRITE_LIMIT = "5 minutes";

/** What an upload needs from the stores. */
interface RunUploadBackend {
  readonly putRunObjectCreateOnly: (
    key: string,
    bytes: Uint8Array,
    contentType: string,
  ) => Effect.Effect<void, InternalError>;
  readonly deleteRunObject: (key: string) => Effect.Effect<void, InternalError>;
  readonly openUpload: (
    userId: string,
    files: ReadonlyArray<UploadFile>,
  ) => Effect.Effect<ReadonlyArray<string>, InternalError>;
  readonly releaseUpload: (
    userId: string,
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, InternalError>;
  readonly forgetFiles: (
    userId: string,
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<void, InternalError>;
}

interface RunFileContent {
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

/** The two files of a run. `extension` is the file ending of the original, for example `fit.gz`. */
interface RunFileContents {
  readonly original: RunFileContent & { readonly extension: string };
  readonly samples: RunFileContent;
}

interface RunFileKeys {
  readonly originalObjectKey: string;
  readonly sampleObjectKey: string;
}

/** Removes the files that earlier uploads and deletes left. A failure leaves them for a later upload. */
export const removeUnusedFiles = (
  backend: RunUploadBackend,
  userId: string,
  keys: ReadonlyArray<string>,
): Effect.Effect<void> =>
  keys.length === 0
    ? Effect.void
    : removeFiles(keys, backend.deleteRunObject).pipe(
        Effect.flatMap(({ removed }) =>
          removed.length === 0 ? Effect.void : backend.forgetFiles(userId, removed),
        ),
        Effect.catch(() => Effect.logWarning("Unused run files stay for now", { paths: keys })),
      );

/**
 * Writes the files of a run and commits the run. `created` tells if the
 * commit made a run of this upload. For each other outcome the store decides
 * which files go, because a commit can succeed and still lose its answer.
 */
export const uploadRun = <A, E>(
  backend: RunUploadBackend,
  userId: string,
  runId: string,
  { original, samples }: RunFileContents,
  commit: (keys: RunFileKeys) => Effect.Effect<A, E>,
  created: (result: A) => boolean,
): Effect.Effect<A, E | InternalError> =>
  Effect.gen(function* () {
    const folder = yield* Effect.sync(() => `${userId}/runs/${runId}/${randomToken(12)}`);
    const keys: RunFileKeys = {
      originalObjectKey: `${folder}/original.${original.extension}`,
      sampleObjectKey: `${folder}/samples.bin`,
    };
    const files = [
      { key: keys.originalObjectKey, content: original },
      { key: keys.sampleObjectKey, content: samples },
    ];
    const unused = yield* backend.openUpload(
      userId,
      Arr.map(files, ({ content, key }) => ({
        key,
        bytes: content.bytes.byteLength,
        sha256: content.sha256,
      })),
    );
    const release = backend
      .releaseUpload(
        userId,
        Arr.map(files, ({ key }) => key),
      )
      .pipe(
        Effect.flatMap((free) => Effect.forEach(free, backend.deleteRunObject, { discard: true })),
        Effect.catch(() =>
          Effect.logWarning("The files of an upload stay for now", {
            runId,
            paths: Arr.map(files, ({ key }) => key),
          }),
        ),
      );
    const write = removeUnusedFiles(backend, userId, unused).pipe(
      Effect.andThen(
        Effect.forEach(
          files,
          ({ content, key }) =>
            backend.putRunObjectCreateOnly(key, content.bytes, "application/octet-stream"),
          { discard: true },
        ),
      ),
      Effect.timeoutOrElse({
        duration: UPLOAD_WRITE_LIMIT,
        orElse: () =>
          Effect.andThen(
            Effect.logError("The upload of a run took too long", { runId }),
            Effect.fail(new InternalError({ message: "The upload took too long. Try again." })),
          ),
      }),
    );
    return yield* write.pipe(
      Effect.andThen(Effect.suspend(() => commit(keys))),
      Effect.onError(() => release),
      Effect.tap((result) => (created(result) ? Effect.void : release)),
    );
  });
