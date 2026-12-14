import {parseTimelineData} from './openbexi_timeline_data.js';
import {cleanTimelineURL, isTimelineRetry, readTimelineResponse, waitForTimelinePage} from './openbexi_timeline_transport.js';
import {TimelineNavigation} from './openbexi_timeline_navigation.js';
import {TimelineLive} from './openbexi_timeline_live.js';
import {fetchTimeline} from './openbexi_timeline_trace.js';
import {validateSearchMode} from './openbexi_timeline_search.js';

const key = record => JSON.stringify([record.namespace ?? record.data?.namespace ?? '', record.sourceRecordKey || record.id]);
function merge(records) {
    const entries = new Map();
    for (const record of records) {
        const id = key(record), previous = entries.get(id);
        entries.set(id, previous?.activities && record.activities ?
            {...record, activities: merge([...previous.activities, ...record.activities])} : record);
    }
    return [...entries.values()];
}
function covers(entries, range) {
    let edge=range.from;
    for (const entry of entries.filter(item=>item.done && item.complete).sort((a,b)=>a.from-b.from)) {
        if (entry.from>edge) break;
        edge=Math.max(edge,entry.to);
        if (edge>=range.to) return true;
    }
    return false;
}
const overlaps = (a,b) => a.from<b.to && a.to>b.from;
const bufferWarning='Neighbor loading paused at the cache limit; visible records retain priority.';
const scanWarning='Neighbor loading paused at the scan limit; navigate to that interval to continue.';
const visibleScanWarning='Visible scan limit reached; coverage is partial. Refresh or narrow the time window to continue.';
const loadedWarning='Loaded-data limit reached; coverage is partial. Narrow the time window to continue.';
const recordIn = (record,range) => Date.parse(record.start)<=range.to &&
    Date.parse(record.end || record.start)>=range.from || record.activities?.some(item=>recordIn(item,range));

const recordCount = items => items.reduce((sum,item) => sum+1+(item.activities ? recordCount(item.activities) : 0),0);

/** Keep speculative data out of the main projection until its window is near. */
export class TimelineLoader {
    constructor(timeline) {
        this.timeline=timeline;this.generation=0;this.cache=[];this.sequence=0;
        this.limits={characters:8*1024*1024,records:15000,nestedRecords:50000,pages:32,bufferPages:4,scanPages:512};
        this.live=new TimelineLive(this);
        this.navigation=new TimelineNavigation(timeline.prefetch ?? timeline.params?.[0]?.prefetch ?? {});
        this.normalized=new WeakMap();
        this.background=[];
        this.serial=0;
    }

    abandon(entry) {
        const address=this.cursorURLs?.get(entry);
        if (address) {
            const url=new URL(address);url.searchParams.set('cancel','1');
            fetchTimeline(url,{headers:{Accept:'application/json'},keepalive:true}).catch(()=>{});
            this.cursorURLs.delete(entry);
        }
        entry.cursor=null;
        // A discarded cursor restarts its scan, while already loaded records
        // remain useful. Its old page/work counters must not penalize the retry.
        if (!entry.done) {entry.pages=0;entry.served=0;}
    }

    discardResponse(request,json) {
        const cursor=json?.timelineMatch?.nextCursor;
        if (!cursor) return;
        const url=new URL(request);url.searchParams.set('cursor',cursor);url.searchParams.set('cancel','1');
        fetchTimeline(url,{headers:{Accept:'application/json'},keepalive:true}).catch(()=>{});
    }

    cancel(keepLive=false) {
        this.generation++;
        this.serial=0;
        clearTimeout(this.poll);
        if (this.navigationTimer != null) window.cancelAnimationFrame(this.navigationTimer);
        this.navigationTimer=null;
        clearTimeout(this.publishTimer);this.publishTimer=null;
        clearTimeout(this.overviewTimer);this.overviewTimer=null;
        this.wake?.();this.wake=null;
        this.running=false;
        for (const entry of [...this.cache,...this.background]) {
            entry.controller?.abort();
            entry.inFlight=false;
            this.abandon(entry);
        }
        if (!keepLive) {this.navigation.reset();this.background=[];this.dirty=false;this.bounds=null;}
        this.cursorURLs=new Map();
        if (this.timeline.ob_results) this.timeline.ob_results.fetching=false;
        if (!keepLive) {this.live.close();clearTimeout(this.liveTimer);this.pendingRevision=null;}
    }

