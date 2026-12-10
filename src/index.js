// Detect breaking changes between two OpenAPI 3 specs.
//
// A diff of two specs is not the useful artifact; the classification is. Removing an
// endpoint breaks every client, and so does making an optional parameter required,
// dropping a response field someone reads, narrowing an enum, or adding an auth
// requirement. Adding an endpoint breaks nobody.
//
// It compares the spec documents, not the running services. Behaviour that drifts
// without the spec changing is invisible here, which is why the deploy still needs its
// own contract tests.

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

const firstSchema = (content) => {
  if (!content || typeof content !== "object") return null;
  const media = content["application/json"] ?? content[Object.keys(content)[0]];
  return media?.schema ?? null;
};

const propsOf = (schema) => {
  const out = new Map();
  if (!schema || typeof schema !== "object") return out;
  const props = schema.properties;
  if (!props || typeof props !== "object") return out;
  for (const [name, def] of Object.entries(props)) {
    if (!def || typeof def !== "object") continue;
    out.set(name, {
      type: typeof def.type === "string" ? def.type : def.oneOf ? "oneOf" : "unknown",
      enum: Array.isArray(def.enum) ? def.enum.map(String) : null,
      required: Array.isArray(schema.required) && schema.required.includes(name),
    });
  }
  return out;
};

/** Flatten a spec into comparable endpoints. */
export function extractSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new TypeError("spec must be a JSON object");
  if (!spec.paths || typeof spec.paths !== "object") throw new TypeError("spec has no paths object");

  const endpoints = new Map();
  const globalSecurity = Array.isArray(spec.security) && spec.security.length > 0;

  for (const [path, item] of Object.entries(spec.paths)) {
    if (!item || typeof item !== "object") continue;
    const sharedParams = Array.isArray(item.parameters) ? item.parameters : [];

    for (const method of METHODS) {
      const op = item[method];
      if (!op || typeof op !== "object") continue;

      const rawParams = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])];
      const params = rawParams
        .filter((p) => p && typeof p === "object" && typeof p.name === "string")
        .map((p) => ({ name: p.name, in: p.in ?? "query", required: p.required === true }));

      const responses = new Map();
      for (const [code, res] of Object.entries(op.responses ?? {})) {
        if (!res || typeof res !== "object") continue;
        const schema = firstSchema(res.content);
        responses.set(String(code), propsOf(schema));
      }

      const requestProps = propsOf(firstSchema(op.requestBody?.content));

      const enums = new Map();
      for (const source of [requestProps, ...[...responses.values()]]) {
        for (const [name, def] of source) {
          if (def.enum) enums.set(name, new Set(def.enum));
        }
      }

      endpoints.set(`${method.toUpperCase()} ${path}`, {
        method: method.toUpperCase(),
        path,
        params,
        responses,
        requestProps,
        enums,
        secured: globalSecurity || (Array.isArray(op.security) && op.security.length > 0),
      });
    }
  }

  return endpoints;
}

const WEIGHT = { high: 10, medium: 5, low: 2 };

