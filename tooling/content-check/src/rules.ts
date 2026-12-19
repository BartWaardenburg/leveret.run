/**
 * Content rules for the public Leveret repository. Each rule scans one line of
 * a tracked text file or checks a tracked path. The rules find 1Password `op:`
 * references, numbered `workers.dev` account hosts, non-role e-mail addresses,
 * em-dashes, dot separators in UI text, and private run data or local study
 * paths.
 */
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";

type ContentCheckKind =
  | "workers-subdomain"
  | "op-reference"
  | "email"
  | "em-dash"
  | "dot-separator"
  | "private-data-path";

export interface ContentFinding {
  readonly check: ContentCheckKind;
  readonly path: string;
  readonly detail: string;
}

/** A 1Password secret reference. The pattern does not match its own source line. */
const OP_REFERENCE_PATTERN = /op:\/\//u;

/** A numbered `workers.dev` account subdomain: a name, a dash, and two or more digits. */
const WORKERS_SUBDOMAIN_PATTERN = /\b[a-z0-9-]+-[0-9]{2,}\.workers\.dev\b/iu;

/** An e-mail-like string. */
const EMAIL_PATTERN = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/gu;

/** Em-dash code point, banned in prose and code. */
const EM_DASH = "\u2014";

/** The code points of the dot separators: middle dot, bullet, hyphenation point, bullet operator and dot operator. */
const DOT_HEX = "(?:b7|2022|2027|2219|22c5)";

/**
 * A dot separator as a character, a script or Swift escape, a CSS escape, or
 * an HTML entity. DESIGN.md bans them in UI text. A backslash that another
 * backslash escapes starts no script escape.
 */
const DOT_SEPARATOR_PATTERN = new RegExp(
  Arr.join(
    [
      "[\\u00b7\\u2022\\u2027\\u2219\\u22c5]",
      "(?<!\\\\)(?:\\\\\\\\)*\\\\(?:xb7|u(?:00b7|2022|2027|2219|22c5)|u\\{0*" + DOT_HEX + "\\})",
      "\\\\0{0,2}(?:00b7|2022|2027|2219|22c5)(?![0-9a-f])",
      "&#(?:0*(?:183|8226|8231|8729|8901)|x0*" + DOT_HEX + ");",
      "&(?:middot|centerdot|bull|bullet|sdot);",
    ],
    "|",
  ),
  "iu",
);

/** The source trees whose text a runner sees. */
const UI_TEXT_PREFIXES: ReadonlyArray<string> = [
  "apps/web/src/",
  "packages/ui/src/",
  "apps/ios/",
  "swift/",
];

/** Tracked path prefixes and file names reserved for private run data and local studies. */
const PRIVATE_DATA_PREFIXES: ReadonlyArray<string> = [
  "design/data/",
  "design/study/",
  "design/heath-astra-",
  "design/logo-2/",
];

const PRIVATE_DATA_FILE_PATTERN = /(^|\/)(?:stryd-[^/]*\.json|real-runs\.json|archive\.js)$/iu;

/** Public role addresses allowed in documentation and configuration. */
const ALLOWED_EMAILS: ReadonlySet<string> = new Set([
  "hello@leveret.run",
  "security@leveret.run",
  "privacy@leveret.run",
  "support@leveret.run",
  "contact@leveret.run",
  "noreply@github.com",
]);

/** Synthetic domains for tests, schemas, and documentation examples. */
const ALLOWED_EMAIL_DOMAIN_SUFFIXES: ReadonlyArray<string> = [
  ".example",
  ".example.com",
  ".example.org",
  ".example.net",
  ".test",
  ".invalid",
];

const ALLOWED_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "example.com",
  "example.org",
  "example.net",
  "mail.example",
  "localhost.localdomain",
]);

/** File extensions that the line scanner skips. */
const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".wasm",
  ".fit",
]);

/** True when the line scanner skips the file at `relativePath`. */
export const isBinaryPath = (relativePath: string): boolean =>
  Option.match(Str.lastIndexOf(".")(relativePath), {
    onNone: () => false,
    onSome: (dot) => BINARY_EXTENSIONS.has(Str.toLowerCase(Str.slice(dot)(relativePath))),
  });

