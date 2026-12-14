import {test,expect} from '@playwright/test';
import fs from 'node:fs/promises';
import {hbdsFixture,hbdsPublicConfiguration} from '../helpers/hbds-fixture.mjs';

// Sample the composited page, including the docked SVG and its clipping
// container. Reading just the WebGL buffer misses a half-width Overview.
async function checkCoverage(page,canvas,overview) {
    const plot=await canvas.boundingBox(),footer=await overview.boundingBox();
    const image=await page.screenshot({scale:'css'});
    const gaps=await page.evaluate(async({png,plot,footer})=>{
        const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],{type:'image/png'}));
        const buffer=document.createElement('canvas');
        buffer.width=bitmap.width;buffer.height=bitmap.height;
        const ctx=buffer.getContext('2d');
        ctx.drawImage(bitmap,0,0);
        bitmap.close();
        const gaps=[];
        for (const [band,y] of [['main',plot.y+plot.height*.32],['Overview',footer.y+footer.height*.6]]) {
            for (const fraction of [.02,.14,.28,.42,.58,.72,.86,.98]) {
                const x=Math.floor(plot.x+plot.width*fraction);
                // A grid line can cross the sample. Both test backgrounds are blue.
                const blue=[-3,0,3].some(dx=>{
                    const [r,g,b]=ctx.getImageData(x+dx,Math.floor(y),1,1).data;
                    return b>r+45 && g>r+25;
                });
                if(!blue)gaps.push({band,fraction});
            }
        }
        return gaps;
    },{png:image.toString('base64'),plot,footer});
    expect(gaps,'Both bands must stay painted across the viewport').toEqual([]);
    expect(footer.width).toBeCloseTo(plot.width,0);
}

for(const [target,profile] of [['main','smaller screen'],['main','missing size'],['Overview','echoed model width']])
test('First '+target+' drag into the past before data arrives, profile with '+profile,async({page,context})=>{
    // Use the public two-band template with easily distinguishable backgrounds.
    const model=JSON.parse(await fs.readFile('HBDS/templates/models/regular_timeline.json','utf8'));
    model.bands[0].color='#86c8f5';
    model.bands[1].color='#398ec5';
    const document=await hbdsFixture(),errors=[];
    for(const m of document.models)m.configuration=model;
    page.on('pageerror',err=>errors.push(err.message));
    await context.route('**/openbexi_timeline/config*',route=>{
        const id=new URL(route.request().url()).searchParams.get('namespaceId')||document.defaultNamespaceId;
        return route.fulfill({json:{...hbdsPublicConfiguration(document,'revision-1',id),data:'/openbexi_timeline/sessions'}});
    });
    let release,started=0;
    const gate=new Promise(resolve=>{release=resolve;});
    await context.route('**/openbexi_timeline/sessions**',async route=>{
        const p=new URL(route.request().url()).searchParams;
        const size=profile==='smaller screen'?{width:String(page.viewportSize().width/2),height:'650'}:
            profile==='echoed model width'?{width:p.get('width')}:{};
        if(p.has('ob_request'))return route.fulfill({json:{openbexi_timeline:[{name:model.params[0].name,user:'guest',...size,
            sortBy:'NONE',sources:[],filters:[{name:'ALL',current:'yes',filter_value:'',sortBy:'NONE'}]}]}});
        started++;
        await gate;
        const from=p.get('startDate'),to=p.get('endDate');
        await route.fulfill({json:{events:[{id:from,start:from,namespace:'EXAMPLE_ALPHA',searchMatch:false,data:{title:'New event'}}],
            timelineMatch:{version:1,navigationVersion:1,searchMode:'text',query:'',hasCondition:false,
                progressive:true,revision:'one',complete:true,domain:{from,to}}}});
    });
    await page.goto('/openbexi_timeline.html');
    const frame=page.frameLocator('iframe:visible').first();
    const canvas=frame.locator('canvas').first(),overview=frame.locator('.ob_docked_overview');
    await expect(canvas).toBeVisible();
    await expect.poll(()=>started).toBeGreaterThan(0);
    const box=await canvas.boundingBox(),footer=await overview.boundingBox();
    const y=target==='main'?box.y+box.height*.32:footer.y+footer.height*.6;
    const move=(x,steps=1)=>page.mouse.move(box.x+box.width*x,y,{steps});
    try {
        await move(.18);await page.mouse.down();await move(.73,6);
        await checkCoverage(page,canvas,overview);
        const state=await canvas.evaluate(()=>{
            const t=window.openbexiTimeline,s=t.ob_scene[0];
            return {width:s.width,running:t.ob_loader.running,shift:s.getObjectByName(s.bands[0].name).position.x};
        });
        expect(state.running).toBe(true);
        expect(state.width).toBe(box.width);
        expect(state.shift).toBeGreaterThan(box.width*.45);
        await page.mouse.up();
        await checkCoverage(page,canvas,overview);
    } finally {release();}
    await expect.poll(()=>canvas.evaluate(()=>{
        const t=window.openbexiTimeline;
        return !t.ob_loader.running && !t.ob_results.pending && t.ob_results.snapshot.counts.eligible.events>0;
    })).toBe(true);
    await checkCoverage(page,canvas,overview);
    expect(errors).toEqual([]);
});
