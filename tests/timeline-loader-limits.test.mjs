import test from 'node:test';
import assert from 'node:assert/strict';
import {createTimelineHarness} from './helpers/timeline-dom.mjs';

const instant='2026-10-02T12:00:00.000Z';
const event=id=>({id,start:instant,data:{title:'Record '+id}});

async function adaptive(run, options={}) {
    const h=await createTimelineHarness();
    const {TimelineLoader}=await h.importModule('src/openbexi_timeline_loader.js');
    const origin=Date.parse(instant), span=60000, requests=[], accepted=[];
    const range=cell=>({from:origin+cell*span,to:origin+(cell+1)*span});
    const r={state:{query:'',searchMode:'text'},visibleRanges:new Map(),ranges:new Map(),overviewRanges:new Map(),
        captureRanges(){},updateUI(){},explorer:{sourceChanged(){},schedule(){}},
        acceptRemote(data,metadata){accepted.push(data);this.remoteMetadata=metadata;this.complete=metadata.complete;},
        fail(error){throw error;}};
    const t={name:'DEMO',params:[{prefetch:options}],ob_results:r,ob_visible_view:true,
        ob_scene:[{bands:[{name:'main'},{name:'overview_test'}],getObjectByName(){return {};}}],
        ob_connected(){},ob_not_connected(){}};
    const loader=t.ob_loader=new TimelineLoader(t);
    const go=(cell,refresh=false)=>{
        r.visibleRanges.set('main',range(cell));
        return loader.load('http://localhost/sessions',{refresh});
    };
    const state={loader,r,t,requests,accepted,range,go,peak:0,pending:0};
    h.window.fetch=async (address,options)=>{
        const url=new URL(address),p=url.searchParams;
        if (p.has('cancel')) return new Response('{}');
        const from=Date.parse(p.get('startDate')),to=Date.parse(p.get('endDate'));
        const cell=(from-origin)/span;
        const request={cell,summary:p.get('overview')==='1',query:p.get('search'),signal:options.signal,from,to};
        requests.push(request);
        state.peak=Math.max(state.peak,++state.pending);
        try {
            const item={id:'cell'+cell,sourceRecordKey:'source-'+cell,namespace:'DEMO',searchMatch:!!request.query,
                start:new Date((from+to)/2).toISOString(),data:{title:'activity '+cell}};
            const response={events:[item],timelineMatch:{version:1,navigationVersion:1,overview:request.summary,
                revision:'one',query:request.query,searchMode:'text',hasCondition:!!request.query,progressive:true,
                complete:true,nextCursor:null,domain:{from:new Date(from).toISOString(),to:new Date(to).toISOString()}}};
            await state.intercept?.(request,response);
            return new Response(JSON.stringify(response),{headers:{'X-Timeline-Revision':'one'}});
        } finally {state.pending--;}
    };
    try {await run(state);}
    finally {loader.cancel();h.close();}
}

test('Adaptive loading warms both directions, bounds concurrency and isolates overview summaries',async()=>{
    await adaptive(async state=>{
        const {loader,r,go,requests,accepted}=state;
        await go(0);
        assert.equal(requests[0].cell,0);
        assert.ok(state.peak>1 && state.peak<=3);
        assert.deepEqual(requests.filter(q=>!q.summary).map(q=>q.cell).sort((a,b)=>a-b),[-3,-2,-1,0,1,2,3]);
        assert.equal(new Set(requests.map(q=>q.cell)).size,requests.length);
        assert.ok(requests.some(q=>q.summary && q.cell<=-6) && requests.some(q=>q.summary && q.cell>=6));
        const projected=accepted.at(-1).events;
        assert.equal(projected.length,7);
        assert.equal(r.remoteMetadata.coverage.length,7);
        assert.equal(r.complete,true);
        r.projection={densityRecords:[]};
        assert.equal(loader.overviewRecords().length,requests.filter(q=>q.summary).length);
        const before=requests.length;
        r.overviewRanges.set('overview_test',{from:0,to:60000*24,manual:true});
        await go(0);
        assert.ok(requests.length>before);
        assert.ok(requests.slice(before).every(q=>q.summary));
        assert.ok(requests.some(q=>q.cell>=12));
        assert.equal(accepted.at(-1).events.length,7);
    });
});

