# @williambelle-co/monitoring

[![CI](https://github.com/williambelle-co/williambelle-monitoring-node/actions/workflows/ci.yml/badge.svg)](https://github.com/williambelle-co/williambelle-monitoring-node/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@williambelle-co/monitoring.svg)](https://www.npmjs.com/package/@williambelle-co/monitoring)

An in-app monitoring agent for Node.js applications. It reports, on a schedule,
what only the inside of a running deployment can see: the runtime it is actually
on, the environment it thinks it is in, and the package versions actually
installed.

That last one matters most. A repository can say a vulnerable package was
upgraded while production still runs the old version — this is what notices.

This is the Node counterpart of
[`WilliamBelle.Monitoring`](https://github.com/williambelle-co/williambelle-monitoring-dotnet)
for .NET. Both speak the same wire protocol, so a mixed estate reports into one
place.

## Usage

```bash
npm install @williambelle-co/monitoring
```

```ts
import { startMonitoring } from "@williambelle-co/monitoring";

startMonitoring({
  ingestUrl: process.env.MONITORING_INGEST_URL!,
  appId: process.env.MONITORING_APP_ID!,
  signingKey: process.env.MONITORING_SIGNING_KEY!, // secret store, never source
});
```

CommonJS works the same way:

```js
const { startMonitoring } = require("@williambelle-co/monitoring");
```

The application id and signing key are issued by William Belle LLC.

## What it does, exactly

Every 24 hours by default it collects:

- the Node version it is running on (`Node.js 22.5.1`)
- the environment name — which catches `development` running in production
- the name and version of each package the application depends on at runtime
- `npm`, naming the advisory registry those packages belong to

It signs that with HMAC-SHA256 and POSTs it. That is the complete data surface.

**Runtime dependencies, not everything in `node_modules`.** A deployment
installed without `--omit=dev` has its build tooling on disk beside the real
dependencies, and a published vulnerability in a bundler that never runs in
production is a false alarm. So the walk finds every package and reports the
ones reachable from your `dependencies` and `optionalDependencies`, and the
peers those declare. Where there is no readable `package.json` to work that out
from, everything found is reported — a missed vulnerability is worse than a
noisy one.

Two details differ from the .NET agent, both on purpose:

- **On disk, not loaded.** The .NET agent reads the dependency manifest the
  runtime writes beside the application. Node has no cross-format equivalent of
  "currently loaded" — `require.cache` is CommonJS-only and misses anything
  imported lazily — so this reads the tree instead. Both answer the same
  question: what did this deployment ship with.
- **`unset` rather than a guessed environment.** `NODE_ENV` is often genuinely
  unset, and reporting a default nobody configured would hide exactly the
  misconfiguration the field exists to catch.

## What it deliberately does not do

- **It accepts no inbound anything.** No endpoint, no commands, no remote
  configuration, no code execution. The channel is one-way by construction.
- **It collects no logs, no request payloads, and no user data.** It does not
  read your environment variables — only `NODE_ENV`, and only to report it.
- **It cannot break the host.** Every reporting cycle is wrapped in
  catch-log-continue, and the interval timer is `unref`'d, so an unreachable
  endpoint costs the host nothing and the agent never keeps a process alive.
  Misconfiguration is the one thing that throws, and it throws at startup rather
  than failing silently for a day.
- **It carries no dependencies at all.** It ships into other people's
  applications, so it is kept to the smallest possible supply-chain surface:
  `node:crypto`, `node:fs`, `node:path`, and the built-in `fetch`. Nothing else.

Keeping those properties true is the point of this package.

## Options

| Option | Default | |
| --- | --- | --- |
| `ingestUrl` | — | Required. e.g. `https://portal.williambelle.co/ingest/sensor` |
| `appId` | — | Required. The GUID issued for this application. |
| `signingKey` | — | Required. The key issued for this application. |
| `intervalMs` | `86400000` | How often to report. |
| `appRoot` | nearest `package.json` + `node_modules` above `process.cwd()` | Which tree to inventory. |
| `environmentName` | `NODE_ENV`, else `"unset"` | What to report as the environment. |
| `timeoutMs` | `30000` | Per-request timeout. |
| `logger` | `console` | Anything with `info(message)` and `warn(message, error)`. |

`startMonitoring` returns a handle:

```ts
const monitor = startMonitoring({ /* … */ });

await monitor.reportOnce(); // report now; resolves false on failure, never throws
monitor.stop();             // stop reporting and abort anything in flight
```

`collect`, `sign`, `findAppRoot`, and `readInstalledPackages` are exported too,
so you can see exactly what would be sent before sending anything:

```ts
import { collect } from "@williambelle-co/monitoring";
console.log(collect({ appId: "…" }));
```

## Requirements

Node 20 or newer. Both ESM and CommonJS builds ship, with TypeScript types.

## Building it yourself

```bash
npm ci
npm test    # the signature scheme, what a snapshot contains, and the wire format
npm run build
```

The test suite includes the signing vector the .NET agent asserts and the
endpoint verifies, so all three implementations stay pinned to each other.

The published package is built by GitHub Actions from a tag, with
[npm provenance](https://docs.npmjs.com/generating-provenance-statements) via
OIDC — no long-lived npm token exists for this package. Source maps are
published, so a debugger can step straight from the installed package into this
source.

## Versioning

Pre-1.0 while the reporting contract settles. Breaking changes before 1.0 will
be released as a minor version bump and described in the release notes.

## Support

Issued application ids, signing keys, and questions about a monitored
application: [support@williambelle.co](mailto:support@williambelle.co).

Licensed MIT — read it, audit it, and verify it does what this page says.
