import test from "node:test";
import assert from "node:assert/strict";
import { extractSpec, compareSpecs, countBySeverity, scoreOf, formatReport, ruleSummary } from "../src/index.js";

const json = (schema, extra = {}) => ({ "application/json": { schema }, ...extra });

const base = () => ({
  openapi: "3.0.3",
  paths: {
    "/users": {
      get: {
        parameters: [{ name: "limit", in: "query", required: false }],
        responses: {
          "200": { content: json({ type: "object", properties: { id: { type: "string" }, name: { type: "string" }, status: { type: "string", enum: ["active", "pending"] } } }) },
          "400": { content: json({ type: "object", properties: { error: { type: "string" } } }) },
        },
      },
      post: {
        requestBody: { content: json({ type: "object", required: ["name"], properties: { name: { type: "string" }, note: { type: "string" } } }) },
        responses: { "201": { content: json({ type: "object", properties: { id: { type: "string" } } }) } },
      },
    },
    "/health": { get: { responses: { "200": { content: json({ type: "object", properties: { ok: { type: "boolean" } } }) } } } },
  },
});

const ids = (oldSpec, newSpec) => compareSpecs(oldSpec, newSpec).findings.map((f) => f.rule).sort();
const msg = (oldSpec, newSpec, id) => compareSpecs(oldSpec, newSpec).findings.find((f) => f.rule === id)?.message ?? "";

const clone = (spec) => JSON.parse(JSON.stringify(spec));

test("identical specs produce no findings", () => {
  const report = compareSpecs(base(), base());
  assert.equal(report.findings.length, 0, JSON.stringify(report.findings));
  assert.equal(report.breaking, false);
  assert.equal(report.score, 100);
  assert.equal(report.before, 3);
  assert.equal(report.after, 3);
});

test("adding an endpoint or an optional parameter is not breaking", () => {
  const next = clone(base());
  next.paths["/users/{id}"] = { get: { parameters: [{ name: "id", in: "path", required: true }], responses: { "200": { content: json({ type: "object" }) } } } };
  next.paths["/users"].get.parameters.push({ name: "cursor", in: "query", required: false });
  assert.deepEqual(ids(base(), next), []);
});

test("extractSpec flattens methods and path-level parameters", () => {
  const spec = clone(base());
  spec.paths["/users"].parameters = [{ name: "trace", in: "header", required: false }];
  const endpoints = extractSpec(spec);
  assert.deepEqual([...endpoints.keys()].sort(), ["GET /health", "GET /users", "POST /users"]);
  assert.deepEqual(endpoints.get("GET /users").params.map((p) => p.name), ["trace", "limit"]);
});

test("extractSpec rejects input that is not a spec", () => {
  assert.throws(() => extractSpec(null), /must be a JSON object/);
  assert.throws(() => extractSpec({ openapi: "3.0.0" }), /no paths object/);
});

test("B001 flags a removed endpoint", () => {
  const next = clone(base());
  delete next.paths["/health"];
  assert.ok(ids(base(), next).includes("B001"));
  assert.match(msg(base(), next, "B001"), /GET \/health/);
});

test("B002 flags a parameter that became required", () => {
  const next = clone(base());
  next.paths["/users"].get.parameters[0].required = true;
  assert.ok(ids(base(), next).includes("B002"));
  assert.match(msg(base(), next, "B002"), /GET \/users query\.limit/);
});

test("B003 flags a new required parameter only", () => {
  const next = clone(base());
  next.paths["/users"].get.parameters.push({ name: "tenant", in: "query", required: true });
  assert.ok(ids(base(), next).includes("B003"));
  assert.match(msg(base(), next, "B003"), /query\.tenant/);
});

test("B004 flags a removed response field", () => {
  const next = clone(base());
  delete next.paths["/users"].get.responses["200"].content["application/json"].schema.properties.status;
  assert.ok(ids(base(), next).includes("B004"));
  assert.match(msg(base(), next, "B004"), /GET \/users 200 status/);
});

test("B005 flags a changed response field type", () => {
  const next = clone(base());
  next.paths["/users"].get.responses["200"].content["application/json"].schema.properties.id.type = "integer";
  assert.ok(ids(base(), next).includes("B005"));
  assert.match(msg(base(), next, "B005"), /id string->integer/);
});

test("B006 flags a removed enum value, not an added one", () => {
  const narrowed = clone(base());
  narrowed.paths["/users"].get.responses["200"].content["application/json"].schema.properties.status.enum = ["active"];
  assert.ok(ids(base(), narrowed).includes("B006"));
  assert.match(msg(base(), narrowed, "B006"), /status=pending/);

  const widened = clone(base());
  widened.paths["/users"].get.responses["200"].content["application/json"].schema.properties.status.enum = ["active", "pending", "closed"];
  assert.ok(!ids(base(), widened).includes("B006"));
});

test("B007 flags security added at the operation and at the document level", () => {
  const opLevel = clone(base());
  opLevel.paths["/users"].get.security = [{ bearerAuth: [] }];
  assert.ok(ids(base(), opLevel).includes("B007"));
  assert.match(msg(base(), opLevel, "B007"), /GET \/users/);

  const global = clone(base());
  global.security = [{ bearerAuth: [] }];
  assert.equal(compareSpecs(base(), global).findings.find((f) => f.rule === "B007").message.split(", ").length, 3);
});

test("B007 does not fire when security was already required", () => {
  const before = clone(base());
  before.security = [{ bearerAuth: [] }];
  const after = clone(before);
  after.paths["/users"].get.summary = "list users";
  assert.ok(!ids(before, after).includes("B007"));
});

test("B008 flags a removed status code", () => {
  const next = clone(base());
  delete next.paths["/users"].get.responses["400"];
  assert.ok(ids(base(), next).includes("B008"));
  assert.match(msg(base(), next, "B008"), /GET \/users 400/);
});

test("B009 flags a request body field that became required", () => {
  const next = clone(base());
  next.paths["/users"].post.requestBody.content["application/json"].schema.required = ["name", "note"];
  assert.ok(ids(base(), next).includes("B009"));
  assert.match(msg(base(), next, "B009"), /POST \/users note/);
});

test("a realistic release raises several breaking rules at once", () => {
  const next = clone(base());
  delete next.paths["/health"];
  next.paths["/users"].get.parameters[0].required = true;
  delete next.paths["/users"].get.responses["200"].content["application/json"].schema.properties.name;
  next.security = [{ bearerAuth: [] }];
  const report = compareSpecs(base(), next);
  assert.deepEqual(report.findings.map((f) => f.rule).sort(), ["B001", "B002", "B004", "B007"]);
  assert.equal(report.breaking, true);
});

test("scoring and counts follow severity weights", () => {
  assert.equal(scoreOf([]), 100);
  assert.equal(scoreOf([{ severity: "high" }]), 90);
  assert.equal(scoreOf([{ severity: "medium" }, { severity: "medium" }]), 90);
  assert.deepEqual(countBySeverity([{ severity: "high" }, { severity: "medium" }]), { high: 1, medium: 1, low: 0 });
});

test("formatReport names the rule, what changed, and the fix", () => {
  const next = clone(base());
  delete next.paths["/health"];
  const text = formatReport(compareSpecs(base(), next));
  assert.match(text, /before=3 after=2/);
  assert.match(text, /B001/);
  assert.match(text, /what:/);
  assert.match(text, /fix:/);
});

test("ruleSummary lists nine rules in order", () => {
  assert.deepEqual(ruleSummary().map((r) => r.id), ["B001", "B002", "B003", "B004", "B005", "B006", "B007", "B008", "B009"]);
});