test('Adaptive cache serves a long pan and reversal, separates queries and refreshes revisions',async()=>{
    await adaptive(async({loader,r,t,go,requests,accepted})=>{
        t.ob_visible_view=false;
        await go(0);
        for (let i=1;i<=30;i++) {
            const before=requests.length;
            await go(i);
            assert.ok(!requests.slice(before).some(q=>q.cell===i),'visible range was already cached');
            assert.ok(accepted.at(-1).events.some(item=>item.id==='cell'+i));
            assert.ok(loader.navigation.used<=loader.navigation.bytes);
        }
        const before=requests.length;
        await go(29);
        assert.equal(requests.length,before);
        assert.deepEqual(Array.from(accepted.at(-1).events,e=>e.id),Array.from({length:7},(_,i)=>'cell'+(26+i)));
        r.state.query='new';
        await go(29);
        assert.equal(loader.navigation.retained.size,0);
        assert.ok(accepted.at(-1).events.every(e=>e.searchMatch));
        const filtered=requests.length;
        await go(29,true);
        assert.equal(requests.length-filtered,7);
        assert.ok(requests.slice(before).every(q=>q.query==='new'));
    },{maximum:3,bytes:10000});
});

test('Indexed time bounds skip empty neighbors and refresh discovers new records beyond the old edge',async()=>{
    await adaptive(async state=>{
        const {range,requests,go,accepted}=state;
        const stamp=range(0).from+30000;
        state.intercept=(q,data)=>{data.timelineMatch.indexedRange=[stamp,stamp];};
        await go(0);
        assert.equal(requests.length,1);
        assert.equal(accepted.at(-1).events.length,1);
        state.intercept=(q,data)=>{data.timelineMatch.indexedRange=[stamp,range(1).to];};
        await go(0,true);
        assert.deepEqual(requests.slice(1).map(q=>q.cell).sort(),[0,1,2]);
        assert.equal(accepted.at(-1).events.length,3);
    });
});

test('A failed speculative page does not interrupt visible data and is retried on navigation',async()=>{
    await adaptive(async state=>{
        const {loader,go,accepted}=state;
        state.intercept=q=>{if (q.cell===-1) throw new Error('Unavailable neighbor');};
        await go(0);
        assert.ok(accepted.at(-1).events.some(e=>e.id==='cell0'));
        assert.equal(loader.cache.find(item=>item.from===state.range(-1).from).paused,true);
        state.intercept=null;
        await go(-1);
        assert.ok(accepted.at(-1).events.some(e=>e.id==='cell-1'));
        assert.equal(loader.cache.find(item=>item.from===state.range(-1).from).complete,true);
    });
});

test('A jump into an empty archive interval clears the previous projection and reports complete coverage',async()=>{
    await adaptive(async state=>{
        const {go,r,accepted}=state;
        await go(0);
        state.intercept=(q,data)=>{data.events=[];};
        await go(25);
        assert.equal(accepted.at(-1).events.length,0);
        assert.equal(r.remoteMetadata.complete,true);
    });
});

test('A reversal aborts obsolete in-flight reads and keeps only the destination range',async()=>{
    await adaptive(async state=>{
        const {loader,r,go,requests,accepted}=state;
        let started;
        const waiting=new Promise(resolve=>{started=resolve;});
        state.intercept=async q=>{
            if (q.cell>=0) return;
            started();
            await new Promise(resolve=>q.signal.addEventListener('abort',resolve,{once:true}));
        };
        const first=go(0);
        await waiting;
        await go(20);
        await first;
        assert.ok(requests.some(q=>q.cell<0 && q.signal.aborted));
        assert.equal(loader.running,false);
        assert.equal(r.complete,true);
        assert.deepEqual(Array.from(accepted.at(-1).events,e=>e.id),Array.from({length:7},(_,i)=>'cell'+(17+i)));
        assert.equal(new Set(requests.map(q=>q.from)).size,requests.length);
    });
});

test('Predicted lead increases with velocity and request cost, reverses, and resets at a new zoom',async()=>{
    await adaptive(async({loader,range})=>{
        const nav=loader.navigation;
        nav.sample(range(0),0,50,10);
        nav.sample(range(.2),20,50,10);
        assert.equal(nav.ahead,3);
        nav.sample(range(.6),40,400,60);
        assert.equal(nav.ahead,8);
        assert.equal(nav.direction,1);
        nav.sample(range(-.4),60,400,60);
        assert.equal(nav.direction,-1);
        assert.equal(nav.ahead,8);
        nav.sample({from:0,to:600000},80,400,60);
        assert.equal(nav.ahead,3);
    });
});

test('Cancelled requests returning late cannot repopulate a different query or supply its overview',async()=>{
    await adaptive(async state=>{
        const {r,go,requests,loader,accepted}=state;
        let release,started;
        const paused=new Promise(resolve=>{release=resolve;});
        const waiting=new Promise(resolve=>{started=resolve;});
        state.intercept=async q=>{if (q.cell!==0 && !q.query) {started();await paused;}};
        const old=go(0);
        await waiting;
        r.state.query='changed';
        await go(0);
        assert.ok(requests.some(q=>q.signal.aborted));
        release();
        await old;
        assert.ok(accepted.at(-1).events.every(e=>e.searchMatch));
        assert.ok(loader.background.every(item=>item.metadata.query==='changed'));
        assert.equal(loader.navigation.retained.size,0);
    });
});