export const RULES = [
  {
    id: "B001",
    severity: "high",
    title: "Endpoint removed",
    test(oldSpec, newSpec) {
      const removed = [...oldSpec.keys()].filter((k) => !newSpec.has(k));
      if (removed.length === 0) return null;
      return removed.join(", ");
    },
    fix: "Keep the old operation until every client has moved, or version the API; a removed route fails as a 404 with no explanation.",
  },
  {
    id: "B002",
    severity: "high",
    title: "Parameter became required",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, oldEp] of oldSpec) {
        const newEp = newSpec.get(key);
        if (!newEp) continue;
        for (const oldParam of oldEp.params) {
          if (oldParam.required) continue;
          const match = newEp.params.find((p) => p.name === oldParam.name && p.in === oldParam.in);
          if (match?.required) hits.push(`${key} ${oldParam.in}.${oldParam.name}`);
        }
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "New required inputs need a major version, or a default on the server; existing callers will start getting 400s.",
  },
  {
    id: "B003",
    severity: "high",
    title: "New required parameter",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, newEp] of newSpec) {
        const oldEp = oldSpec.get(key);
        if (!oldEp) continue;
        for (const newParam of newEp.params) {
          if (!newParam.required) continue;
          const existed = oldEp.params.some((p) => p.name === newParam.name && p.in === newParam.in);
          if (!existed) hits.push(`${key} ${newParam.in}.${newParam.name}`);
        }
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "Make it optional with a server-side default, or ship it as a new operation; a new required parameter rejects every existing request.",
  },
  {
    id: "B004",
    severity: "high",
    title: "Response field removed",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, oldEp] of oldSpec) {
        const newEp = newSpec.get(key);
        if (!newEp) continue;
        for (const [code, oldProps] of oldEp.responses) {
          const newProps = newEp.responses.get(code);
          if (!newProps) continue;
          for (const name of oldProps.keys()) {
            if (!newProps.has(name)) hits.push(`${key} ${code} ${name}`);
          }
        }
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "Deprecate the field and keep returning it until clients stop reading it; removing it turns into undefined at the call site.",
  },
  {
    id: "B005",
    severity: "high",
    title: "Response field type changed",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, oldEp] of oldSpec) {
        const newEp = newSpec.get(key);
        if (!newEp) continue;
        for (const [code, oldProps] of oldEp.responses) {
          const newProps = newEp.responses.get(code);
          if (!newProps) continue;
          for (const [name, oldDef] of oldProps) {
            const newDef = newProps.get(name);
            if (newDef && newDef.type !== oldDef.type) hits.push(`${key} ${code} ${name} ${oldDef.type}->${newDef.type}`);
          }
        }
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "Add a new field with the new type and keep the old one for a release; a type change is a runtime parse error in typed clients.",
  },
  {
    id: "B006",
    severity: "medium",
    title: "Enum value removed",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, oldEp] of oldSpec) {
        const newEp = newSpec.get(key);
        if (!newEp) continue;
        for (const [field, oldValues] of oldEp.enums) {
          const newValues = newEp.enums.get(field);
          if (!newValues) continue;
          for (const value of oldValues) {
            if (!newValues.has(value)) hits.push(`${key} ${field}=${value}`);
          }
        }
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "Keep accepting the old value and stop emitting it; a removed enum member is a validation failure for anyone still sending it.",
  },
  {
    id: "B007",
    severity: "medium",
    title: "Authentication requirement added",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, oldEp] of oldSpec) {
        const newEp = newSpec.get(key);
        if (!newEp) continue;
        if (!oldEp.secured && newEp.secured) hits.push(key);
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "Announce it, and return 401 with a documented scheme; anonymous callers start failing the moment it ships.",
  },
  {
    id: "B008",
    severity: "medium",
    title: "Response status code removed",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, oldEp] of oldSpec) {
        const newEp = newSpec.get(key);
        if (!newEp) continue;
        for (const code of oldEp.responses.keys()) {
          if (!newEp.responses.has(code)) hits.push(`${key} ${code}`);
        }
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "Clients branch on status codes; keep the code and change its body, or treat it as a breaking change.",
  },
  {
    id: "B009",
    severity: "high",
    title: "Request body field became required",
    test(oldSpec, newSpec) {
      const hits = [];
      for (const [key, oldEp] of oldSpec) {
        const newEp = newSpec.get(key);
        if (!newEp) continue;
        for (const [name, oldDef] of oldEp.requestProps) {
          const newDef = newEp.requestProps.get(name);
          if (newDef && !oldDef.required && newDef.required) hits.push(`${key} ${name}`);
        }
      }
      return hits.length ? hits.join(", ") : null;
    },
    fix: "Default it server-side; a newly required body field rejects requests that were valid yesterday.",
  },
];

export function compareSpecs(oldSpec, newSpec) {
  const before = extractSpec(oldSpec);
  const after = extractSpec(newSpec);
  const findings = [];

  for (const rule of RULES) {
    let message = null;
    try {
      message = rule.test(before, after);
    } catch {
      message = null;
    }
    if (message) {
      findings.push({ rule: rule.id, severity: rule.severity, title: rule.title, message, fix: rule.fix });
    }
  }

  return {
    schema: "apibreak/report/v1",
    before: before.size,
    after: after.size,
    findings,
    counts: countBySeverity(findings),
    score: scoreOf(findings),
    breaking: findings.some((f) => f.severity === "high"),
  };
}

export function countBySeverity(findings) {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  return counts;
}

export function scoreOf(findings) {
  const penalty = findings.reduce((sum, f) => sum + (WEIGHT[f.severity] ?? 0), 0);
  return Math.max(0, 100 - penalty);
}

export function formatReport(report) {
  const lines = [
    `apibreak ${report.schema} before=${report.before} after=${report.after}`,
    `score=${report.score} high=${report.counts.high} medium=${report.counts.medium} breaking=${report.breaking}`,
  ];
  for (const f of report.findings) {
    lines.push(`${f.severity.toUpperCase()} ${f.rule} ${f.title}`);
    lines.push(`  what: ${f.message}`);
    lines.push(`  fix:  ${f.fix}`);
  }
  if (report.findings.length === 0) lines.push("no breaking changes");
  return lines.join("\n");
}

export function ruleSummary() {
  return RULES.map((r) => ({ id: r.id, severity: r.severity, title: r.title }));
}
