# OpenBEXI Timeline

Explore millions of years of dinosaur history or follow a spacecraft minute by minute.
OpenBEXI Timeline puts events, durations and overlapping activities on an interactive
timeline. Switch between a timeline, a sortable table and a split view of both.

**2.9.8** · [Release notes](docs/release-2.9.8.md) · [Downloads](#downloads) · [Quick start](#quick-start)

<!-- LIVE_DEMOS:START -->
**[Open the 3D dinosaur museum](https://arcazj.github.io/openbexi_timeline/demos.html?demo=dinausaurs&story=museum)** · [All live demos](https://arcazj.github.io/openbexi_timeline/) · [Data and models](docs/demos.md#live-demos)

[![Four dinosaur models arranged by age in the 3D museum](docs/ui/gallery/museum.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=dinausaurs&story=museum)

Select a dinosaur to inspect it. Switch to **Scientific** to compare fossil ranges, or choose **Explore freely** to browse all 224 genera.

## Choose a live demo

Click any screenshot to open that view in your browser. No installation required.

| Explore a timeline | Try another view |
| :---: | :---: |
| [![Fossil ranges at the end of the Cretaceous](docs/ui/gallery/extinction.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=dinausaurs&story=extinction)<br>**[The last dinosaurs](https://arcazj.github.io/openbexi_timeline/demos.html?demo=dinausaurs&story=extinction)**<br>Which ranges reach the end of the Cretaceous? | [![Apollo records in the timeline and table](docs/ui/gallery/apollo.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=space_exploration&story=apollo)<br>**[Missions to the Moon](https://arcazj.github.io/openbexi_timeline/demos.html?demo=space_exploration&story=apollo)**<br>Compare key moments from Apollo 8, 11 and 13. |
| [![Monet’s paintings and life events on two time scales](docs/ui/gallery/garden.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=monet&story=garden)<br>**[Monet at Giverny](https://arcazj.github.io/openbexi_timeline/demos.html?demo=monet&story=garden)**<br>Compare the years of his paintings with his age. | [![Periods and events across religious traditions](docs/ui/gallery/parallel.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=religions&story=parallel)<br>**[Parallel histories](https://arcazj.github.io/openbexi_timeline/demos.html?demo=religions&story=parallel)**<br>Compare three centuries across multiple traditions. |
| [![Minute-by-minute chronology of the Dallas visit](docs/ui/gallery/arrival.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=jfk&story=arrival)<br>**[Dallas, 1963](https://arcazj.github.io/openbexi_timeline/demos.html?demo=jfk&story=arrival)**<br>Explore the morning of November 22 in local accounts. | [![Overlapping activities in a fictional schedule](docs/ui/gallery/overlap.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=default-dataset&story=overlap)<br>**[A busy day](https://arcazj.github.io/openbexi_timeline/demos.html?demo=default-dataset&story=overlap)**<br>Find concurrent tasks in a day of sample data. |
| [![Satellite visibility windows grouped by satellite](docs/ui/gallery/passes.jpg)](https://arcazj.github.io/openbexi_timeline/demos.html?demo=ephemeris&story=passes)<br>**[Satellite visibility](https://arcazj.github.io/openbexi_timeline/demos.html?demo=ephemeris&story=passes)**<br>Spot overlapping windows for two satellites. | [![An interactive timeline of fictional satellite launches and re-entries inside a host page](docs/ui/gallery/embedded.jpg)](https://arcazj.github.io/openbexi_timeline/demos/embedded-earth-orbit.html)<br>**[Embedded timeline](https://arcazj.github.io/openbexi_timeline/demos/embedded-earth-orbit.html)**<br>Select a launch and watch the host page respond. |
<!-- LIVE_DEMOS:END -->

## Try it in the browser

- **Follow a story.** Pick a chapter from the menu, use **Next** to move through the tour, or choose **Explore freely** to open the full dataset.
- **Find a record.** Search by name, filter the results and select an event to read its details.
- **Change the scale.** Zoom into a short interval and use the overview to keep the rest of the timeline in sight.
- **Compare records.** Open **Split** to see how a row in the table relates to its neighbors in time.

## Downloads

| OpenBEXI Timeline 2.9.8 | Choose this if you want to… |
| --- | --- |
| [Windows installer (x64)](https://github.com/arcazj/openbexi_timeline/releases/download/2.9.8/openbexi-timeline-2.9.8-windows-x64-setup.exe) | Run the desktop application with bundled Python. See the [installation guide](docs/windows-installation.md). |
| [Source ZIP](https://github.com/arcazj/openbexi_timeline/releases/download/2.9.8/openbexi-timeline-2.9.8-source.zip) | Extract the source and public examples with a graphical archive tool. |
| [Source tar.gz](https://github.com/arcazj/openbexi_timeline/releases/download/2.9.8/openbexi-timeline-2.9.8-source.tar.gz) | Extract the same source and examples with `tar` on Linux or macOS. |

[All 2.9.8 downloads](https://github.com/arcazj/openbexi_timeline/releases/tag/2.9.8) ·
[SHA-256 checksums](https://github.com/arcazj/openbexi_timeline/releases/download/2.9.8/SHA256SUMS)

## Quick start

To **run the demos locally**, extract either source archive and run these
commands from the folder containing `package.json` with Node.js 24 and npm.

```sh
npm ci
npm run demo
```

Open the [local museum tour](http://localhost:8780/demos.html?demo=dinausaurs&story=museum)
or the [sample schedule](http://localhost:8780/demos.html).

## Build your own timeline

Start with the [Kite-1 sample data](examples/DEMO/input/events.json). This fictional
island survey shows how to represent a milestone, nest activities inside a session
and track two tasks that run at the same time. See the [sample configuration](HBDS/yaml/DEMO_default.yml)
and [collector guide](timeline_data_collector/README.md), or [embed a timeline](docs/embedding.md) in your own page.

## Documentation

[User guide](docs/help-guide.md) · [Configuration](HBDS/README.md) ·
[Data collector](timeline_data_collector/README.md) · [API reference](docs/api.md) · [All guides](docs/README.md)

## License

See the [license](LICENSE) for commercial use and free-use exemptions.
[Third-party notices](docs/third-party-notices.md) also apply.
