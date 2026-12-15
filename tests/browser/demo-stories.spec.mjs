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
            if (demo === 'dinausaurs') {
                expect(state.count).toBe(224);
                expect(state.query).toBe('');
                expect(state.filter || '').toBe('');
                expect(state.camera).toBe(chapter.museum ? 'Perspective' : 'Orthographic');
            } else if (chapter.names) expect(state.count).toBe(chapter.names.length);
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
    expect((await inspect(page)).count).toBe(224);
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
    expect(await inspect(page)).toMatchObject({story:'museum',camera:'Orthographic',view:'split',count:224});
});

test('Free dinosaur views share the camera and only deliberate filters survive a chapter change', async ({page}) => {
    await page.goto('/demos.html?demo=dinausaurs');
    const initial = await inspect(page);
    expect(initial).toMatchObject({count:224,camera:'Perspective',query:''});
    expect(initial.filter || '').toBe('');
    expect(new URL(initial.share).searchParams.get('museum')).toBe('1');
    await page.goto('/demos.html?demo=dinausaurs&museum=0');
    const scientific = await inspect(page);
    await page.goto(scientific.share);
    expect(await inspect(page)).toMatchObject({count:224,camera:'Orthographic'});
    const filter = 'expr: title IN ("Stegosaurus", "Tyrannosaurus")';
    const params = new URLSearchParams({demo:'dinausaurs',story:'museum',filter,search:'Stego',results:'highlight'});
    await page.goto('/demos.html?' + params);
    expect(await inspect(page)).toMatchObject({count:2,filter,query:'Stego'});
    await page.locator('.story-actions').getByRole('link',{name:'Next'}).click();
    const next = await inspect(page);
    expect(next).toMatchObject({story:'origins',count:2,filter,query:'Stego'});
    await page.goto(next.share);
    expect(await inspect(page)).toMatchObject({story:'origins',count:2,filter,query:'Stego'});
});

test('Monet paintings open offline, support keys and locate the correct record', async ({page}) => {
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.on('response', response => {
        if (response.request().isNavigationRequest()) return;
        if (response.status() >= 400 || new URL(response.url()).origin !== new URL(page.url()).origin)
            faults.push(response.url());
    });
    await page.goto('/demos.html?demo=monet&story=garden');
    expect((await inspect(page)).count).toBe(35);
    const works = page.locator('.monet-works button');
    await expect(works).toHaveCount(15);
    const viewer = page.getByRole('dialog');
    await page.getByRole('button',{name:/Enlarge The Japanese Footbridge/}).click();
    await expect(viewer).toContainText('1899');
    await expect(viewer).toContainText('Giverny');
    await expect(viewer).toContainText('National Gallery of Art');
    await expect(viewer.getByRole('link')).toHaveAttribute('href',/^https:\/\/www\.nga\.gov\/artworks\//);
    await page.keyboard.press('ArrowRight');
    await expect(viewer).toContainText('Houses of Parliament');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    for (let i = 0; i < 15; ++i) {
        const button = works.nth(i);
        await button.click();
        await expect(viewer).toBeVisible();
        await viewer.locator('img').evaluate(img => img.decode());
        await expect(viewer).toContainText('Age about');
        await expect(viewer).toContainText('Public domain');
        await expect(viewer.getByRole('link')).toBeVisible();
        await page.keyboard.press('Escape');
    }
    await page.setViewportSize({width:390,height:844});
    await works.first().click();
    await expect(viewer).toContainText('The Woman in the Green Dress');
    expect(await viewer.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await viewer.getByRole('button',{name:'Find on timeline'}).click();
    await expect(viewer).toBeHidden();
    await expect.poll(() => page.evaluate(async () => {
        const t = await (await import('/src/openbexi_demo.js')).demoReady;
        return t.ob_results.snapshot.entries.find(entry => entry.key === t.ob_results.selectedKey)?.record.data.title;
    })).toBe('Camille');
    await page.goto('/demos.html?demo=monet&search=Rouen&results=only');
    await inspect(page);
    await expect(works).toHaveCount(1);
    await expect(works.first()).toContainText('Rouen Cathedral');
    expect(faults).toEqual([]);
});