    invalidate(revision) {
        this.pendingRevision=revision;
        if(this.running)return;
        clearTimeout(this.liveTimer);
        this.liveTimer=setTimeout(()=>{
            this.pendingRevision=null;
            if(this.input)this.load(this.input,{refresh:true});
        },100);
    }

    revalidate(entry) {
        if(entry.validation)return;
        entry.validation={events:entry.events,metadata:entry.metadata,complete:entry.complete,etag:entry.done && !entry.paused?entry.etag:null};
        entry.priorEvents=entry.events;entry.events=[];entry.characters=0;entry.records=0;
        entry.done=false;entry.complete=false;entry.pages=0;entry.cursor=null;entry.paused=false;entry.limitRange=null;
    }

    navigationChanged() {
        const r=this.timeline.ob_results;
        if (!this.input || this.navigationTimer != null || r?.cancelled) return;
        this.navigationTimer=window.requestAnimationFrame(()=>{
            this.navigationTimer=null;
            this.load(this.input);
        });
    }

    overviewSpan(visible) {
        const t=this.timeline, r=t.ob_results;
        if (!this.navigation.enabled || t.ob_visible_view===false) return 0;
        let span=0;
        for (const band of t.ob_scene[0].bands || []) {
            if (!band.name.includes('overview_')) continue;
            const saved=r.overviewRanges?.get(band.name);
            const size=saved && (saved.manual || saved.authored || r.overviewDefaultsFrozen) ?
                saved.to-saved.from : (visible.to-visible.from)*this.navigation.contextRatio(band);
            if (Number.isFinite(size)) span=Math.max(span,size);
        }
        return span;
    }

    targets(visible) {
        const span=visible.to-visible.from,center=(visible.from+visible.to)/2;
        const nav=this.navigation;
        nav.sample(visible,performance.now(),this.latency ?? 80,this.renderTime ?? 0);
        this.rushAhead=nav.ahead>nav.buffer;
        this.direction=nav.direction;
        this.center=center;this.visible=visible;
        // Keep the same aligned cells while panning. A complete distant cell
        // (including one currently being fetched) can become visible in place.
        if (!this.grid || Math.abs(span-this.grid.span)>1) this.grid={origin:visible.from,span};
        const previous=[...this.cache,...this.background];
        const wanted=[],background=[];
        for (const range of nav.ranges(this.grid,visible,this.overviewSpan(visible))) {
            let entry=previous.find(item=>item.summary===range.summary && item.from===range.from && item.to===range.to);
            entry ??= nav.take(range);
            if (!entry) {
                const parents=previous.filter(item=>!item.summary && overlaps(item,range));
                const events=merge(parents.flatMap(item=>item.events)).filter(record=>recordIn(record,range));
                const done=covers(parents,range);
                entry={events,records:recordCount(events),characters:JSON.stringify(events).length,done,complete:done,pages:0,served:0,
                    checkedAt:done?Math.min(...parents.map(item=>item.checkedAt || Date.now())):undefined,
                    revision:parents.every(item=>item.revision===parents[0]?.revision)?parents[0]?.revision:null,
                    metadata:parents.find(item=>item.metadata)?.metadata};
                if (entry.metadata) entry.metadata={...entry.metadata,warnings:(entry.metadata.warnings || [])
                    .filter(warning=>![bufferWarning,scanWarning,visibleScanWarning,loadedWarning].includes(warning))};
            }
            Object.assign(entry,range,{retired:false});
            entry.purpose=range.summary?'overview':overlaps(range,visible)?'visible':range.to<=visible.from?'past-prefetch':'future-prefetch';
            if(entry.purpose==='visible' && entry.done && !entry.paused && entry.checkedAt && Date.now()-entry.checkedAt>30000)
                this.revalidate(entry);
            if (entry.paused && entry.purpose==='visible' && (!entry.limitRange ||
                entry.limitRange.from!==visible.from || entry.limitRange.to!==visible.to)) {
                entry.paused=false;entry.done=false;entry.pages=0;
                if (entry.metadata) entry.metadata={...entry.metadata,warnings:(entry.metadata.warnings || []).filter(warning=>warning!==entry.pauseReason)};
                entry.pauseReason=null;entry.limitRange=null;
            }
            (entry.background?background:wanted).push(entry);
        }
        for (const entry of previous) if (!wanted.includes(entry) && !background.includes(entry)) {
            entry.retired=true;
            entry.controller?.abort();
            this.abandon(entry);
            nav.retain(entry);
        }
        const changed=wanted.length!==this.cache.length || wanted.some((entry,i)=>entry!==this.cache[i]);
        const overviewChanged=background.length!==this.background.length || background.some((entry,i)=>entry!==this.background[i]);
        this.cache=wanted;
        this.background=background;
        if (nav.enabled) {
            this.skipEmptyWindows();
            if (changed || overviewChanged) this.trimBuffers();
            if (overviewChanged) this.redrawOverview();
        }
        return changed;
    }

