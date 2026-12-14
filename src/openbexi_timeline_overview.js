import * as THREE from 'three';
import {createRowPacker} from './openbexi_timeline_adaptive.js';
import {renderingFor} from './openbexi_timeline_rendering.js';
import {recordKey} from './openbexi_timeline_paging.js';
import {field} from './openbexi_timeline_data_parser.js';

const isOverview = band => band.name.includes('overview_');
const timePerPixel = band => band.gregorianUnitLengths / band.intervalPixels;

function extendGroups(sources, extra) {
    // The main layout only knows groups in its detail window. Resolve the
    // same inherited fields on overview records without creating main rows.
    const result=[...sources];
    const groups=new Map();
    for (const source of sources) {
        if (!source.groupBy) continue;
        const template=source.sourceBand || source.name;
        if (!groups.has(template)) groups.set(template,new Set());
        groups.get(template).add(source.groupValue);
    }
    for (const [template,values] of groups) {
        const source=sources.find(item=>(item.sourceBand || item.name)===template);
        const by=source.groupBy, groupValues=new Map(source.groupValues);
        const outside=Symbol();
        let additional=false;
        for (const record of extra) {
            let value;
            for (const item of [record,...record.overviewParents]) {
                value=field(item,by,field(item.data,by));
                if (value!==undefined) break;
            }
            value=String(value ?? 'Other');
            if (!values.has(value)) {value=outside;additional=true;}
            groupValues.set(recordKey(record),value);
        }
        for (const [i,item] of sources.entries()) {
            if ((item.sourceBand || item.name)===template) result[i]={...item,groupValues};
        }
        // One compact context row covers categories absent from the main
        // window, even for high-cardinality groups such as title.
        if (additional) result.push({...source,name:template+'_context',groupValues,groupValue:outside,
            sessions:[],zones:[],height:source.trackIncrement});
    }
    return result;
}

function compactVisualSource(timeline, sceneIndex, source, density) {
    const records=density.filter(record=>!record.zone && timeline.ob_results.belongs(record,source));
    const positions=records.map(record=>({record,
        start:timeline.dateToBandPixelOffSet(sceneIndex,source,record.start),
        end:record.end===undefined?NaN:timeline.dateToBandPixelOffSet(sceneIndex,source,record.end)}));
    if(positions.some(item=>!Number.isFinite(item.start) || item.record.end!==undefined && !Number.isFinite(item.end)))return source;
    positions.sort((a,b)=>a.start-b.start || (Number.isFinite(a.end)?a.end:a.start)-(Number.isFinite(b.end)?b.end:b.start) || recordKey(a.record).localeCompare(recordKey(b.record)));
    const packer=createRowPacker(positions.length),pointRadius=Math.max(1,source.defaultEventSize || 1);
    const trackIncrement=Math.max(3,(source.sessionHeight || 3)+2,pointRadius*2+2);
    for(const item of positions) {
        const duration=Number.isFinite(item.end);
        item.row=packer.add(duration?Math.min(item.start,item.end):item.start-pointRadius,
            duration?Math.max(item.start,item.end):item.start+pointRadius);
    }
    const height=Math.max(1,packer.count)*trackIncrement;
    const sessions=positions.map(({record,start,end,row})=>{
        const activity={...record,pixelOffSetStart:start,pixelOffSetEnd:end,
            size:pointRadius,height:source.sessionHeight || 3,y:height/2-(row+.5)*trackIncrement};
        return {...record,y:activity.y,height:trackIncrement,activities:[activity]};
    });
    // Only this overview source copy has compact rows. The main band's artwork
    // layout, time scale, reference frame, source identity and page stay intact.
    return {...source,sessions,height,trackIncrement,occupiedRows:packer.count,overviewCompact:true};
}

function sourceExtent(source, fitRows) {
    const full = {top: source.height / 2, bottom: -source.height / 2};
    if (!fitRows) return full;
    let top = -Infinity, bottom = Infinity;
    const include = (y, height) => {
        if (!Number.isFinite(y) || !Number.isFinite(height)) return;
        top = Math.max(top, y + height / 2);
        bottom = Math.min(bottom, y - height / 2);
    };
    for (const session of source.sessions || []) {
        for (const activity of session.activities || []) {
            include(activity.y, Math.max(source.trackIncrement || 1,
                Number.isFinite(activity.pixelOffSetEnd) ? activity.height || 1 : (activity.size || 1) * 2));
        }
        // Nested-session containers may extend beyond the outer activity rows.
        if (session.activities?.length > 1) include(session.y, session.height);
    }
    return Number.isFinite(top) && top > bottom ? {top, bottom} : full;
}

