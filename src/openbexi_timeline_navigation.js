const bounded = (value, fallback, min, max) => Number.isFinite(value) ?
    Math.max(min, Math.min(max, Math.round(value))) : fallback;
const address = entry => [entry.summary ? 'overview' : 'detail', entry.from, entry.to].join('/');

/** Window selection and retention, independent of the renderer and transport. */
export class TimelineNavigation {
    constructor(options = {}) {
        this.explicit = options === true || options.enabled === true;
        this.enabled = this.explicit;
        this.auto = options !== false && options.enabled !== false;
        this.buffer = bounded(options.buffer, 3, 1, 5);
        this.maximum = bounded(options.maximum, 8, this.buffer, 12);
        this.concurrency = bounded(options.concurrency, 3, 1, 3);
        this.context = bounded(options.context, 12, 2, 20);
        this.bytes = bounded(options.bytes, 24*1024*1024, 0, 128*1024*1024);
        this.retained = new Map();
        this.reset();
    }

    reset() {
        this.retained.clear();
        this.used = 0;
        this.previous = null;
        this.direction = -1;
        this.ahead = this.buffer;
    }

    contextRatio(band) {
        // Legacy templates often specify only two widths. Connected views
        // have their own minimum context. Authored dates and manual zoom win.
        return Math.max(this.context, Math.min(20, Number(band.overviewContextRatio) || 0));
    }

    sample(visible, now, latency, renderTime) {
        const center = (visible.from + visible.to)/2, span = visible.to - visible.from;
        const last = this.previous, elapsed = now - last?.time;
        if (last && center === last.center && span === last.span && elapsed < 150) return;
        const moving = last && elapsed > 0 && elapsed < 500 && Math.abs(span-last.span) < span*.1;
        const speed = moving ? (center-last.center)/span/elapsed : 0;
        const acceleration = speed && last.speed*speed > 0 ? Math.max(0, Math.abs(speed)-Math.abs(last.speed))/elapsed : 0;
        const lead = Math.min(2000, Math.max(80, latency + renderTime + 60));
        // Forecast in visible widths. Limit the acceleration contribution on
        // irregular pointer frames. Leave half a buffer in reserve on arrival.
        const travel = Math.abs(speed)*lead + Math.min(2, acceleration*lead*lead/2);
        this.direction = Math.sign(speed || (last ? center-last.center : 0)) || this.direction;
        this.ahead = Math.min(this.maximum, Math.max(this.buffer, Math.ceil(travel + this.buffer/2)));
        this.previous = {center, span, speed, time:now};
    }

    ranges(grid, visible, overviewSpan) {
        const {origin,span} = grid;
        const first = Math.floor((visible.from-origin)/span + 1e-6);
        const last = Math.ceil((visible.to-origin)/span - 1e-6)-1;
        const buffer = this.enabled ? this.buffer : 1;
        const left = first-(this.enabled && this.direction < 0 ? this.ahead : buffer);
        const right = last+(this.enabled && this.direction > 0 ? this.ahead : buffer);
        const ranges = [];
        for (let i=left; i<=right; i++) {
            ranges.push({from:origin+i*span,to:origin+(i+1)*span,
                background:i<first-buffer || i>last+buffer, summary:false});
        }
        if (this.enabled && overviewSpan > 0) {
            // Keep an extra cell at both ends. Coarsen very wide manual zooms
            // so one wheel gesture cannot enqueue thousands of requests.
            const center = ((visible.from+visible.to)/2-origin)/span;
            const radius = overviewSpan/span/2;
            const step = Math.max(1,Math.ceil(radius/10));
            for (const sign of [-1,1]) {
                let edge = sign < 0 ? left : right+1;
                while (sign*(edge-center) < radius+1) {
                    const next = edge+sign*step;
                    ranges.push({from:origin+Math.min(edge,next)*span,to:origin+Math.max(edge,next)*span,
                        background:true,summary:true});
                    edge = next;
                }
            }
        }
        return ranges.filter(range => range.from >= -8640000000000000 && range.to <= 8640000000000000);
    }

    take(range) {
        const key = address(range), entry = this.retained.get(key);
        if (!entry) return;
        this.retained.delete(key);
        this.used -= entry.cost;
        if (Date.now() - entry.checkedAt <= 30000) return entry;
    }

    retain(entry) {
        if (!this.enabled || !entry.done || !entry.complete || entry.validation || entry.error) return;
        this.take(entry);
        // Approximate decoded strings plus JS object overhead, including a
        // floor for empty windows and their coverage metadata.
        entry.cost = 1024 + 2*entry.characters + 160*entry.records;
        if (!(entry.cost <= this.bytes)) return;
        this.retained.set(address(entry), entry);
        this.used += entry.cost;
        while (this.used > this.bytes || this.retained.size > 128) {
            const oldest = this.retained.keys().next().value;
            this.used -= this.retained.get(oldest).cost;
            this.retained.delete(oldest);
        }
    }
}
