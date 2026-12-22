"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");

function splitLines(text) {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function summarize(lines) {
  const limit = 16_000;
  const indexes = new Set();
  function include(start, end) {
    for (let i = Math.max(0, start); i < Math.min(lines.length, end); i++) indexes.add(i);
  }
  include(0, 20);
  include(lines.length - 20, lines.length);

  let failures = [];
  for (const [i, line] of lines.entries()) {
    if (/not ok|FAIL(?:ED|URE)?|Traceback|AssertionError|^\s*[×✖]|Error:/u.test(line)) failures.push(i);
  }
  if (failures.length > 12) {
    failures = Array.from({ length: 12 }, (_, i) => failures[Math.round(i * (failures.length - 1) / 11)]);
  }
  for (const i of failures) include(i - 1, i + 4);

  // Reserve space for later failures even if an early line is enormous.
  const perLine = Math.max(32, Math.floor((limit - 1000) / Math.max(1, indexes.size)));
  const selected = [];
  let previous = -1;
  for (const i of [...indexes].sort((a, b) => a - b)) {
    if (i > previous + 1) selected.push("... omitted lines; complete output is in the job log ...");
    selected.push(lines[i].slice(0, perLine));
    previous = i;
  }
  return selected.join("\n").slice(0, limit);
}

function saveArtifact(source, text) {
  const { dir, name } = path.parse(source);
  const limit = 1024 * 1024;
  let data = Buffer.from(text, "utf8");
  if (data.length > limit) {
    // Preserve failures from the middle of long logs alongside their beginning and end.
    const summary = Buffer.from("\n... truncated log, selected diagnostics follow ...\n" +
      summarize(splitLines(text)) + "\n... log tail ...\n");
    const side = Math.floor((limit - summary.length) / 2);
    data = Buffer.concat([data.subarray(0, side), summary, data.subarray(-side)]);
  }
  fs.writeFileSync(path.join(dir, `${name}.bounded.txt`), data);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "exit-code": { type: "string" } },
});
if (positionals.length !== 1) throw new Error("Expected a source log path");
const [source] = positionals;
const text = fs.existsSync(source) ? fs.readFileSync(source, "utf8") : "No check output was produced.";
saveArtifact(source, text.replace(/\r\n?/g, "\n"));
if (values["exit-code"] !== undefined) {
  const status = values["exit-code"] === "0" ? "success" : "failure";
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "status=" + status + "\n");
}