// Exercise the real progressive loader without constructing thousands of GPU
// objects. Each boundary is independent and retains the last accepted batch.
async function loadBatches(makeBatches,{scanNeighbors=false,scanWork={},busyResponses=0,failPage=null,retryAfterError=false}={}) {
    const h=await createTimelineHarness();
    const {TimelineLoader}=await h.importModule('src/openbexi_timeline_loader.js');
    const range={from:Date.parse('2026-10-02T00:00:00Z'),to:Date.parse('2026-10-03T00:00:00Z')};
    const requests=[],accepted=[];
    const r={state:{query:'',searchMode:'text'},visibleRanges:new Map([['main',range]]),ranges:new Map(),
        captureRanges(){},updateUI(){},explorer:{sourceChanged(){},schedule(){}},
        acceptRemote(data,metadata){accepted.push(data);this.remoteMetadata=metadata;this.complete=metadata.complete;},
        fail(error){if(failPage!==null)this.error=error.message;else throw error;}};
    const t={ob_results:r,ob_scene:[{bands:[{name:'main'}],getObjectByName(){return {};}}],
        ob_connected(){},ob_not_connected(){}};
    const loader=new TimelineLoader(t),batches=makeBatches(loader.limits);
    let failed=false;
    h.window.fetch=async address=>{
        const url=new URL(address);requests.push(url);
        if(url.searchParams.has('cancel'))return new Response('{}');
        const visible=Date.parse(url.searchParams.get('startDate'))===range.from;
        const index=Number(url.searchParams.get('cursor') || 0);
        if(visible && index===failPage && !failed) {
            failed=true;
            return new Response(JSON.stringify({error:'Regular expression exceeded its processing limit; simplify it.'}),{status:400});
        }
        if(visible && index===1 && busyResponses>0) {
            busyResponses--;
            return new Response(JSON.stringify({events:[],timelineMatch:{
                query:'',searchMode:'text',progressive:true,complete:false,nextCursor:'1',reason:'index_busy',retryAfterMs:1}}));
        }
        const events=visible?(batches[index] || []):[];
        const nextCursor=(visible || scanNeighbors) && index<batches.length-1?String(index+1):null;
        return new Response(JSON.stringify({events,timelineMatch:{version:1,query:'',searchMode:'text',
            progressive:true,complete:!nextCursor,nextCursor,...scanWork,domain:{from:new Date(range.from).toISOString(),to:new Date(range.to).toISOString()}}}),
            {headers:{'Content-Type':'application/json'}});
    };
    try {
        await loader.load('http://localhost/sessions');
        const failedCoverage=r.remoteMetadata?.coverage?.map(entry=>({...entry}));
        const error=r.error;
        if(retryAfterError)await loader.load('http://localhost/sessions');
        return {loader,r,requests,accepted,failedCoverage,error};
    }
    finally {loader.cancel();h.close();}
}

test('Failed intervals show error, retain records, and return to complete after Retry',async()=>{
    const {r,accepted,failedCoverage,error}=await loadBatches(()=>[[event('retained')],[event('next')]],
        {failPage:1,retryAfterError:true});
    assert.match(error,/HTTP 400/);
    assert.equal(failedCoverage.find(entry=>entry.from===Date.parse('2026-10-02T00:00:00Z')).state,'error');
    assert.ok(accepted.every(data=>data.events.some(record=>record.id==='retained')));
    assert.deepEqual(Array.from(accepted.at(-1).events,item=>item.id),['retained','next']);
    assert.equal(r.error,'');
    assert.ok(r.remoteMetadata.coverage.every(entry=>entry.state==='complete'));
});

test('A busy index retries the same cursor while retaining accepted records',async()=>{
    const {accepted,requests}=await loadBatches(()=>[[event('retained')],[event('next')]],{busyResponses:2});
    const reads=requests.filter(url=>!url.searchParams.has('cancel'));
    assert.equal(reads.filter(url=>url.searchParams.get('cursor')==='1').length,3);
    assert.deepEqual(Array.from(accepted.at(-1).events,item=>item.id),['retained','next']);
    const first=accepted.findIndex(data=>data.events.some(item=>item.id==='retained'));
    assert.ok(accepted.slice(first).every(data=>data.events.some(item=>item.id==='retained')));
});

