# 0003: Storage of run samples

Status: proposed, 2026-12-15. [0015](0015-phone-first.md) moves the stored values from D1 to one store per user.

Labels: "verified" is a fact from an official source that this work read. "Measured" is a number from a script run. "Inferred" follows from verified or measured facts. "Guess" has no source.

## Context

A run has one sample per second and about 14 metrics per sample. A run of 90 minutes has 5 400 samples. The owner does about 300 runs per year. The product can get more users later.

The review screen reads all samples of one run. The comparison reads the summaries of many runs and the samples of a few runs. No screen reads a part of the samples of many runs.

The limits of D1 (verified, <https://developers.cloudflare.com/d1/platform/limits/>):

- A database holds 10 GB at most.
- A row or a value holds 2 MB at most.
- A statement takes 100 bound parameters at most.
- A statement and a batch run for 30 seconds at most.
- D1 bills each written row: 50 million rows per month are included, then $1.00 per million (verified, <https://developers.cloudflare.com/d1/platform/pricing/>).

The prices of R2 (verified, <https://developers.cloudflare.com/r2/pricing/>): $0.015 per GB-month, $0.0185 for a new subscription from 2027-01-01. The free tier holds 10 GB-month. Egress is free.

## Options

1. One D1 row per sample.
2. One object per run in R2, and one summary row per run in D1.
3. One Durable Object with SQLite per user, with one row per sample.

## Choice

Option 2.

- R2 holds two objects per run: the original upload, which never changes, and the derived sample object.
- D1 holds the stored values of the run: the summary row, the laps, the workout steps as run, and the best power per duration.
- D1 also holds a short signature of 64 points per metric for the lists.
- The sample object is a column file. Each column holds integers with a fixed scale, as the difference from the previous value. The Worker compresses the file with gzip (`CompressionStream`).
- The R2 key holds the user, the run and an identifier of the upload. No two uploads share a key, and the Worker writes with `onlyIf`.
- The table `run_files` of the user store records the key, the size and the SHA-256 of each file before the first write. The commit of the run gives the files their owner. A later upload removes the files of an upload without a commit after 1 hour.

## Why

- Cost at 2 000 users (inferred from the verified prices): option 1 costs about $580 per month after one year, and one shared database is full in about a week. Option 2 costs about $6 per month. Option 3 costs about $320 per month.
- Cost for one user: each option costs only the $5 base fee of Workers Paid (inferred).
- The parameter limit lets one statement write 6 rows of 15 columns. A run then needs about 900 statements in one batch (inferred). The JSON parameter method of isagentready avoids this, but the written rows still cost money.
- The read pattern fits an object: one screen, one run, all samples.
- Size (measured on 14 runs of the owner, each with 700 points per metric, 13 columns): the column file with gzip is 0.66 bytes per value at the median and 0.76 at the maximum. The same data as JSON with gzip is 1.34 bytes per value. A run of 5 400 samples and 14 metrics is then about 50 to 60 KB (inferred). At one sample per second the differences are smaller, so this number is probably an upper limit (inferred, not measured).
- isagentready uses the same pattern: rows in D1, one compressed document per scan in R2, a create-only write and a checksum.

## What limits this choice

- A query over the samples of many runs needs one R2 read per run. The models avoid this: each run stores its derived values (best power per duration, load, step results) in D1 at ingest.
- A change of the column format needs a new version of the derived object. The original upload stays, so the Worker can build each derived object again.

## Reversal

Easy for the derived object: build it again from the original upload. Hard for the original upload: its format is the contract with the watch app (see 0006). Keep the original upload for each run, also after a format change.

## Spike

Record one run at one sample per second with the watch slice of the plan. Encode it with the column format. Compare the size with the estimate above, and measure the CPU time of the encode in a Worker. The limit is 30 seconds of CPU by default (verified); the expected value is far below one second (guess).
