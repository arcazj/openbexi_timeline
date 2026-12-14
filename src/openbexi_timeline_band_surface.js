import {bandTicks, secondaryTicks} from './openbexi_timeline_ticks.js';
import {formatTimelineValue} from './openbexi_timeline_data_parser.js';

// Retain the labels still on screen. Reuse the remaining sprites for new
// dates, so a long drag never builds up one set of objects per interval.
function placeLabels(pool, ticks, place) {
    const wanted = new Set(ticks.map(tick => tick.time));
    const retained = new Map(), spare = [];
    for (const slot of pool) {
        if (wanted.has(slot.time)) retained.set(slot.time, slot);
        else spare.push(slot);
    }
    for (const tick of ticks) {
        let slot = retained.get(tick.time) || spare.pop();
        if (!slot) {
            slot = {};
            pool.push(slot);
        }
        place(tick, slot);
        slot.time = tick.time;
        slot.label.visible = true;
        if (slot.secondary) slot.secondary.visible = true;
    }
    for (const slot of spare) {
        slot.label.visible = false;
        if (slot.secondary) slot.secondary.visible = false;
    }
}

function drawTicks(timeline, index, surface) {
    const {band, mesh, center, grid, labels} = surface;
    const half = band.width / 2;
    const from = timeline.pixelOffSetToBandDate(index, band, center - half).getTime();
    const to = timeline.pixelOffSetToBandDate(index, band, center + half).getTime();
    const offset = timeline.params[0].displayOffsetMinutes || 0;
    // Keep measurements for the prepared interval only. Reuse overlapping
    // dates without retaining every date visited on the timeline.
    const widths = new Map(), dates = [];
    const font = 'bold ' + Math.max(12, band.fontSizeInt) + 'px ' + band.fontFamily;
    let count = 0, lastLabel = -Infinity;
    for (const {time, format} of bandTicks(band, from, to, offset)) {
        const x = timeline.dateToBandPixelOffSet(index, band, time);
        if (Math.abs(x - center) > half) continue;
        if (!grid[count]) {
            const start = mesh.children.length;
            timeline.createSegment(index, band, 0);
            grid.push(mesh.children.slice(start));
        }
        for (const line of grid[count++]) {
            line.position.x = x;
            line.visible = true;
        }
        if (band.showDateAxis === false) continue;
        const label = formatTimelineValue(time, timeline.staticTimeAxis, format || band.dateFormat, offset);
        const halfLabel = widths.get(label) ?? surface.widths?.get(label) ?? timeline.getTextWidth(label, font, 10, false) / 2;
        widths.set(label, halfLabel);
        if (x - halfLabel >= lastLabel + 8) {
            dates.push({time, format, x});
            lastLabel = x + Math.max(halfLabel, (band.tickLabelSpacing || 45) / 2);
        }
    }
    surface.widths = widths;
    for (; count < grid.length; count++) for (const line of grid[count]) line.visible = false;
    placeLabels(labels, dates, ({x, format}, slot) => timeline.createDateText(index, mesh, band, x, format, slot));
    if (surface.secondary) drawSecondaryTicks(timeline, index, surface, from, to);
}

export function drawSecondaryTicks(timeline, index, surface, from, to) {
    const {band, secondary} = surface;
    placeLabels(secondary.labels, secondaryTicks(band.secondaryScale, from, to), (tick, slot) => {
        const x = timeline.dateToBandPixelOffSet(index, band, tick.time);
        slot.label ??= secondary.create(tick.label, x);
        if (slot.label.text !== tick.label) slot.label.text = tick.label;
        slot.label.position.x = slot.label.pos_x = x;
    });
}

export function prepareBandSurface(timeline, index, band, mesh) {
    const surface = {band, mesh, center: 0, previous: 0, grid: [], labels: [], fixed: []};
    const image = mesh.children.find(child => child.userData.backgroundImage);
    if (image) surface.fixed.push({object: image, x: image.position.x});
    drawTicks(timeline, index, surface);
    return surface;
}

/** A single Overview movement can cross many main viewports. Move the
 * finite backing geometry in band-local coordinates before the next paint.
 * Keep the time transform, records, hit targets and drag origin unchanged. */
export function syncBandSurfaces(timeline, index) {
    const scene = timeline.ob_scene[index];
    // A non-finite translation permanently corrupts the mesh vertices.
    const width = scene.width;
    if (!Number.isFinite(width) || width <= 0) return;
    for (const surface of scene.bandSurfaces || []) {
        const {mesh, band} = surface;
        if (!mesh.visible) continue;
        const x = -mesh.position.x;
        if (!Number.isFinite(x) || x === surface.previous) continue;
        const step = x - surface.previous;
        surface.previous = x;
        for (const fixed of surface.fixed) fixed.object.position.x = fixed.x + x;
        // Leave room for the next frame and the wider perspective footprint.
        // A jump beyond the entire prepared area still needs just one shift.
        const margin = width * (scene.ob_camera.isPerspectiveCamera ? 1.5 : 1) +
            Math.min(width, Math.abs(step));
        if (Math.abs(x - surface.center) + margin < band.width / 2) continue;
        const center = Math.round(x / width) * width;
        if (center === surface.center) continue;
        mesh.geometry.translate(center - surface.center, 0, 0);
        surface.center = center;
        drawTicks(timeline, index, surface);
    }
}
