/** The text file of the first export archive. It describes the two Leveret formats. */
import { COLUMN_FORMAT_VERSION, COLUMN_SPECS } from "@leveret/ingest/ColumnCodec";
import * as Arr from "effect/Array";
import * as Str from "effect/String";

export const README_NAME = "README.txt";

const columnLine = ({ id, key, scale }: (typeof COLUMN_SPECS)[number]): string =>
  `  ${Str.padEnd(4)(String(id))}${Str.padEnd(20)(key)}${scale}`;

/** The text names each column in the order of the sample format. */
export const EXPORT_README: string = Arr.join(
  [
    "runs/<folder>/original.*    the file from the watch or from the import",
    "runs/<folder>/samples.bin   one sample per second",
    "files-1.json                the run identifier of each folder, and the files of this archive",
    "",
    "The status of a file in files-1.json",
    "  intact     the bytes match the SHA-256 that Leveret stored with the run",
    "  damaged    the bytes do not match, and the name of the file ends with .damaged",
    "  missing    Leveret does not have the file any more, so the archive does not hold it.",
    "             The list has no size when Leveret does not know it.",
    "",
    "original.lvrr: leveret-recording-1",
    "  bytes 0 to 3    the letters LVRR",
    "  byte 4          the version, 1",
    "  byte 5          0 for raw columns, 1 for columns compressed with deflate",
    "  bytes 6 to 9    the length of the header, uint32 little-endian",
    "  then            the header in JSON, and the columns as in samples.bin without gzip",
    "",
    "samples.bin: leveret-samples-1, compressed with gzip",
    "  bytes 0 to 3    the letters LVRC",
    `  byte 4          the version, ${COLUMN_FORMAT_VERSION}`,
    "  byte 5          flags, 0",
    "  bytes 6 to 9    the number of samples, uint32 little-endian",
    "  byte 10         the number of columns",
    "  then for each column",
    "    1 byte        the id of the column",
    "    4 bytes       the scale, uint32 little-endian",
    "    1 bit         for each sample, 1 when it has a value, lowest bit first",
    "    varints       for each value, the zigzag difference from the value before it",
    "  A value is the sum of the differences divided by the scale.",
    "",
    "  id  column              scale",
    ...Arr.map(COLUMN_SPECS, columnLine),
    "",
  ],
  "\n",
);
