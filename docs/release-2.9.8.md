# OpenBEXI Timeline 2.9.8

## Changes

- Connected timelines prefetch records in both directions and reuse recently
  visited ranges when you reverse a drag. The grid, dates and band backgrounds
  follow the first drag even while the initial request is pending.
- Overview can request a wider range of compact records without changing the
  main timeline's counts, search results or table. See
  [progressive loading](progressive-loading.md) for tuning options.
- The Python server reports the time range of a fully indexed archive and
  caches complete single-page responses by revision, user and query.
- The collector can update only the affected UTC hours in a single-owner
  partitioned archive without nested activities. Moving an event updates both
  its old and new hours.

## Upgrade

Update the server, collector and public plugins together. Older progressive
providers keep their existing loading behavior by default.

The collector reads existing indexes and can compress large file histories
in version 2 checkpoints. If you downgrade, an older collector may replay
those histories. See the [collector guide](../timeline_data_collector/README.md)
for details.

## Local validation

- All 509 JavaScript tests passed. All 28 Chromium cases for Overview and
  startup dragging passed across desktop and narrow layouts.
- The Python server suite passed 182 tests and skipped one.
- The collector and plugin suite passed 276 tests. Six MQTT tests could
  not start because the local test runner could not find Mosquitto.
- The HBDS schema and public file checks passed.
