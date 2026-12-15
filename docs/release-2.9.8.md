# OpenBEXI Timeline 2.9.8

Try the [3D dinosaur museum](https://arcazj.github.io/openbexi_timeline/demos.html?demo=dinausaurs&story=museum)
or [browse all live demos](https://arcazj.github.io/openbexi_timeline/).
The [2.9.8 downloads](https://github.com/arcazj/openbexi_timeline/releases/tag/2.9.8)
include a Windows installer, matching ZIP and tar.gz source archives and SHA-256 checksums.

## Guided demos

- Nine clickable screenshots open the corresponding live examples. The seven
  datasets now have 22 guided chapters. Share a chapter with its current view,
  or choose **Explore freely** to return to the full dataset.
- The dinosaur tour follows nine chapters from early fossils through the
  end of the Cretaceous, surviving birds and museum discoveries. Switch between
  fossil ranges and 3D models or explore all 224 genera.
- The space history example has clearer labels for Sputnik, Apollo and Voyager.
  The original dates and descriptions are preserved.
- The fictional Kite-1 survey demonstrates milestones, overlapping sessions and
  nested activities. Replaying the collector example leaves its JSON file intact.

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

- All 510 JavaScript tests and 14 release publishing tests passed.
- The 18 guided tour checks and 16 static site checks passed in Chromium.
  The earlier 28 checks for Overview and startup dragging also passed.
- The Python server suite passed 182 tests. One symlink test was skipped
  because the Windows test account lacked permission to create symbolic links.
- All 282 collector and plugin tests passed, including the six MQTT tests
  with a local Mosquitto broker.
- The configuration schema and public file checks passed. See the
  [2.9.8 regression report](release-2.9.8-regressions.json) for the test scope.
