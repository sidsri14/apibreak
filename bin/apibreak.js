#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { compareSpecs, formatReport, ruleSummary } from "../src/index.js";

function usage() {
  console.log(`apibreak - detect breaking changes between two OpenAPI 3 specs

usage:
  apibreak diff <old.json> <new.json> [--json] [--fail-on-breaking]
  apibreak rules

Exit codes: 0 no breaking change, 1 breaking change with --fail-on-breaking, 2 usage/read error.
`);
}

const stripBom = (t) => (typeof t === "string" && t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

const read = (file) => {
  try {
    return JSON.parse(stripBom(readFileSync(file, "utf8")));
  } catch (err) {
    console.error(`apibreak: cannot read ${file}: ${err.message}`);
    process.exit(2);
  }
};

const [, , command, ...rest] = process.argv;

if (command === "rules") {
  for (const r of ruleSummary()) console.log(`${r.id} ${r.severity.padEnd(6)} ${r.title}`);
  process.exit(0);
}

if (command !== "diff") {
  usage();
  process.exit(2);
}

const flags = new Set();
const positional = [];
for (const a of rest) {
  if (a.startsWith("--")) flags.add(a);
  else positional.push(a);
}

if (positional.length < 2) {
  usage();
  process.exit(2);
}

const [oldFile, newFile] = positional;
let report;
try {
  report = { ...compareSpecs(read(oldFile), read(newFile)), oldFile, newFile };
} catch (err) {
  console.error(`apibreak: ${err.message}`);
  process.exit(2);
}

if (flags.has("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatReport(report));
}

process.exit(flags.has("--fail-on-breaking") && report.breaking ? 1 : 0);