/** True when `relativePath` belongs to private run data or local design studies. */
export const isPrivateDataPath = (relativePath: string): boolean =>
  Arr.some(PRIVATE_DATA_PREFIXES, (prefix) => Str.startsWith(prefix)(relativePath)) ||
  PRIVATE_DATA_FILE_PATTERN.test(relativePath);

/** Produces a finding when `relativePath` is a forbidden private data path. */
export const privateDataPathFinding = (relativePath: string): Option.Option<ContentFinding> =>
  isPrivateDataPath(relativePath)
    ? Option.some({
        check: "private-data-path",
        path: relativePath,
        detail: "private run data or local study path must stay out of git",
      })
    : Option.none();

const domainOfEmail = (email: string): Option.Option<string> =>
  Option.map(Str.lastIndexOf("@")(email), (atIndex) => Str.slice(atIndex + 1)(email));

const isAllowedEmail = (rawEmail: string): boolean => {
  const email = Str.toLowerCase(rawEmail);
  if (ALLOWED_EMAILS.has(email)) {
    return true;
  }
  return Option.match(domainOfEmail(email), {
    onNone: () => false,
    onSome: (domain) =>
      ALLOWED_EMAIL_DOMAINS.has(domain) ||
      Arr.some(ALLOWED_EMAIL_DOMAIN_SUFFIXES, (suffix) => Str.endsWith(suffix)(domain)),
  });
};

const isEscapedPythonDecorator = (line: string, matchIndex: number, candidate: string): boolean =>
  matchIndex > 0 &&
  Option.getOrElse(Str.charAt(matchIndex - 1)(line), () => "") === "\\" &&
  Str.startsWith("n@")(candidate);

const VERSION_DOMAIN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.(?:patch|tgz)$/u;

const isVersionedPackageToken = (candidate: string): boolean =>
  Option.match(domainOfEmail(candidate), {
    onNone: () => false,
    onSome: (domain) => VERSION_DOMAIN.test(domain),
  });

const scanEmailsInLine = (
  relativePath: string,
  line: string,
  lineNumber: number,
): ReadonlyArray<ContentFinding> =>
  Arr.flatMap(Arr.fromIterable(Str.matchAll(EMAIL_PATTERN)(line)), (match) => {
    const candidate = match[0] ?? "";
    const matchIndex = match.index ?? 0;
    if (
      candidate.length === 0 ||
      isEscapedPythonDecorator(line, matchIndex, candidate) ||
      isAllowedEmail(candidate) ||
      isVersionedPackageToken(candidate)
    ) {
      return [];
    }
    const finding: ContentFinding = {
      check: "email",
      path: relativePath,
      // The detail names no part of the address because CI logs are public.
      detail: `line ${lineNumber}, column ${matchIndex + 1}: non-role e-mail address`,
    };
    return [finding];
  });

/** Scans one line for forbidden references, e-mails, em-dashes, and dot separators. */
export const scanContentLine = (
  relativePath: string,
  line: string,
  lineNumber: number,
): ReadonlyArray<ContentFinding> => {
  const findings: Array<ContentFinding> = [];
  if (WORKERS_SUBDOMAIN_PATTERN.test(line)) {
    findings.push({
      check: "workers-subdomain",
      path: relativePath,
      detail: `line ${lineNumber}: contains a workers.dev account subdomain`,
    });
  }
  if (OP_REFERENCE_PATTERN.test(line)) {
    findings.push({
      check: "op-reference",
      path: relativePath,
      detail: `line ${lineNumber}: contains a 1Password secret reference`,
    });
  }
  if (Str.includes(EM_DASH)(line)) {
    findings.push({
      check: "em-dash",
      path: relativePath,
      detail: `line ${lineNumber}: contains an em-dash`,
    });
  }
  if (
    Arr.some(UI_TEXT_PREFIXES, (prefix) => Str.startsWith(prefix)(relativePath)) &&
    DOT_SEPARATOR_PATTERN.test(line)
  ) {
    findings.push({
      check: "dot-separator",
      path: relativePath,
      detail: `line ${lineNumber}: contains a dot separator`,
    });
  }
  findings.push(...scanEmailsInLine(relativePath, line, lineNumber));
  return findings;
};

/** Scans each line of one text file with `scanContentLine`. */
export const scanContent = (relativePath: string, content: string): ReadonlyArray<ContentFinding> =>
  Arr.flatMap(Str.split("\n")(content), (line, index) =>
    scanContentLine(relativePath, line, index + 1),
  );
