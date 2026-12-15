import * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * R2 bucket holding original FIT uploads and derived ADR 0003 column sample
 * objects under `<userId>/runs/<runId>/<sha256>.bin`.
 */
const RunSamplesBucket = Cloudflare.R2.Bucket("RunSamples");

/** Binds the `RunSamples` R2 bucket to a Worker for read/write access. */
export const bindRunSamplesBucket = Cloudflare.R2.ReadWriteBucket(RunSamplesBucket);
