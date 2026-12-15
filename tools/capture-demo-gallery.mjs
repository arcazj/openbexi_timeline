// Use a fresh, offline-only browser context for every public example.
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium, expect} from '@playwright/test';
import {createDemoServer, projectRoot} from './serve-demos.mjs';
import {feature, gallery} from './demo-gallery.mjs';

const manifest = new Set(JSON.parse(await fs.readFile(path.join(projectRoot,'release/public-files.json'),'utf8')));
const server = createDemoServer();
const browser = await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try {
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const card of [feature,...gallery]) {
        if (process.argv.length > 2 && !process.argv.slice(2).some(name => card.image.endsWith('/'+name+'.jpg'))) continue;
        const page = await browser.newPage({viewport:{width:1440,height:840},locale:'en-US',timezoneId:'UTC',
            reducedMotion:'reduce',colorScheme:'light',serviceWorkers:'block'});
        const errors = [];
        page.on('pageerror',error => errors.push(error.message));
        page.on('response',r => { if (r.status() >= 400) errors.push(r.status()+' '+r.url()); });
        await page.route('**/*',route => {
            const url = new URL(route.request().url());
            const file = url.pathname.slice(1);
            if (url.origin === origin && (manifest.has(file) || file.startsWith('node_modules/'))) return route.continue();
            errors.push('Unexpected gallery resource: '+file);
            return route.abort();
        });
        await page.goto(origin+'/'+card.href);
        if (card.demo) {
            await expect(page.locator('#demo-status')).toHaveAttribute('data-state','ready',{timeout:30000});
            await expect(page.locator('#demo-story')).toBeVisible();
            await expect.poll(() => page.evaluate(async () => {
                const t=await (await import('/src/openbexi_demo.js')).demoReady;
                return !t.ob_results.pending && !t.ob_results.resizeQueued && !t.ob_results.focusAnimation &&
                    t.ob_viewport.headerHeight===t.ob_timeline_header.offsetHeight &&
                    t.ob_results.snapshot.entries.length > 0;
            }),{timeout:30000}).toBe(true);
        } else await expect(page.getByRole('button',{name:'Add a launch'})).toBeEnabled();
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => document.fonts.ready);
        if (card.demo === 'monet') {
            await page.locator('.monet-works img').evaluateAll(images =>
                Promise.all(images.filter(img => img.getBoundingClientRect().right > 0 &&
                    img.getBoundingClientRect().left < innerWidth).map(img => img.decode())));
        }
        if (card.demo === 'dinausaurs') {
            await expect.poll(() => page.evaluate(async () => {
                const t = await (await import('/src/openbexi_demo.js')).demoReady;
                const scene = t.ob_scene[0];
                let models = 0;
                scene.traverse(object => { if (object.userData.recordVisualKind === 'model') models++; });
                return !scene.ob_filter_value && t.ob_results.snapshot.entries.length === 224 &&
                    (scene.ob_camera_type !== 'Perspective' || models > 0);
            }), {timeout:30000}).toBe(true);
        }
        const scope = card.demo ? page : page.frameLocator('iframe');
        await expect(scope.locator('canvas').first()).toBeVisible();
        if (card.demo) console.log(card.demo,await page.evaluate(async()=>{
            const t=await (await import('/src/openbexi_demo.js')).demoReady;
            return [t.ob_results.snapshot.entries.length,t.ob_results.controls.currentRange(),t.ob_scene[0].ob_camera_type];
        }));
        if (errors.length) throw new Error(errors.join('\n'));
        const file = path.join(projectRoot,card.image);
        await fs.mkdir(path.dirname(file),{recursive:true});
        await page.screenshot({path:file,type:'jpeg',quality:88,animations:'disabled'});
        console.log('Captured '+card.image);
        await page.close();
    }
} finally {
    await browser.close();
    server.close();
}
