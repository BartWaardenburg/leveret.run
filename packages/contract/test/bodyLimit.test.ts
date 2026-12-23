import { describe, expect, it } from "@effect/vitest";
import {
  MAX_AUTH_BODY_BYTES,
  MAX_DOCUMENT_BODY_BYTES,
  MAX_UPLOAD_BODY_BYTES,
  maxBodyBytes,
} from "../src/BodyLimit.ts";

describe("maxBodyBytes", () => {
  it("applies the auth limit across case, duplicate slash, encoding, and parameter variants", () => {
    for (const path of [
      "/auth",
      "/auth/",
      "/auth/passkey/register/options",
      "/AUTH/passkey/register/options",
      "//auth/passkey/register/options",
      "/auth//passkey/register/options",
      "/auth%2fpasskey/register/options",
      "/auth%2Fpasskey/register/options",
      "/%61uth/passkey/register/options",
      "/auth;/passkey/register/options",
      "/auth;jsessionid=1/passkey/register/options",
      "/auth/passkey/register/options;v=1",
      "/auth/passkey/register/options?foo=1",
      "/foo/../auth/passkey/register/options",
      "/imports/../auth/watch/code",
      "/auth/passkey/register/options/recording",
    ]) {
      expect(maxBodyBytes(path), path).toBe(MAX_AUTH_BODY_BYTES);
    }
  });

  it("applies the auth limit to the passkeys of an account, and not to a similar path", () => {
    for (const path of [
      "/account/passkeys",
      "/account/passkeys/",
      "/account/passkeys/options",
      "/account/passkeys/credential-1",
      "/ACCOUNT//passkeys;v=1/options?foo=1",
      "/account%2fpasskeys",
    ]) {
      expect(maxBodyBytes(path), path).toBe(MAX_AUTH_BODY_BYTES);
    }
    for (const path of ["/account", "/account/passkeys-old", "/account/mcp-tokens"]) {
      expect(maxBodyBytes(path), path).toBe(MAX_DOCUMENT_BODY_BYTES);
    }
  });

  it("fails closed to the auth limit on malformed percent-encoding", () => {
    for (const path of [
      "/auth%ZZ/passkey/register/options",
      "/imports/%2",
      "/runs/%E0%A4%A/recording",
    ]) {
      expect(maxBodyBytes(path), path).toBe(MAX_AUTH_BODY_BYTES);
    }
  });

  it("applies the upload limit across normalized import and recording paths", () => {
    for (const path of [
      "/imports/fit",
      "//imports/fit",
      "/IMPORTS/strava",
      "//imports//fit/",
      "/runs/1/recording",
      "//runs/1/recording/",
      "/RUNS/run-1/RECORDING/",
      "/runs/1/recording;v=1",
      "/runs/1/recording?foo=1",
      "/runs/club%2f2026/recording",
      "//runs/club%2F2026/recording/",
      "/runs/club%2f2026/recording;v=1",
    ]) {
      expect(maxBodyBytes(path), path).toBe(MAX_UPLOAD_BODY_BYTES);
    }
  });

  it("applies the document limit to other paths", () => {
    for (const path of [
      "/plan",
      "/runs/1",
      "/runs/club/2026/recording",
      "/runs/1/recording/../other",
      "/recording",
      "/plan/recording",
      "/mcp",
    ]) {
      expect(maxBodyBytes(path), path).toBe(MAX_DOCUMENT_BODY_BYTES);
    }
  });
});
