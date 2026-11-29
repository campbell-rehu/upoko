import assert from "node:assert/strict";
import { parseProcessArgs } from "../src/cli/commands/processOptions.js";
import { buildAudibleSearchUrl } from "../src/core/services/audibleService.js";

const parsed = parseProcessArgs([
  "--input",
  "/library/book.m4b",
  "--output",
  "/library/tagged",
  "--title",
  "A Book",
  "--author",
  "A Writer",
  "--asin",
  "B012345678",
  "--json",
]);

assert.equal(parsed.inputPath, "/library/book.m4b");
assert.equal(parsed.outputDir, "/library/tagged");
assert.equal(parsed.title, "A Book");
assert.equal(parsed.author, "A Writer");
assert.equal(parsed.asin, "B012345678");
assert.equal(parsed.nonInteractive, true);
assert.equal(parsed.json, true);

assert.equal(
  parseProcessArgs(["/library/book", "--non-interactive"]).nonInteractive,
  true,
);
assert.throws(
  () => parseProcessArgs(["--asin", "not-an-asin"]),
  /ASIN must be exactly 10 alphanumeric characters/,
);
assert.throws(
  () => parseProcessArgs(["--input"]),
  /Missing value for --input/,
);

const audibleUrl = new URL(buildAudibleSearchUrl({
  title: "A Book & Its Sequel",
  author: "A Writer",
}));
assert.equal(audibleUrl.pathname, "/1.0/catalog/products");
assert.equal(audibleUrl.searchParams.get("title"), "A Book & Its Sequel");
assert.equal(audibleUrl.searchParams.get("author"), "A Writer");
assert.equal(audibleUrl.searchParams.get("num_results"), "10");
assert.equal(audibleUrl.searchParams.has("keywords"), false);

console.log("Process CLI tests passed");
