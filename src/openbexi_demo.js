import {OB_TIMELINE} from './openbexi_timeline.js';
import {applyTimelineShareState, captureTimelineViewState} from './openbexi_timeline_share.js';
import {validateDemoCatalog} from './openbexi_timeline_model_validation.js';
import {timelineValueToTime} from './openbexi_timeline_data_parser.js';
import {installMonetGallery} from './openbexi_monet_gallery.js';
import {chapterURL, stories} from './openbexi_demo_stories.js';

function showChapter(workspace, demo, chapters, chapter, timeline) {
    // Preserve deliberate searches and filters, but let the next chapter set its own dates.
    const destination = item => {
        const url = new URL(chapterURL(demo.id, item), location.href);
        if (demo.id === 'dinausaurs') {
            const state = captureTimelineViewState(timeline);
            const keys = [];
            if (state.filter) keys.push('filter', 'filterName');
            if (state.search) keys.push('search', 'searchMode', 'results', 'highlight');
            if (state.view !== 'timeline') keys.push('view');
            for (const key of keys) url.searchParams.set(key, state[key]);
            const museum = timeline.ob_scene[0].ob_camera_type === 'Perspective';
            if (new URLSearchParams(location.search).has('museum') || museum !== chapter.museum)
                url.searchParams.set('museum', museum ? '1' : '0');
        }
        return url.href;
    };
    const index = chapters.indexOf(chapter);
    const guide = document.createElement('nav');
    guide.id = 'demo-story';
    guide.setAttribute('aria-label', demo.title + ' guided tour');
    guide.innerHTML = `
        <div class="story-heading">
            <label for="story-chapter"></label>
            <select id="story-chapter" aria-label="Choose chapter"></select>
        </div>
        <p></p>
        <div class="story-actions"></div>`;
    guide.querySelector('label').textContent = demo.title + '   /   ' + (index + 1) + ' of ' + chapters.length;
    const choice = guide.querySelector('select');
    for (const item of chapters) {
        const option = document.createElement('option');
        option.textContent = item.title;
        option.value = chapterURL(demo.id, item);
        option.selected = item === chapter;
        choice.append(option);
    }
    choice.onchange = () => location.assign(destination(chapters[choice.selectedIndex]));
    const copy = guide.querySelector('p');
    copy.textContent = chapter.text;
    if (chapter.source) {
        const link = document.createElement('a');
        link.textContent = 'Source';
        link.href = chapter.source;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        copy.append(' ', link);
    }
    const link = (label, item) => {
        const a = document.createElement('a');
        a.href = chapterURL(demo.id, item);
        a.addEventListener('click', () => { a.href = destination(item); });
        a.textContent = label;
        guide.querySelector('.story-actions').append(a);
    };
    link('Explore freely');
    if (index) link('Previous', chapters[index - 1]);
    const next = chapters[index + 1];
    link(next ? 'Next →' : 'Start again', next || chapters[0]);
    workspace.before(guide);
    document.title = chapter.title + ' · ' + document.title;
}

function chapterState(chapter, axis, query) {
    const [start, end] = chapter.range.map(value => timelineValueToTime(value, axis));
    const iso = ms => new Date(ms).toISOString();
    const state = new URLSearchParams({from:iso(start), to:iso(end), time:iso((start + end) / 2)});
    if (chapter.filter) {
        state.set('filter', chapter.filter);
        state.set('filterName', chapter.title);
    }
    if (chapter.search) {
        state.set('search', chapter.search);
        state.set('searchMode', 'text');
        state.set('results', 'only');
    }
    if (chapter.group) state.set('group', chapter.group);
    if (chapter.view) state.set('view', chapter.view);
    // An explicitly shared view takes precedence over the chapter's starting view.
    for (const [key, value] of query) state.set(key, value);
    return state;
}

export function getDemoLayout(workspace, toolbar) {
    const width = workspace.clientWidth || document.documentElement.clientWidth || window.innerWidth;
    const height = workspace.clientHeight || window.innerHeight;
    return {width:Math.max(1,width), height:Math.max(1,height), top:0, left:0, toolbarHeight:toolbar?.offsetHeight || 108};
}

function installDemoLayout(timeline, workspace) {
    document.getElementById('demo-timeline-slot').appendChild(timeline.ob_timeline_panel);
    document.getElementById('demo-side-slot').appendChild(timeline.ob_timeline_right_panel);
    timeline.ob_timeline_right_panel.setAttribute('role','region');
    timeline.ob_timeline_right_panel.setAttribute('aria-label','Timeline details and settings');
    timeline.ob_timeline_right_panel.tabIndex=0;
    timeline.ob_viewport.schedule();
}
export async function startDemoPage() {
    const status = document.getElementById('demo-status');
    const workspace = document.getElementById('demo-workspace');
    const catalogURL = new URL('../demos/catalog.json', import.meta.url);
    const response = await fetch(catalogURL);
    if (!response.ok) throw new Error('Unable to load the demo catalog (' + response.status + ').');
    const catalog = validateDemoCatalog(await response.json(), {label: 'demos/catalog.json'});
    const root = new URL(catalog.basePath, catalogURL);
    const query = new URLSearchParams(location.search);
    const id = query.get('demo') || catalog.demos[0]?.id;
    const demo = catalog.demos.find(entry => entry.id === id);
    if (!demo) throw new Error('Unknown demo. Open a live demo from the README.');
    document.title = demo.title + ' — OpenBEXI Timeline';
    const chapters = stories[id] || [];
    const chapter = chapters.find(item => item.id === query.get('story'));
    workspace.setAttribute('aria-label', demo.title + ' live timeline demo');
    status.textContent = 'Loading ' + demo.title + '…';
    const timeline = new OB_TIMELINE();
    if (chapter) showChapter(workspace, demo, chapters, chapter, timeline);
    timeline.layoutHost = workspace;
    timeline.demoContext = {id: demo.id, title: demo.title, catalog, rootURL: root.href,
        datasetURL: new URL(demo.dataset, root).href, modelURL: new URL(demo.model, root).href};
    await timeline.loadModel(new URL(demo.model, root).href,
        {dataset: new URL(demo.dataset, root).href});
    if (chapter) timeline.demoContext.story = chapter.id;
    if (id === 'dinausaurs' && chapter) timeline.demoContext.highlights = new Set(chapter.names);
    applyTimelineShareState(timeline, chapter ? chapterState(chapter, timeline.modelDocument.dataSource?.time, query) : query);
    const museum = ['0','1'].includes(query.get('museum')) ? query.get('museum') === '1' : chapter?.museum ?? true;
    if (id === 'dinausaurs' && museum) timeline.ob_perspective.setMode(true);
    const updateStatus = () => {
        const sessions = timeline.ob_scene[0].sessions;
        const events = (sessions.densityRecords || sessions.events).filter(event => !event.zone);
        status.textContent = events.length + ' records · ' + (timeline.params[0].timeZoneLabel || 'UTC');
        status.dataset.state = 'ready';
    };
    timeline.ob_timeline_panel.addEventListener('timeline-rendered', updateStatus);
    if (id === 'monet') installMonetGallery(timeline, workspace);
    installDemoLayout(timeline, workspace);
    updateStatus();
    return timeline;
}

export const demoReady = startDemoPage();
demoReady.catch(error => {
    const status = document.getElementById('demo-status');
    status.dataset.error = 'true';
    status.dataset.state = 'error';
    status.textContent = error.message;
    console.error(error);
});
