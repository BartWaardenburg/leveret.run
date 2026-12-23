import * as Arr from "effect/Array";
import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import { internalErrorText } from "../leveret.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: { sourceType: "module", parserOptions: { lang: "ts" } },
});

const named = 'import { InternalError } from "@leveret/contract/Errors";';
const renamed = 'import { InternalError as Failure } from "@leveret/contract/Errors";';
const namespace = 'import * as Errors from "@leveret/contract/Errors";';

const leaks = [
  `${named} new InternalError({ message: cause });`,
  `${named} new InternalError({ message: \`Not read: \${cause}\` });`,
  `${named} new InternalError({ ...fields });`,
  `${named} new InternalError(fields);`,
  `${named} InternalError.make({ message: cause });`,
  `${named} InternalError.makeOption({ message: cause });`,
  `${named} InternalError.makeEffect({ message: cause });`,
  `${renamed} new Failure({ message: cause });`,
  `${renamed} Failure.make({ message: cause });`,
  `${namespace} new Errors.InternalError({ message: cause });`,
  `${namespace} Errors.InternalError.make({ message: cause });`,
];

const allowed = [
  `${named} new InternalError({ message: "Try again later." });`,
  `${named} InternalError.make({ message: "Try again later." });`,
  `${renamed} new Failure({ message: "Try again later." });`,
  `${namespace} new Errors.InternalError({ message: "Try again later." });`,
  `${namespace} new Errors.BadRequestError({ message: cause });`,
  `${named} InternalError.annotate(options);`,
  'import { InternalError } from "./other.ts"; new InternalError({ message: cause });',
];

tester.run("internal-error-text", internalErrorText, {
  valid: allowed,
  invalid: Arr.map(leaks, (code) => ({ code, errors: 1 })),
});