    updateBounds(metadata,revision) {
        const bounds=metadata?.indexedRange;
        if (!this.navigation.enabled || metadata?.navigationVersion!==1) return;
        if (Array.isArray(bounds) && (!bounds.length || bounds.length===2 &&
            bounds.every(Number.isSafeInteger) && bounds[0]<=bounds[1])) {
            this.bounds={first:bounds[0] ?? Infinity,last:bounds[1] ?? -Infinity,
                checkedAt:Date.now(),revision,metadata};
            this.skipEmptyWindows();
        } else this.bounds=null;
    }

    skipEmptyWindows() {
        const bounds=this.bounds;
        if (!bounds || Date.now()-bounds.checkedAt>30000) return;
        for (const entry of [...this.cache,...this.background]) {
            if (entry.inFlight || entry.done || entry.cursor || entry.pages || entry.purpose==='visible') continue;
            // The server uses inclusive interval boundaries, including points
            // exactly on the edge. Only infer coverage strictly outside them.
            if (entry.to>=bounds.first && entry.from<=bounds.last) continue;
            Object.assign(entry,{done:true,complete:true,events:[],characters:2,records:0,validation:null,
                priorEvents:null,etag:null,revision:bounds.revision,checkedAt:bounds.checkedAt,
                metadata:{...bounds.metadata,complete:true,nextCursor:null,recordsReturned:0}});
        }
    }

    trimBuffers() {
        // Promoting retained windows must obey the same budgets as responses.
        for (const entries of [this.cache,this.background]) {
            let characters=0,records=0,nested=0;
            const nearest=[...entries].sort((a,b)=>Math.abs(a.from+a.to-2*this.center)-Math.abs(b.from+b.to-2*this.center));
            for (const entry of nearest) {
                if (characters+entry.characters>this.limits.characters || records+entry.events.length>this.limits.records ||
                    nested+entry.records>this.limits.nestedRecords) {
                    this.pauseBuffer(entry,true,overlaps(entry,this.visible)?loadedWarning:bufferWarning);
                    if (overlaps(entry,this.visible)) entry.limitRange={...this.visible};
                } else {
                    characters+=entry.characters;records+=entry.events.length;nested+=entry.records;
                }
            }
        }
    }

    next() {
        const candidates=this.cache.filter(entry=>!entry.done && !entry.inFlight);
        const visible=candidates.filter(entry=>overlaps(entry,this.visible));
        const distance=entry=>Math.abs((entry.from+entry.to)/2-this.center);
        const byDirection=(a,b)=>distance(a)-distance(b) || this.direction*(b.from-a.from);
        const urgent=visible.filter(entry=>!entry.pages || !entry.events.some(record=>recordIn(record,this.visible)) && entry.pages<4);
        if (urgent.length) return urgent.sort((a,b)=>a.pages-b.pages || byDirection(a,b))[0];
        if (this.navigation.enabled && visible.length && this.cache.some(entry=>entry.inFlight))
            return visible.sort((a,b)=>a.served-b.served || byDirection(a,b))[0];
        const fresh=candidates.filter(entry=>!entry.pages);
        if (fresh.length) return fresh.sort(byDirection)[0];
        const priority=entry=>entry.served-(this.rushAhead && (overlaps(entry,this.visible) ||
            (entry.from-this.center)*this.direction>0)?1:0);
        const primary=candidates.sort((a,b)=>priority(a)-priority(b) || Number(overlaps(b,this.visible))-Number(overlaps(a,this.visible)) || byDirection(a,b))[0];
        // A long visible scan must leave room for independent overview work.
        if (primary && (!this.cache.some(entry=>entry.inFlight) || this.background.some(entry=>entry.inFlight))) return primary;
        return this.background.filter(entry=>!entry.done && !entry.inFlight)
            .sort((a,b)=>Number(a.summary)-Number(b.summary) || a.pages-b.pages || byDirection(a,b))[0] || primary;
    }

