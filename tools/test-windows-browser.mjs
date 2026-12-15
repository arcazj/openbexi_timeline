import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';

const base = process.env.OPENBEXI_INSTALL_TEST_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base || '')) throw new Error('A local installer test URL is required.');
const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
        const {pathname} = new URL(response.url());
        const type = response.headers()['content-type'] || '';
        if (response.status() >= 400) errors.push(`${response.status()} ${pathname}`);
        else if (response.request().resourceType() === 'script' && !/javascript|ecmascript/i.test(type))
            errors.push(`Unexpected script content type for ${pathname}: ${type}`);
    });
    page.on('requestfailed', request => {
        if (request.failure()?.errorText !== 'net::ERR_ABORTED')
            errors.push(`${request.failure()?.errorText} ${new URL(request.url()).pathname}`);
    });
    await page.goto(base + '/demos.html?demo=monet');
    try {
        await page.waitForFunction(async () => {
            const timeline = await (await import('/src/openbexi_demo.js')).demoReady;
            return timeline && !timeline.ob_results.pending && timeline.ob_scene[0].ob_renderer;
        }, null, {timeout: 60_000});
    } catch (error) {
        console.error('Installed demo did not load', [...new Set(errors)]);
        throw error;
    }
    assert.ok(await page.locator('canvas').count(), 'The installed app renders a timeline.');
    const websocket = await page.evaluate(base => new Promise((resolve, reject) => {
        const socket = new WebSocket(base.replace(/^http/, 'ws') + '/openbexi_timeline_ws/sessions');
        const timer = setTimeout(() => { socket.close(); reject(new Error('Installed WebSocket transport timed out.')); }, 5000);
        socket.onopen = () => socket.send(JSON.stringify({startDate: '2024-01-01T00:00:00Z', endDate: '2024-01-02T00:00:00Z'}));
        socket.onmessage = event => { clearTimeout(timer); socket.close(); resolve(JSON.parse(event.data)); };
        socket.onerror = () => { clearTimeout(timer); socket.close(); reject(new Error('Installed WebSocket transport failed.')); };
    }), base);
    assert.ok(Array.isArray(websocket.events), 'The installed WebSocket transport returns timeline records.');
    assert.deepEqual(errors, []);
    for (const resource of ['/api/v1/health', '/api/v1/datasets', '/openbexi_timeline_model.html']) {
        assert.equal((await page.request.get(base + resource)).status(), 200, resource);
    }
    console.log('Installed timeline rendered; API, examples and model editor are available.');
} finally { await browser.close(); }
