import { describe, expect, it } from "@effect/vitest";
import { createHash } from "node:crypto";
import { LATEST_SCHEMA_VERSION, USER_STORE_MIGRATIONS } from "../src/userStore/schema.ts";

const digestOf = (statements: ReadonlyArray<string>): string =>
  createHash("sha256").update(statements.join("\n;\n")).digest("hex").slice(0, 16);

describe("released store migrations", () => {
  it("has one migration for each version, in order", () => {
    expect(USER_STORE_MIGRATIONS.map((migration) => migration.version)).toEqual(
      Array.from({ length: LATEST_SCHEMA_VERSION }, (_, index) => index + 1),
    );
  });

  // A changed line means that a released statement changed. Real stores ran the old statement.
  // Add a new version at the end of the list. Do not update an existing line of this snapshot.
  it("keeps the statements of each released version", () => {
    expect(
      USER_STORE_MIGRATIONS.map(
        (migration) => `${migration.version} ${digestOf(migration.statements)}`,
      ),
    ).toMatchInlineSnapshot(`
      [
        "1 efc83a6655aed38c",
        "2 a5c6800af61c90a1",
        "3 8744edd03f65ffa2",
        "4 ca3fc26e0393cc67",
        "5 aa954c2838349689",
        "6 e077fdf807402ea8",
        "7 09036b488888c6f2",
        "8 24c6d28bab92005b",
        "9 b0988aa4ae7849af",
        "10 d2f915e838fa62b6",
        "11 6c1fb88a19470b90",
        "12 4a013f753416570c",
        "13 152758ac5db89f46",
        "14 898175c6b609aa65",
        "15 f0fe26f5f75230f3",
        "16 b06649459db30d7c",
        "17 4157c3559db38062",
        "18 dce5b1e3a58ee0a4",
        "19 eccc6a252fa5e620",
        "20 e13081e297f594d1",
        "21 8f1f3236eca8907c",
      ]
    `);
  });
});