    pauseBuffer(entry,evict=false,reason=bufferWarning) {
        this.abandon(entry);entry.paused=true;entry.done=true;entry.complete=false;
        entry.pauseReason=reason;
        entry.metadata={...entry.metadata,complete:false,warnings:[...new Set([...(entry.metadata?.warnings || []),reason])]};
        if (evict) {entry.controller?.abort();entry.events=[];entry.characters=0;entry.records=0;}
    }

    pageBudget(entry) {
        // File scans report work even when a page contains no eligible events.
        // Four neighbor pages (or 32 visible pages) can end mid-file on a cold
        // archive. Let these scans finish under a larger, still finite guard;
        // the retained-data budgets and the provider's own scan bounds apply.
        // Directory-only pages can legitimately report zero for both counters.
        const measured=['recordsExamined','charactersRead'].every(name=>
            Number.isSafeInteger(entry.metadata?.[name]) && entry.metadata[name]>=0);
        return measured?this.limits.scanPages:
            overlaps(entry,this.visible)?this.limits.pages:Math.min(this.limits.pages,this.limits.bufferPages);
    }

    async load(input,{refresh=false}={}) {
        const t=this.timeline,r=t.ob_results,scene=t.ob_scene[0];
        // A navigation or search may have chosen a new range before its render
        // commits. The previous scene must not overwrite that destination.
        if (!r.pending || r.gesture) r.captureRanges();
        const main=scene.bands?.find(band=>!band.name.includes('overview_') && scene.getObjectByName(band.name));
        const visible=r.visibleRanges.get(main?.name) || r.ranges.get(main?.name) ||
            {from:Date.parse(scene.minDate),to:Date.parse(scene.maxDate)};
        if (!Number.isFinite(visible.from) || !(visible.to>visible.from)) {r.fail(new Error('The visible time window is unavailable.'));return;}
        const url=cleanTimelineURL(input);
        for (const name of ['cursor','cancel','ob_request','overview']) url.searchParams.delete(name);
        url.searchParams.set('matchProtocol','1');url.searchParams.set('progressive','1');
        url.searchParams.set('search',r.state.query);url.searchParams.set('sortBy',t.ob_sortBy || 'NONE');
        url.searchParams.set('searchMode',r.state.searchMode || 'text');
        if(t.visibleNamespaces)url.searchParams.set('namespaces',JSON.stringify([...t.visibleNamespaces].sort()));
        else url.searchParams.delete('namespaces');
        const cacheKey=JSON.stringify([url.origin,url.pathname,r.state.query,r.state.searchMode,url.searchParams.get('filter'),
            url.searchParams.get('userName'),url.searchParams.get('timelineName'),url.searchParams.get('namespaces'),url.searchParams.get('namespace'),url.searchParams.get('scene'),scene.sources]);
        // Regrouping can retain loaded records, but a server search cursor is
        // bound to its original Sort by and must restart when that changes.
        r.explorer?.sourceChanged(JSON.stringify([cacheKey,url.searchParams.get('sortBy')]));
        this.input=url.href;
        const subscription=new URL(url);
        subscription.searchParams.set('startDate',new Date(visible.from).toISOString());
        subscription.searchParams.set('endDate',new Date(visible.to).toISOString());
        const same=cacheKey===this.cacheKey && url.searchParams.get('sortBy')===this.url?.searchParams.get('sortBy');
        if (same && !refresh) {
            const changed=this.targets(visible);
            this.url=url;
            if (changed && this.navigation.enabled) this.publish(true);
            if (!this.navigation.enabled || !this.live.source) this.live.start(subscription.href);
            if (this.running) {
                this.wake?.();
                return;
            }
            if (this.navigation.enabled && !this.next() && !r.pending && !r.error && !r.cancelled) return;
        }
        this.cancel(true);
        if (this.url && (this.url.origin!==url.origin || this.url.pathname!==url.pathname)) {
            this.navigation.enabled=this.navigation.explicit;
            this.summarySupported=false;
        }
        if (!same || refresh) {
            this.background=[];
            this.bounds=null;
            this.navigation.reset();
            this.dirty=false;
        }
        if (cacheKey!==this.cacheKey) {
            const replacing=this.cacheKey!==undefined;
            this.cache=[];this.grid=null;this.sourceRevision=null;
            if(replacing) {
                r.acceptRemote({events:[]},{version:1,revision:'filter-change-'+this.generation,query:r.state.query,searchMode:r.state.searchMode,
                    hasCondition:Boolean(r.state.query),progressive:true,complete:false,
                    domain:{from:new Date(visible.from).toISOString(),to:new Date(visible.to).toISOString()}});
            }
        }
        else if(refresh)for(const entry of this.cache)this.revalidate(entry);
        this.cacheKey=cacheKey;this.url=url;
        if (!same || refresh) this.targets(visible);
        if (!same || refresh) this.live.start(subscription.href);
        const generation=this.generation,current=()=>generation===this.generation;
        this.loadId=globalThis.crypto?.randomUUID?.() || `load-${Date.now()}-${generation}`;
        this.running=true;r.fetching=true;r.loading=false;r.cancelled=false;r.error='';r.updateUI();
        this.cursorURLs=new Map();
        const cycle={generation,count:0,initialPurpose:refresh?'refresh':r.retrying?'retry':this.started?'visible':'initial'};
        this.started=true;r.retrying=false;
        let pending=0;
        try {
            if (r.pending && this.cache.some(entry=>entry.metadata)) this.publish(true);
            while (current() && !cycle.stop) {
                const slots=this.navigation.enabled && (cycle.count || !refresh && this.cache.some(item=>item.metadata)) ?
                    this.navigation.concurrency : 1;
                let entry;
                while (pending<slots && (entry=this.next())) {
                    const item=entry;
                    pending++;
                    item.inFlight=true;
                    this.readPage(item,cycle).catch(error=>{
                        if (!current() || item.retired || item.paused) return;
                        if (item.background || this.navigation.enabled && !overlaps(item,this.visible)) {
                            this.pauseBuffer(item,false,'Neighbor request failed. Navigate to this interval to retry.');
                            this.publish(false,item);
                        } else {
                            cycle.failure={error,item};
                        }
                    }).finally(()=>{
                        pending--;
                        if (current()) {
                            item.inFlight=false;item.controller=null;
                            this.wake?.();
                        }
                    });
                }
                if (!pending) break;
                // One wake-up per scheduling pass. A slow request should not
                // accumulate a Promise.race listener on every animation frame.
                await new Promise(resolve=>{this.wake=resolve;});
                if (cycle.failure) throw cycle.failure.error;
            }
            if (current()) {
                if (this.dirty) this.publish(true);
                const revision=this.cache[0]?.revision;
                this.sourceRevision=revision && this.cache.every(entry=>entry.revision===revision)?revision:null;
                this.running=false;r.fetching=false;r.updateUI();r.explorer.schedule();
                if(this.pendingRevision && this.pendingRevision!==this.sourceRevision)this.invalidate(this.pendingRevision);
                else this.pendingRevision=null;
            }
        } catch (error) {
            if (!current()) return;
            const failed=cycle.failure?.item;
            this.cancel(true);
            const message=error.name==='AbortError'?'Connection timed out. The displayed data is retained; use Retry to reconnect.':error.message;
            if(failed) {failed.error=message;this.publish(false,failed);}
            r.fail(new Error(message));
            t.ob_not_connected(0);
        } finally {if (current()) this.wake=null;}
    }