test('Default record budget stops at 15,000 and rejects only the excess batch',async()=>{
    const {r,accepted,requests}=await loadBatches(()=>[
        Array.from({length:7501},(_,i)=>event(i)),Array.from({length:7499},(_,i)=>event(7501+i)),
        [event('overflow')],[event('unread')]
    ]);
    assert.ok(accepted.some(data=>data.events.length===7501));
    assert.equal(accepted.at(-1).events.length,15000);
    assert.equal(r.remoteMetadata.loadLimited,true);
    assert.ok(requests.some(url=>url.searchParams.get('cancel')==='1' && url.searchParams.get('cursor')==='3'));
    assert.ok(!accepted.at(-1).events.some(record=>record.id==='overflow'));
});

test('Default character budget retains accepted payloads and stops above 8 Mi characters',async()=>{
    const {r,accepted}=await loadBatches(()=>[
        [{...event('large'),data:{title:'Large record',description:'x'.repeat(5*1024*1024)}}],
        [{...event('excess'),data:{title:'Excess record',description:'y'.repeat(4*1024*1024)}}],[]
    ]);
    assert.equal(accepted.at(-1).events[0].id,'large');
    assert.equal(accepted.at(-1).events.length,1);
    assert.equal(r.remoteMetadata.loadLimited,true);
});

test('Default nested budget retains accepted activities and stops above 50,000 records',async()=>{
    const {r,accepted}=await loadBatches(()=>[
        [{...event('session'),activities:Array.from({length:25001},(_,i)=>event(i))}],
        [{...event('session'),activities:Array.from({length:24999},(_,i)=>event(25001+i))}],[]
    ]);
    assert.equal(accepted.at(-1).events[0].activities.length,25001);
    assert.equal(r.remoteMetadata.loadLimited,true);
});

test('Providers without scan-work counters retain the 32 visible and four neighbor page guards',async()=>{
    const {r,requests}=await loadBatches(()=>Array.from({length:34},()=>[]),{scanNeighbors:true});
    const reads=requests.filter(url=>!url.searchParams.has('cancel'));
    assert.equal(reads.filter(url=>['initial','visible'].includes(url.searchParams.get('purpose'))).length,32);
    for(const purpose of ['past-prefetch','future-prefetch'])
        assert.equal(reads.filter(url=>url.searchParams.get('purpose')===purpose).length,4);
    assert.equal(r.remoteMetadata.loadLimited,true);
    assert.ok(requests.some(url=>url.searchParams.get('cursor')==='31' && !url.searchParams.has('cancel')));
    assert.ok(!requests.some(url=>url.searchParams.get('cursor')==='32' && !url.searchParams.has('cancel')));
});

test('File scans still stop at the finite scan-page guard and release all unfinished cursors',async()=>{
    const {r,requests,accepted}=await loadBatches(limits=>{
        limits.scanPages=6;
        return [[event('retained')],...Array.from({length:7},()=>[])];
    },{scanNeighbors:true,scanWork:{recordsExamined:256,charactersRead:512*1024}});
    const reads=requests.filter(url=>!url.searchParams.has('cancel'));
    assert.equal(reads.length,18);
    assert.equal(accepted.at(-1).events[0].id,'retained');
    assert.equal(r.remoteMetadata.loadLimited,true);
    assert.ok(r.remoteMetadata.warnings.some(warning=>warning.startsWith('Visible scan limit')));
    assert.equal(requests.filter(url=>url.searchParams.has('cancel')).length,3);
    assert.ok(!reads.some(url=>url.searchParams.get('cursor')==='6'));
});

test('Scan-work counters do not bypass the retained-data budget',async()=>{
    const {r,accepted}=await loadBatches(limits=>{
        limits.records=1;
        return [[event('retained')],[event('excess')],[]];
    },{scanWork:{recordsExamined:256,charactersRead:512*1024}});
    assert.equal(accepted.at(-1).events.length,1);
    assert.equal(accepted.at(-1).events[0].id,'retained');
    assert.equal(r.remoteMetadata.loadLimited,true);
    assert.ok(r.remoteMetadata.warnings.some(warning=>warning.startsWith('Loaded-data limit')));
});

test('Directory and cached-file pages with zero record and character counts can finish startup',async()=>{
    const {r,requests}=await loadBatches(()=>Array.from({length:34},()=>[]),
        {scanNeighbors:true,scanWork:{recordsExamined:0,charactersRead:0}});
    assert.equal(r.complete,true);assert.equal(r.remoteMetadata.loadLimited,false);
    assert.equal(requests.length,102);
    assert.ok(!requests.some(url=>url.searchParams.has('cancel')));
});
