import {test, expect} from '@playwright/test';
import {stories, chapterURL} from '../../src/openbexi_demo_stories.js';

async function inspect(page) {
    await expect(page.locator('#demo-status')).toHaveAttribute('data-state','ready');
    await expect.poll(() => page.evaluate(async () => {
        const t = await (await import('/src/openbexi_demo.js')).demoReady;
        return !t.ob_results.pending && !t.ob_results.resizeQueued && t.ob_viewport.headerHeight === t.ob_timeline_header.offsetHeight;
    })).toBe(true);
    return page.evaluate(async () => {
        const t = await (await import('/src/openbexi_demo.js')).demoReady;
        const {buildTimelineShareURL} = await import('/src/openbexi_timeline_share.js');
        const r = t.ob_results.controls.currentRange();
        const entries = t.ob_results.snapshot.entries;
        return {story:t.demoContext.story, share:buildTimelineShareURL(t), count:entries.length,
            range:[r.from,r.to], camera:t.ob_scene[0].ob_camera_type, view:t.ob_views.mode,
            filter:t.ob_scene[0].ob_filter_value, query:t.ob_results.state.query,
            width:document.documentElement.scrollWidth, height:t.layoutHost.clientHeight};
    });
}

for (const [demo, chapters] of Object.entries(stories)) {
    test('Guided chapters for ' + demo, async ({page}) => {
        test.setTimeout(180000);
        const errors = [];
        page.on('pageerror',error => errors.push(error.message));
        for (const chapter of chapters) {
            await page.goto('/' + chapterURL(demo,chapter));
            const state = await inspect(page);
            expect(state.story).toBe(chapter.id);
            expect(new URL(state.share).searchParams.get('story')).toBe(chapter.id);
            expect(state.count).toBeGreaterThan(0);
            expect(state.width).toBeLessThanOrEqual(page.viewportSize().width);
            expect(state.height).toBeGreaterThan(260);
            expect(state.view).toBe(chapter.view || 'timeline');
            if (chapter.museum) expect(state.camera).toBe('Perspective');
            if (chapter.filter) expect(state.filter).toBe(chapter.filter);
            if (chapter.search) expect(state.query).toBe(chapter.search);
            if (chapter.names) expect(state.count).toBe(chapter.names.length);
            expect(state.range[1]).toBeGreaterThan(state.range[0]);
            await expect(page.locator('#story-chapter option:checked')).toHaveText(chapter.title);
        }
        expect(errors).toEqual([]);
    });
}

test('Tour navigation and free exploration work on a phone', async ({page}) => {
    await page.setViewportSize({width:390,height:844});
    await page.goto('/demos.html?demo=dinausaurs&story=museum');
    const state = await inspect(page);
    expect(state.width).toBe(390);
    await page.locator('.story-actions').getByRole('link',{name:'Next'}).click();
    expect((await inspect(page)).story).toBe('origins');
    await page.locator('#story-chapter').selectOption({label:'The last days'});
    await expect(page).toHaveURL(/story=extinction/);
    expect((await inspect(page)).count).toBe(5);
    await page.getByRole('link',{name:'Explore freely'}).click();
    expect((await inspect(page)).count).toBe(224);
    await expect(page.locator('#demo-story')).toHaveCount(0);
});

test('Unknown chapters stay in free mode and explicit view settings win', async ({page}) => {
    await page.goto('/demos.html?demo=monet&story=unknown');
    await expect(page.locator('#demo-status')).toHaveAttribute('data-state','ready');
    await expect(page.locator('#demo-story')).toHaveCount(0);
    await page.goto('/demos.html?demo=dinausaurs&story=museum&museum=0&view=split');
    const state = await inspect(page);
    expect(state.camera).toBe('Orthographic');
    expect(state.view).toBe('split');
    await page.goto(state.share);
    expect(await inspect(page)).toMatchObject({story:'museum',camera:'Orthographic',view:'split',count:4});
});