    async readPage(entry,cycle) {
        const t=this.timeline,r=t.ob_results,scene=t.ob_scene[0];
        const current=()=>cycle.generation===this.generation && !cycle.stop;
        if(entry.error) {delete entry.error;this.publish(false,entry);}
        if (entry.pages>=this.pageBudget(entry)) {
            const visible=overlaps(entry,this.visible);
            this.pauseBuffer(entry,false,visible?visibleScanWarning:scanWarning);
            if(visible)entry.limitRange={...this.visible};
            this.publish(false,entry);
            return;
        }
        const request=new URL(this.url);
        request.searchParams.set('loadId',this.loadId);
        request.searchParams.set('startDate',new Date(entry.from).toISOString());
        request.searchParams.set('endDate',new Date(entry.to).toISOString());
        request.searchParams.set('markerDate',new Date(this.center).toISOString());
        request.searchParams.set('purpose',cycle.count===0 && entry.purpose==='visible'?cycle.initialPurpose:entry.purpose);
        if (entry.summary && this.summarySupported && !t.bands?.some(b=>b.filter || b.groupBy && b.groupBy!==t.ob_sortBy))
            request.searchParams.set('overview','1');
        if (entry.cursor) request.searchParams.set('cursor',entry.cursor);
        const controller=new AbortController();entry.controller=controller;
        const timeout=setTimeout(()=>controller.abort(),15000),started=performance.now();
        let response,json;
        try {
            const headers={Accept:'application/json'};
            if(!entry.cursor && entry.validation?.etag)headers['If-None-Match']=entry.validation.etag;
            response=await fetchTimeline(request.href,{signal:controller.signal,headers});
            if(response.status===304) {
                if(!current() || entry.retired)return;
                const previous=entry.validation;
                if(!previous)throw new Error('Unexpected cache validation response.');
                Object.assign(entry,previous,{done:true,checkedAt:Date.now(),validation:null,priorEvents:null});
                entry.characters=JSON.stringify(entry.events).length;entry.records=recordCount(entry.events);
                entry.revision=response.headers?.get?.('X-Timeline-Revision') || entry.revision;
                this.updateBounds(entry.metadata,entry.revision);
                cycle.count++;this.publish(false,entry);return;
            }
            json=await readTimelineResponse(response,'Timeline data request');
        } catch (error) {if (entry.retired && current()) return;throw error;}
        finally {clearTimeout(timeout);}
        if (!current()) {this.discardResponse(request,json);return;}
        if (entry.retired || entry.paused) {this.discardResponse(request,json);return;}
        if (!Array.isArray(json.events)) throw new Error('Timeline data response has no events array. The displayed data is retained.');
        t.ob_connected(0);
        if(!entry.cursor) {
            entry.etag=response.headers?.get?.('ETag') || null;
            entry.revision=response.headers?.get?.('X-Timeline-Revision') || null;
        }
        const metadata=json.timelineMatch;
        if (entry.background && (!metadata?.progressive || metadata.error)) {
            this.discardResponse(request,json);
            this.pauseBuffer(entry);
            return;
        }
        if (!metadata) {
            r.acceptRemote(json,null);scene.sessions=json;
            t.update_scene(0,t.header,t.params,scene.bands,scene.model,json,scene.ob_camera_type,null,false);
            this.cache=[];cycle.stop=true;return;
        }
        if (metadata.error) {
            // A cursor can expire while the browser was idle, or be
            // evicted by another client. Recover once, retaining data;
            // a repeated failure remains explicit and bounded.
            if (entry.cursor && /cursor expired or unavailable/i.test(metadata.error) && !entry.restarted) {
                this.abandon(entry);entry.restarted=true;return;
            }
            throw new Error(metadata.error);
        }
        if (metadata.query!==r.state.query) {
            this.discardResponse(request,json);
            throw new Error('The server returned a different search. Retry the request.');
        }
        try { validateSearchMode(metadata,r.state.searchMode,r.state.query); }
        catch(error) { this.discardResponse(request,json); throw error; }
        if(isTimelineRetry(json)) {
            entry.cursor=metadata.nextCursor;
            request.searchParams.set('cursor',entry.cursor);this.cursorURLs.set(entry,request.href);
            await waitForTimelinePage(metadata,controller.signal);
            return;
        }
        if (metadata.nextCursor && metadata.nextCursor===entry.cursor)
            throw new Error('The server repeated a loading cursor. Retry the request.');
        metadata.requestId=response.headers?.get?.('X-Request-ID') || '';
        metadata.loadId=this.loadId;
        metadata.clientRequestMs=Math.round(performance.now()-started);
        this.latency=this.latency===undefined?metadata.clientRequestMs:this.latency*.75+metadata.clientRequestMs*.25;
        metadata.receivedAt=performance.now();
        if (metadata.progressive!==true) {r.acceptRemote(parseTimelineData(json),metadata);this.cache=[];cycle.stop=true;return;}
        if (metadata.navigationVersion===1 && this.navigation.auto) {
            this.summarySupported=true;
            if (!this.navigation.enabled && !metadata.indexing) {
                this.navigation.enabled=true;
                this.targets(this.visible);
                this.dirty=true;
            }
            this.updateBounds(metadata,entry.revision);
        }
        if (entry.background) {
            // Reject malformed speculative records before they reach a later
            // animation frame. Stable provider records reuse this normalization.
            try {parseTimelineData(json,{},this.normalized);}
            catch(error) {this.discardResponse(request,json);throw error;}
        }
        const events=entry.events.length ? merge([...entry.events,...json.events]) : merge(json.events);
        const characters=JSON.stringify(events).length,records=recordCount(events);
        const pool=entry.background?this.background:this.cache;
        const exceeds=()=>{
            const other=pool.filter(item=>item!==entry);
            if (characters+other.reduce((sum,item)=>sum+item.characters,0)>this.limits.characters) return true;
            if (events.length+other.reduce((sum,item)=>sum+item.events.length,0)<=this.limits.records &&
                records+other.reduce((sum,item)=>sum+item.records,0)<=this.limits.nestedRecords) return false;
            const combined=merge(pool.flatMap(item=>item===entry?events:item.events));
            return combined.length>this.limits.records || recordCount(combined)>this.limits.nestedRecords;
        };
        cycle.count++;
        let overBudget=exceeds();
        if (overBudget && !overlaps(entry,this.visible)) {
            if (metadata.nextCursor) {request.searchParams.set('cursor',metadata.nextCursor);this.cursorURLs.set(entry,request.href);}
            entry.metadata=metadata;
            this.pauseBuffer(entry);this.publish(false,entry);return;
        }
        if (overBudget) for (const neighbor of this.cache.filter(item=>item!==entry && !overlaps(item,this.visible))
            .sort((a,b)=>Math.abs(b.from-this.center)-Math.abs(a.from-this.center))) {
            this.pauseBuffer(neighbor,true);overBudget=exceeds();if (!overBudget) break;
        }
        if (overBudget) {
            // Capacity is a bounded, partial result, not a failed
            // connection. Release the response's newest cursor and all
            // remaining scans, retaining the last accepted records.
            if (metadata.nextCursor) {request.searchParams.set('cursor',metadata.nextCursor);this.cursorURLs.set(entry,request.href);}
            entry.metadata=metadata;
            this.pauseBuffer(entry,false,loadedWarning);entry.limitRange={...this.visible};
            for (const pending of [...this.cache,...this.background]) {
                pending.controller?.abort();
                this.abandon(pending);
            }
            this.publish(true,entry);
            cycle.stop=true;
            return;
        }
        const replaces=!!entry.validation && !metadata.nextCursor;
        Object.assign(entry,{events,characters,records,metadata,cursor:metadata.nextCursor,done:!metadata.nextCursor,
            complete:metadata.complete===true,pages:entry.pages+1,served:++this.sequence});
        if(entry.done) {entry.checkedAt=Date.now();entry.validation=null;entry.priorEvents=null;}
        if (entry.cursor) {request.searchParams.set('cursor',entry.cursor);this.cursorURLs.set(entry,request.href);}
        else this.cursorURLs.delete(entry);
        this.publish(json.events.length>0 || replaces,entry);
        await waitForTimelinePage(metadata,controller.signal);
    }

