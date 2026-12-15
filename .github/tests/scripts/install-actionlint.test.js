"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { install } = require("../../scripts/install-actionlint");

test("failed downloads and invalid archives stop before installation", async t => {
  const download = t.mock.method(global, "fetch", async () => new Response(null, { status: 503 }));
  await assert.rejects(install(), /download failed with HTTP 503/);
  download.mock.mockImplementation(async () => new Response("unexpected archive"));
  await assert.rejects(install(), /failed SHA-256 verification/);
});
