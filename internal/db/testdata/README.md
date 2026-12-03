# Frozen v0.1.0 compatibility fixtures

These are synthetic data written through the HTTP API of the **published v0.1.0
Linux amd64 executable**, downloaded from:

https://github.com/KonglingDaDa/Portfolio/releases/download/v0.1.0/portfolio-linux-amd64.zip

`v0.1.0-provenance.json` records the executable, ledger and backup SHA-256 hashes.
The historical executable is never committed. Tests are completely offline.

- `v0.1.0-ledger.db`: cleanly stopped original ledger, checkpointed, switched to
  DELETE journal mode, and vacuumed with 512-byte pages to keep this fixture small.
  No schema or business rows were rewritten by current Portfolio code.
- `v0.1.0-backup.zip`: unmodified response from the old executable's backup API.
  Its original database page size and manifest checksum are preserved.
- `v0.1.0-expected.json`: original HTTP responses, including every financial
  decimal, FIFO lot, timestamp, review field, pattern card and holding plan.
- `v0.1.0-image.png`: synthetic one-pixel image for byte-for-byte attachment checks.

The ledger and ZIP together occupy 72,179 bytes. The fixture contains two intraday
trades on a custom 12.5 multiplier future, two stock purchase lots across the DST
fold, a split, sale, dividend, deposit and withdrawal. It also contains a workbook,
a six-section daily review (discipline is computed), book card, holding plan and
image links. Every value is synthetic; no API key, updater token, or personal data
was used. `auto_apply_idle=true` in the source verifies that restore resets it to
false without changing the historical original.

To reproduce deliberately (this replaces the fixtures and their random IDs):

```sh
python3 internal/db/testdata/generate_v010.py /absolute/path/to/extracted/v0.1.0/portfolio
```

The generator requires Python's standard library and creates an isolated temporary
state directory with `127.0.0.1:0`. Do not regenerate these fixtures from the current
source tree or update the snapshots merely to make a regression pass.

The compatibility test uses `/api/v1/analytics/overview`, whose response contains
both `kp_is` and `equity`. There are no separate `/analytics/kpis` or
`/analytics/equity` endpoints in v0.1.0. Additive response fields are allowed;
all historical fields, array lengths and values must remain identical.