// Normally the overview projects completed main rows. Optional artwork clusters
// use compact copies of every original interval rather than representative rows.
// Both paths preserve grouping, source identities and the existing time mapping.
export function projectOverviewSessions(timeline, sceneIndex) {
    const scene = timeline.ob_scene[sceneIndex];
    let sources = (timeline.ob_viewport?.fullBands || scene.bands).filter(band => !isOverview(band));
    const visuals=renderingFor(timeline).recordVisuals;
    const density=timeline.ob_results?.projection?.densityRecords;
    const extra=density && scene.bands.some(isOverview) && timeline.ob_loader?.background?.length ?
        timeline.ob_loader.overviewRecords() : [];
    const extended=extra.length ? density.concat(extra) : density;
    if (extra.length) sources=extendGroups(sources,extra);
    if(visuals?.enabled && visuals.clusterPixels>0 && timeline.ob_results?.supported && timeline.ob_results.projection?.densityRecords)
        sources=sources.map(source=>compactVisualSource(timeline,sceneIndex,source,extended));
    scene.overviewViewports = [];
    for (const overview of scene.bands.filter(isOverview)) {
        const projectedSources = overview.sourceBands ? sources.filter(source =>
            overview.sourceBands.includes(source.name) || overview.sourceBands.includes(source.sourceBand)) : sources;
        const extents = projectedSources.map(source => sourceExtent(source, overview.fitRows !== false));
        const totalHeight = extents.reduce((height, extent) => height + extent.top - extent.bottom, 0);
        overview.sessions = [];
        overview.zones = [];
        overview.overviewRegions = [];
        // Leave the overview's own date labels readable.
        const labelSpace = Math.min(overview.height / 3, (overview.fontSizeInt || 10) * 2);
        const headingSpace = overview.showContextLabel ? 20 : 0;
        const usableHeight = Math.max(1, overview.height - labelSpace - headingSpace - 4);
        const scaleY = usableHeight / Math.max(1, totalHeight);
        let top = overview.height / 2 - headingSpace - (overview.intervalUnitPos === 'TOP' ? labelSpace : 2);
        for (const [index, source] of projectedSources.entries()) {
            const extent = extents[index];
            const height = (extent.top - extent.bottom) * scaleY;
            const center = top - height / 2;
            const sourceCenter = (extent.top + extent.bottom) / 2;
            const scaleX = timePerPixel(source) / timePerPixel(overview);
            const mapY = y => center + (y - sourceCenter) * scaleY;
            overview.overviewRegions.push({sourceBand: source.name, color: source.color || '#dfe7e9',
                backgroundImage: source.backgroundImage, y: center, height, scaleX});
            let sourceSessions = source.sessions || [];
            if (timeline.ob_results?.supported && !source.overviewCompact) {
                const laidOut = new Map(sourceSessions.flatMap(session => session.activities.map(activity => [activity.matchKey, activity])));
                const records = extended.filter(record => timeline.ob_results.belongs(record, source));
                sourceSessions = records.map((record, recordIndex) => {
                    const start = timeline.dateToBandPixelOffSet(sceneIndex, source, record.start);
                    const end = record.end === undefined ? NaN : timeline.dateToBandPixelOffSet(sceneIndex, source, record.end);
                    const known = laidOut.get(record.matchKey);
                    const activity = {...record, pixelOffSetStart: start, pixelOffSetEnd: end,
                        size: source.defaultEventSize || 3, height: source.sessionHeight || 7,
                        y: known?.y ?? extent.top - Math.min(source.trackIncrement / 2, (extent.top - extent.bottom) / 2) -
                            (recordIndex % Math.max(1, Math.floor((extent.top - extent.bottom) / source.trackIncrement))) * source.trackIncrement};
                    return {...record, y: activity.y, height: source.trackIncrement, activities: [activity]};
                });
            }
            for (const session of sourceSessions) {
                const activities = session.activities.map(activity => {
                    const duration = Number.isFinite(activity.pixelOffSetEnd);
                    const customScale = source.timeScale || overview.timeScale;
                    const x = customScale ? timeline.dateToBandPixelOffSet(sceneIndex, overview, activity.start) : activity.pixelOffSetStart * scaleX;
                    const end = duration ? (customScale ? timeline.dateToBandPixelOffSet(sceneIndex, overview, activity.end) :
                        activity.pixelOffSetEnd * scaleX) : x;
                    const width = Math.max(0, end - x);
                    const rowHeight = Math.max(0.5, source.trackIncrement * scaleY * 0.7);
                    const thickness = Math.min(6, rowHeight, Math.max(1.25,
                        (duration ? activity.height : activity.size * 2) * scaleY));
                    return {...activity, overviewSourceBand: source.name, overviewSourceY: activity.y,
                        overviewScaleY: scaleY, overviewDuration: duration,
                        x, original_x: x, pixelOffSetStart: x,
                        pixelOffSetEnd: duration ? x + width : undefined,
                        x_relative: x + width / 2, width, total_width: width,
                        y: mapY(activity.y), z: 7, height: thickness, size: thickness / 2,
                        render: {...activity.render, color: activity.render?.color ??
                            (duration ? source.SessionColor : source.eventColor) ?? '#707070'}};
                });
                const left = Math.min(...activities.map(activity => activity.x));
                const right = Math.max(...activities.map(activity => activity.x + activity.width));
                overview.sessions.push({...session, overviewSourceBand: source.name,
                    overviewSourceY: session.y, overviewScaleY: scaleY,
                    x_relative: (left + right) / 2, width: Math.max(0.5, right - left),
                    y: mapY(session.y), height: session.height * scaleY, activities});
            }
            for (const zone of source.zones || []) {
                const zoneHeight = Math.min(source.height, zone.render?.height || source.height);
                const y = zone.render?.verticalAlign === 'top' ? (source.height - zoneHeight) / 2 : 0;
                const zoneTop = overview.fitRows ? Math.min(extent.top, y + zoneHeight / 2) : y + zoneHeight / 2;
                const zoneBottom = overview.fitRows ? Math.max(extent.bottom, y - zoneHeight / 2) : y - zoneHeight / 2;
                if (zoneTop <= zoneBottom) continue;
                overview.zones.push({...zone, overviewSourceBand: source.name,
                    overviewY: mapY((zoneTop + zoneBottom) / 2), overviewHeight: (zoneTop - zoneBottom) * scaleY});
            }
            top -= height;
        }
    }
}