    redrawOverview() {
        const r=this.timeline.ob_results;
        if (this.overviewTimer || r.gesture || !r.projection) return;
        this.overviewTimer=setTimeout(()=>{
            this.overviewTimer=null;
            if (r.gesture || r.pending || !r.projection) return;
            const band=this.timeline.ob_scene[0].bands.find(item=>item.name.includes('overview_'));
            if (band) r.refreshOverview(band.name);
        },60);
    }

    overviewRecords() {
        if (!this.background.length) return [];
        const r=this.timeline.ob_results;
        const seen=new Set(r.projection.densityRecords.map(record=>record.matchKey));
        const only=r.state.mode==='only' && r.snapshot?.hasCondition;
        const records=[];
        const collect=(items,path=[],parents=[])=>{
            for (const item of items) {
                if (item.zone) continue;
                const ancestry=[...path,[String(item.namespace || path.at(-1)?.[0] || ''),String(item.sourceRecordKey || item.id)]];
                const matchKey=JSON.stringify([this.timeline.name || '',ancestry]);
                if (!seen.has(matchKey) && (!only || item.searchMatch)) {
                    seen.add(matchKey);
                    records.push({...item,matchKey,overviewParents:parents});
                }
                if (item.activities) collect(item.activities,ancestry,[item,...parents]);
            }
        };
        for (const entry of this.background) {
            if (!entry.events.length) continue;
            collect(parseTimelineData({events:entry.events,timelineMatch:entry.metadata},{},this.normalized).events);
        }
        return records;
    }

