# Design

This folder holds the approved design direction of Leveret. The rules are in [`DESIGN.md`](../DESIGN.md). The product is in [`PRODUCT.md`](../PRODUCT.md).

## Contents

- `logo-final/`: the logo. `build.cjs` writes all logo files from one set of numbers. Run `node build.cjs` in that folder after a change.
- `study/`: the reference study. It covers the three moments of the product: prepare, run and review. This folder is not in git. The owner has it.

## Run data

The pages in `study/` show the real runs of the owner. The run data and the study are private and are not in git.

- The data files are `stryd-runs.json`, `stryd-streams.json` and `stryd-workouts.json`. Keep them in `design/data/`.
- The back-test of the race prediction reads the first two files. Set `LEVERET_PRIVATE_RUNS_DIR` to their folder ([0010](../docs/architecture/decisions/0010-models.md)).
- To use the pages, copy the three files into `study/` and run `node pack.mjs` there. The command writes `archive.js`.
- Git ignores `study/`, `data/`, the data files and `archive.js`.
- The screenshots in `study/` show values from these runs.

## Earlier rounds

The earlier rounds of the study (`heath-astra-*`, `logo-2`) stay on the machine of the owner. Git ignores them.