export function renderOverviewSessions(timeline, sceneIndex, regex = null) {
    const scene = timeline.ob_scene[sceneIndex];
    const track = timeline.track[sceneIndex];
    scene.overviewViewports = [];
    const highlight=Boolean(timeline.ob_results?.state.query.trim()) && timeline.ob_results?.state.highlight !== false;
    for (const band of scene.bands.filter(isOverview)) {
        const parent = scene.getObjectByName(band.name);
        if (!parent) continue;
        const box = (width, height, x, y, color, opacity, tag, data) => {
            const mesh = track(new THREE.Mesh(track(new THREE.PlaneGeometry(Math.max(0.25, width), Math.max(0.25, height))),
                track(new THREE.MeshBasicMaterial({color, transparent: opacity < 1, opacity, depthWrite: false}))));
            mesh.position.set(x, y, tag === 'overviewActivity' ? 7 : 4);
            mesh.pos_x = x;
            mesh.pos_y = y;
            mesh.pos_z = mesh.position.z;
            mesh.data = data;
            mesh.userData[tag] = true;
            if (tag !== 'overviewActivity') mesh.raycast = () => {};
            parent.add(mesh);
            return mesh;
        };
        for (const region of band.overviewRegions) {
            const background = box(band.width, region.height, 0, region.y, region.color, 1, 'overviewBand');
            background.position.z = 2;
            background.userData.sourceBand = region.sourceBand;
            timeline.add_background_image?.(sceneIndex, background, band.backgroundImage || region.backgroundImage,
                band.width, region.height);
        }
        for (const zone of band.zones) {
            const start = timeline.dateToBandPixelOffSet(sceneIndex, band, zone.start);
            const end = timeline.dateToBandPixelOffSet(sceneIndex, band, zone.end);
            if ([start, end].every(Number.isFinite)) {
                const background = box(end - start, zone.overviewHeight, (start + end) / 2,
                    zone.overviewY, zone.render?.color || '#f5c994', zone.render?.opacity ?? 0.25, 'overviewZone', zone);
                timeline.add_background_image?.(sceneIndex, background, zone.render?.backgroundImage,
                    end - start, zone.overviewHeight, 0.01, zone.render?.opacity ?? 0.25);
            }
        }
        // Connected paged timelines draw this band in the docked SVG. Keep
        // its scale and viewport meshes, without a hidden GPU mesh per record.
        const docked=timeline.ob_viewport && timeline.ob_loader?.navigation?.enabled;
        for (const session of docked ? [] : band.sessions) {
            const activities = session.activities.filter(activity => regex === null || activity.id !== undefined ||
                activity.data.title.match(regex));
            if (!activities.length) continue;
            if (session.activities.length > 1) box(session.width, session.height, session.x_relative, session.y,
                session.render?.color || '#999999', 0.2, 'overviewSession', session);
            for (const activity of activities) {
                const opacity = Number(activity.render.opacity ?? 1)*(highlight && !activity.searchMatch ? .25 : 1);
                const mesh = box(activity.overviewDuration ? activity.width : activity.height, activity.height,
                    activity.x_relative, activity.y, activity.render.color,
                    Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1, 'overviewActivity', activity);
                // Compact circular points distinguish instants from duration bars.
                if (!activity.overviewDuration) {
                    mesh.geometry = track(new THREE.CircleGeometry(Math.max(0.25, activity.size), 10));
                }
                if (activity.searchMatch && highlight) {
                    const halo = box(Math.max(10, activity.width + 6), Math.max(10, activity.height + 4),
                        activity.x_relative, activity.y, '#ffe04b', .95, 'overviewMatch', activity);
                    if(!activity.overviewDuration)halo.geometry=track(new THREE.CircleGeometry(Math.max(6,activity.size+2),16));
                    halo.position.z = 11;
                    halo.material.depthTest = false;
                    halo.renderOrder = 10;
                    const edge = track(new THREE.LineSegments(track(new THREE.EdgesGeometry(halo.geometry)),
                        track(new THREE.LineBasicMaterial({color: '#783800', depthTest: false}))));
                    edge.raycast = () => {}; halo.add(edge);
                }
            }
        }
        if (band.showContextLabel) {
            const labels = ['Overview', new Set(band.sessions.map(session => session.matchKey || session.id)).size + ' records / full context'];
            for (const [index, label] of labels.entries()) {
                const textWidth = timeline.getTextWidth(label, '10px ' + band.fontFamily, 0);
                const x = index ? scene.width / 2 - textWidth / 2 - 8 : -scene.width / 2 + textWidth / 2 + 8;
                timeline.add_text_sprite(sceneIndex, parent, label, x, band.height / 2 - 9, 10,
                    false, 10, 'normal', 'normal', band.dateColor, band.fontFamily);
            }
        }
        const background = new THREE.Color(band.color || '#dfe7e9');
        const luminance = 0.2126 * background.r + 0.7152 * background.g + 0.0722 * background.b;
        const highlightColor = luminance > 0.35 ? '#17354d' : '#ffffff';
        for (const region of band.overviewRegions) {
            // Each normal band can have a different time scale. Give each miniature
            // row group its own visible-range window in that group's scale.
            const viewport = box(1, region.height, 0, region.y, highlightColor, 0.12, 'overviewViewport');
            viewport.position.z = 9;
            viewport.userData.sourceBand = region.sourceBand;
            const outline = track(new THREE.LineSegments(track(new THREE.EdgesGeometry(
                track(new THREE.PlaneGeometry(1, region.height)))),
                track(new THREE.LineBasicMaterial({color: highlightColor, transparent: true, opacity: 0.85, depthTest: false}))));
            outline.raycast = () => {};
            viewport.add(outline);
            scene.overviewViewports.push({mesh: viewport, overview: band, ...region});
        }
    }
    updateOverviewViewport(timeline, sceneIndex);
}

