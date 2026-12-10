# apibreak

Detect breaking changes between two OpenAPI 3 specs: a removed endpoint, a parameter that
became required, a response field someone reads that is gone, a narrowed enum, a new auth
requirement.

A diff of two specs is not the useful artifact — the **classification** is. Adding an
endpoint breaks nobody; making an optional parameter required breaks every caller, and
it looks like a one-word change in review.

## Run

Node 20+, no dependencies:

```sh
node bin/apibreak.js diff old.json new.json
node bin/apibreak.js diff old.json new.json --json --fail-on-breaking
node bin/apibreak.js rules
```

Exit codes: `0` no breaking change, `1` breaking change with `--fail-on-breaking`,
`2` usage or read error.

## Rules

| id | severity | fires when |
|---|---|---|
| B001 | high | an endpoint (method + path) present before is gone |
| B002 | high | a parameter that was optional is now required |
| B003 | high | a new required parameter appears |
| B004 | high | a response property present before is gone |
| B005 | high | a response property's type changed (`string` → `integer`) |
| B006 | medium | an enum loses a value |
| B007 | medium | authentication is now required (operation or document level) |
| B008 | medium | a response status code is no longer documented |
| B009 | high | a request body property became required |

Deliberately **not** flagged: new endpoints, new optional parameters, new response
fields, added enum values, added status codes. Those are additive, and a tool that cries
about them gets switched off before it catches anything real.

Scoring: 100 minus 10 per high, 5 per medium, 2 per low, floored at 0.

## Example

```sh
$ node bin/apibreak.js diff examples/v1.json examples/v2.json
apibreak apibreak/report/v1 before=2 after=1
score=50 high=4 medium=2 breaking=true
HIGH   B001 Endpoint removed            GET /health
HIGH   B002 Parameter became required   GET /users query.limit
HIGH   B003 New required parameter      GET /users query.tenant
HIGH   B004 Response field removed      GET /users 200 name
MEDIUM B006 Enum value removed          GET /users status=pending
MEDIUM B007 Authentication added        GET /users
```

Diffing a spec against itself prints `score=100 high=0 medium=0 breaking=false` — the
cheapest way to confirm the comparator is wired up before trusting it in CI.

## Tests

```sh
npm test
```

18 tests cover endpoint flattening (including path-level parameters), rejection of
non-specs, each rule's firing and non-firing case, the additive cases that must stay
silent, operation-level vs document-level auth, enum narrowing vs widening, and a
realistic release that trips four rules at once.

## Limits

- Compares documents, not services. Behaviour that drifts without the spec changing is
  invisible — this is not a substitute for contract tests against a running instance.
- Reads `application/json` only; multipart, form-urlencoded and streaming bodies are
  skipped.
- Only `properties` at the top level: nested objects, arrays of objects, `allOf`/
  `oneOf` composition and `$ref` resolution are not followed.
- No semantic versioning advice, no diff of descriptions or examples, and no judgment
  about whether a removed endpoint was ever documented publicly.
- A clean report means the two documents are additive. It does not mean the change is
  safe: a renamed response field listed as removed *and* added reads as fine here.

## License

MIT