    flush() {
        clearTimeout(this.publishTimer);
        this.publishTimer=null;
        if (this.dirty) this.publish(true);
        else if (this.background.length) this.redrawOverview();
    }

    publish(changed=true,entry=null) {
        if (entry?.background) {this.redrawOverview();return;}
        const r=this.timeline.ob_results,metadata=entry?.metadata || this.cache.find(item=>item.metadata)?.metadata;
        if (!metadata) {
            if (changed && this.navigation.enabled) this.dirty=true;
            return;
        }
        if (this.navigation.enabled && r.gesture) {this.dirty=true;return;}
        // Coalesce arriving neighbors. The first visible data is immediate.
        if (this.navigation.enabled && entry && entry.purpose!=='visible' && changed && r.remoteMetadata) {
            this.dirty=true;
            this.publishTimer ??= setTimeout(()=>this.flush(),50);
            return;
        }
        changed ||= this.dirty;
        this.dirty=false;
        const combined={...metadata,progressive:true,revision:`${this.generation}:${this.serial++}`,
            complete:this.cache.every(item=>item.done && item.complete),
            loadLimited:this.cache.some(item=>item.limitRange && overlaps(item,this.visible)),
            coverage:this.cache.map(item=>({from:item.from,to:item.to,complete:item.done && item.complete,
                state:item.error?'error':item.limitRange?'limited':item.paused?'paused':item.done?(item.complete?'complete':'partial'):'loading',
                warnings:item.metadata?.warnings || []})),
            domain:{from:new Date(Math.min(...this.cache.map(item=>item.from))).toISOString(),
                to:new Date(Math.max(...this.cache.map(item=>item.to))).toISOString()},
            availableRange:this.cache.map(item=>item.metadata?.availableRange).find(Boolean),
            latestRange:this.cache.map(item=>item.metadata?.latestRange).filter(Boolean)
                .sort((a,b)=>Date.parse(b.from)-Date.parse(a.from))[0],
            warnings:[...new Set(this.cache.flatMap(item=>item.metadata?.warnings || []))],
            warningDetails:[...new Map(this.cache.flatMap(item=>Array.isArray(item.metadata?.warningDetails)?item.metadata.warningDetails:[])
                .map(detail=>[JSON.stringify(detail),detail])).values()]};
        if (changed || !r.remoteMetadata || r.remoteMetadata.query!==combined.query) {
            const events=merge(this.cache.flatMap(item=>item.priorEvents?[...item.priorEvents,...item.events]:item.events));
            r.acceptRemote(parseTimelineData({events,timelineMatch:combined},{},this.normalized),combined);
        } else {
            const completed=!r.complete && combined.complete;
            r.remoteMetadata=combined;r.complete=combined.complete;
            if(completed && r.state.auto) {r.navigationMap=null;r.request();}
            else r.updateUI();
        }
        r.explorer?.schedule();
    }

    schedule(input) {
        clearTimeout(this.poll);
        // REST becomes idle after its finite load. Only the SSE connector subscribes.
        this.live.start(input);
    }
}