export function updateOverviewViewport(timeline, sceneIndex) {
    const scene = timeline.ob_scene[sceneIndex];
    const frame = timeline.ob_timeline_body_frame;
    if (!scene || !frame) return;
    const width = frame.clientWidth || (timeline.ob_views?.mode === 'split' ? Math.floor(scene.width / 2) : scene.width);
    const left = (frame.scrollLeft || 0) - scene.width / 2;
    for (const viewport of scene.overviewViewports || []) {
        const source = scene.getObjectByName(viewport.sourceBand);
        if (!source) continue;
        const sourceBand = scene.bands.find(band => band.name === viewport.sourceBand);
        const start = timeline.pixelOffSetToBandDate(sceneIndex, sourceBand, left - source.position.x);
        const end = timeline.pixelOffSetToBandDate(sceneIndex, sourceBand, left + width - source.position.x);
        const startPixel = timeline.dateToBandPixelOffSet(sceneIndex, viewport.overview, start);
        const endPixel = timeline.dateToBandPixelOffSet(sceneIndex, viewport.overview, end);
        viewport.mesh.position.x = (startPixel + endPixel) / 2;
        viewport.mesh.scale.x = Math.max(0.25, endPixel - startPixel);
        viewport.mesh.visible = timeline.ob_views?.mode !== 'table';
    }
}
