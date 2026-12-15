// Only the public collection supplies artwork. Never request an image URL from a live record.
const painting = record => record.data?.artwork && /^icon\/monet\/[a-z]+\.jpg$/.test(record.data.image);
const year = date => new Date(date).getUTCFullYear();
const dates = record => year(record.start) + (record.end ? '–' + year(record.end) : '');

function thumbnail(record, open) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'monet-print';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-label', 'Enlarge ' + record.data.artwork + ', ' + dates(record));
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = new URL('../' + record.data.image.replace('.jpg', '-thumb.jpg'), import.meta.url);
    const label = document.createElement('span');
    label.textContent = record.data.title;
    const date = document.createElement('strong');
    date.textContent = dates(record);
    button.append(image, date, label);
    button.addEventListener('click', () => open(record));
    return button;
}

export function installMonetGallery(timeline, workspace) {
    const strip = document.createElement('section');
    strip.id = 'monet-gallery';
    strip.setAttribute('aria-label', 'Claude Monet paintings by year');
    strip.innerHTML = `
        <button type="button" aria-label="Earlier paintings">‹</button>
        <div class="monet-works"></div>
        <button type="button" aria-label="Later paintings">›</button>`;
    const works = strip.querySelector('.monet-works');
    const [back, forward] = strip.querySelectorAll('button');
    const dialog = document.createElement('dialog');
    dialog.className = 'monet-viewer';
    dialog.setAttribute('aria-labelledby', 'monet-title');
    dialog.innerHTML = `
        <article>
            <img alt="">
            <div>
                <button type="button" class="monet-close" aria-label="Close painting" autofocus>×</button>
                <p class="monet-count"></p>
                <h2 id="monet-title"></h2>
                <strong></strong>
                <p class="monet-context"></p>
                <p class="monet-credit"></p>
                <a target="_blank" rel="noopener noreferrer"></a>
                <footer>
                    <button type="button" aria-label="Previous painting">←</button>
                    <button type="button">Find on timeline</button>
                    <button type="button" aria-label="Next painting">→</button>
                </footer>
            </div>
        </article>`;
    document.body.append(dialog);
    workspace.before(strip);
    const image = dialog.querySelector('img');
    const [close, previous, locate, next] = dialog.querySelectorAll('button');
    let records = [], current, lastAnchor;
    function open(record) {
        const index = records.indexOf(record);
        if (index < 0) return;
        current = record;
        const {data} = record;
        image.src = new URL('../' + data.image, import.meta.url);
        image.alt = data.artwork + ' by Claude Monet';
        dialog.querySelector('.monet-count').textContent = 'Claude Monet  /  ' + (index + 1) + ' of ' + records.length;
        dialog.querySelector('h2').textContent = data.artwork;
        const age = year(record.start) - 1840;
        const ages = age + (record.end ? '–' + (year(record.end) - 1840) : '');
        dialog.querySelector('strong').textContent = dates(record) + ' · Age about ' + ages + ' · ' + data.location;
        dialog.querySelector('.monet-context').textContent = data.description;
        dialog.querySelector('.monet-credit').textContent = data.collection + ' · Public domain';
        const link = dialog.querySelector('a');
        link.hidden = !/^https:\/\/(?:www\.nga\.gov\/artworks\/|commons\.wikimedia\.org\/wiki\/File:)/.test(data.link);
        if (!link.hidden) {
            link.href = data.link;
            link.textContent = data.link.includes('commons.wikimedia.org') ? 'Source on Wikimedia Commons ↗' : 'National Gallery of Art record ↗';
        }
        previous.disabled = index === 0;
        next.disabled = index === records.length - 1;
        if (!dialog.open) dialog.showModal();
        dialog.scrollTop = 0;
    }
    previous.onclick = () => open(records[records.indexOf(current) - 1]);
    next.onclick = () => open(records[records.indexOf(current) + 1]);
    close.onclick = () => dialog.close();
    locate.onclick = () => {
        dialog.close();
        if (timeline.ob_views.mode === 'table') timeline.ob_views.setMode('split');
        timeline.ob_results.focusRecord(current);
    };
    dialog.addEventListener('keydown', event => {
        if (event.key === 'ArrowLeft') previous.click();
        if (event.key === 'ArrowRight') next.click();
        event.stopPropagation();
    });
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    const controls = () => {
        back.disabled = works.scrollLeft < 1;
        forward.disabled = works.scrollLeft + works.clientWidth >= works.scrollWidth - 1;
    };
    works.addEventListener('scroll', controls, {passive:true});
    if (window.ResizeObserver) new ResizeObserver(controls).observe(works);
    back.onclick = () => works.scrollBy({left:-works.clientWidth * .8});
    forward.onclick = () => works.scrollBy({left:works.clientWidth * .8});

    const find = record => records.find(item => item.data.image === record.data?.image);
    timeline.demoContext.decorateDescriptor = (details, record) => {
        const item = find(record);
        if (item) details.append(thumbnail(item, open));
    };
    function sync() {
        const results = timeline.ob_results;
        const snapshot = results.snapshot;
        const only = snapshot.hasCondition && results.state.mode === 'only';
        const entries = snapshot.entries.filter(entry => painting(entry.record) &&
            (!only || snapshot.matchingKeys.includes(entry.key))).sort((a,b) => Date.parse(a.record.start) - Date.parse(b.record.start));
        const items = entries.map(entry => entry.record);
        if (items.length !== records.length || items.some((record, i) => record.data.image !== records[i].data.image)) {
            records = items;
            works.replaceChildren(...items.map(record => thumbnail(record, open)));
            lastAnchor = undefined;
        }
        strip.hidden = !records.length;
        if (strip.hidden) return;
        const range = results.controls.currentRange();
        const selected = entries.findIndex(entry => entry.key === results.selectedKey);
        const first = entries.findIndex(entry => Date.parse(entry.record.end || entry.record.start) >= range.from);
        const anchor = selected >= 0 ? selected : first >= 0 ? first : records.length - 1;
        for (const [index, button] of Array.from(works.children).entries()) {
            button.setAttribute('aria-pressed', String(index === selected));
        }
        if (anchor !== lastAnchor) {
            lastAnchor = anchor;
            works.children[anchor].scrollIntoView?.({block:'nearest', inline:'start'});
        }
        controls();
    }
    timeline.ob_timeline_panel.addEventListener('timeline-rendered', sync);
    sync();
}
