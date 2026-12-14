/**
 * Copyright (c) 2026 Jean-Christophe Arcaz.
 *     OpenBEXI Timeline version 2.9.8
 * The latest version is available at https://github.com/arcazj/openbexi_timeline.
 *
 * Distributed under the OpenBEXI Timeline Commercial and Exempt Use License
 * in LICENSE. Commercial use requires an agreement unless a free-use exemption
 * applies. Licensing contact: openbexi@gmail.com.
 *
 * Prior GPL grants and third-party licenses remain applicable to the copies
 * and components they cover. See LICENSE for scope and warranty terms.
 */

import * as THREE from 'three';
import {resolveRendering, validateRendering, renderingFor, applyRenderingTheme, usesRecordStage} from './openbexi_timeline_rendering.js';
import {DragControls} from 'drag_controls';
import SpriteText from "three-spritetext";
import {TimelineViews} from './openbexi_timeline_views.js';
import {TimelineResults} from './openbexi_timeline_results.js';
import {TimelineLoader} from './openbexi_timeline_loader.js';
import {readLocalTimelineData, describeLocalProgress, applyLocalNamespace} from './openbexi_timeline_local_data.js';
import {TimelineTextureCache, TimelineBackgroundTextureCache, backgroundImageURL} from './openbexi_timeline_textures.js';
import {TimelineModelStartup} from './openbexi_timeline_model_startup.js';
import {createTimelineSettings} from './openbexi_timeline_settings.js';
import {fetchTimeline,traceURL,timelineTrace} from './openbexi_timeline_trace.js';
import {TimelineActivityFocus,positionActivityCamera} from './openbexi_timeline_activity_focus.js';
import {bindRecordHitTarget, TimelineEventInteraction} from './openbexi_timeline_event_interaction.js';
import {renderDescriptor,loadDescriptor,cancelDescriptor} from './openbexi_timeline_descriptor.js';
import {compileFilter,decodeFilter} from './openbexi_timeline_filter_expression.js';
import {readTimelineResponse,cleanTimelineURL} from './openbexi_timeline_transport.js';
import {createFilterPanel, applyLocalFilterOperation, restoreLocalFilter, updateFilterAvailability, refreshPendingFilters, filterDataOptions, filterSortBy, validateNewFilter, showFilterSyntax, showFilterError} from './openbexi_timeline_filters.js';
import {TimelineViewport} from './openbexi_timeline_viewport.js';
import {TimelinePerspective} from './openbexi_timeline_perspective.js';
import {TimelineRecordVisuals} from './openbexi_timeline_record_visuals.js';
import {createTimelineHelp} from './openbexi_timeline_help.js';
import {validateDemoModel, validateLegacyModel} from './openbexi_timeline_model_validation.js';
import {projectOverviewSessions, renderOverviewSessions, updateOverviewViewport} from './openbexi_timeline_overview.js';
import {bandTimeToPixel, bandPixelToTime} from './openbexi_timeline_scale.js';
import {syncOverviewPanel} from './openbexi_timeline_overview_panel.js';
import {prepareBandSurface, syncBandSurfaces, drawSecondaryTicks} from './openbexi_timeline_band_surface.js';
import {dateAxisHeight, configureDateAxes} from './openbexi_timeline_paging.js';
import {syncCurrentTime} from './openbexi_timeline_current_time.js';
import {parseTimelineData, parseTimelineDate, formatTimelineDate, searchTimelineData,
    prepareStaticBands, layoutStaticSessions, positionPackedBands, timelineValueToTime, formatTimelineValue} from './openbexi_timeline_data.js';

const ob_MAX_SCENES = 3;
const ob_timelines = [];
const requestPanFrame = callback => window.requestAnimationFrame ? window.requestAnimationFrame(callback) :
    window.setTimeout(() => callback(window.performance.now()), 16);
const cancelPanFrame = frame => {
    if (frame === undefined) return;
    if (window.cancelAnimationFrame) window.cancelAnimationFrame(frame);
    else window.clearTimeout(frame);
};


window.get_ob_timeline = function (ob_timeline_name) {
    for (let i = 0; ob_timelines.length; i++) {
        if (ob_timelines[i].name === ob_timeline_name)
            return ob_timelines[i];
    }
    return null;
}

class ResourceTracker {
    constructor() {
        this.resources = new Set();
    }

    track(resource) {
        if (resource.dispose || resource instanceof THREE.Object3D) {
            this.resources.add(resource);
        }
        return resource;
    }

    dispose(retain) {
        for (const resource of this.resources) {
            if (resource === retain) continue;
            if (resource instanceof THREE.Object3D) {
                if (resource.parent) {
                    resource.parent.remove(resource);
                }
            }
            // SpriteText owns its canvas texture. Its text setter replaces the
            // map as ticks scroll, so release the current one at teardown.
            if (resource instanceof SpriteText) {
                resource.material.map?.dispose();
                resource.material.dispose();
            }
            if (resource.dispose && typeof resource.dispose === "function") {
                try {
                    resource.dispose();
                } catch (err) {
                    // Handle any potential errors during resource disposal
                }
            }
        }
        this.resources.clear();
        if (retain) this.resources.add(retain);
    }
}

function OB_TIMELINE(options = {}) {

    let namespace = "";
    this.setHbdsNamespace=value=>{this.hbdsNamespace=String(value||'');namespace=encodeURIComponent(this.hbdsNamespace);};
    const repaintTextures = () => {
        if (this.textureRenderFrame !== undefined) return;
        this.textureRenderFrame = requestPanFrame(() => {
            delete this.textureRenderFrame;
            for (let index = 0; index < (this.ob_scene?.length || 0); index++) {
                const scene = this.ob_scene[index];
                if (scene?.ob_renderer && scene.ob_camera) this.ob_render(index);
            }
        });
    };
    this.iconTextures = new TimelineTextureCache(new THREE.TextureLoader(), repaintTextures);
    this.backgroundTextures = new TimelineBackgroundTextureCache(new THREE.TextureLoader(), repaintTextures);

    OB_TIMELINE.prototype.get_synced_time = function () {
        if (this.staticData) return parseTimelineDate(this.date);
        if (this.ob_results?.remoteData) {
            return this.date === 'current_time' || this.date === 'Date.now()' ? Date.now() : parseTimelineDate(this.date);
        }
        try {
            if (this.date === "current_time" || this.date === "Date.now()") {
                return this.timeZone === "UTC" ? this.getUTCTime(Date.now()) : Date.now();
            } else if (this.date.length === 4) {
                return this.getUTCFullYearTime(parseInt(this.date));
            } else {
                return this.getUTCTime(Date.parse(this.date));
            }
        } catch (err) {
            timelineTrace('WARNING', "get_synced_time(): Invalid timeline date - set to default: current date");
            return this.timeZone === "UTC" ? this.getUTCTime(Date.now()) : Date.now();
        }
    };

    OB_TIMELINE.prototype.get_current_time = function () {
        if (this.staticData || this.ob_results?.remoteData) return Date.now();
        return this.timeZone === "UTC" ? this.getUTCTime(Date.now()) : Date.now();
    };

    OB_TIMELINE.prototype.reset_synced_time = function (ob_case, ob_scene_index) {
        if (ob_case === 're_sync' && this.ob_results) {
            this.ob_results.ranges.clear();
            this.ob_results.scaleEngaged = this.ob_results.state.auto;
        }
        // Explicit date/search navigation supersedes an unrebuilt static pan.
        if (this.ob_scene?.[ob_scene_index]) {
            this.ob_scene[ob_scene_index].cancelPan?.();
            delete this.ob_scene[ob_scene_index].ob_pan_time;
        }
        clearInterval(this.ob_interval_clock);
        try {
            if (ob_case === "new_view") {
                this.ob_scene.sync_time = this.ob_markerDate.getTime();
                this.ob_scene[ob_scene_index].date = new Date(this.ob_scene.sync_time);
                this.ob_scene[ob_scene_index].offset = this.ob_scene[ob_scene_index].width;
                this.set_bands(ob_scene_index);
                this.update_bands_MinDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
                this.update_bands_MaxDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
            } else if (ob_case === "new_sync") {
                this.ob_set_scene(ob_scene_index);
                this.ob_scene_init(ob_scene_index);
                this.setGregorianUnitLengths(ob_scene_index);
                this.ob_scene.sync_time = this.get_synced_time();
                this.ob_scene[ob_scene_index].date = new Date(this.ob_scene.sync_time);
                this.set_bands(ob_scene_index);
                this.update_bands_MinDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
                this.update_bands_MaxDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
                //this.ob_scene[ob_scene_index].minDate = this.iniMinDate;
                //this.ob_scene[ob_scene_index].maxDate = this.iniMaxDate;
            } else if (ob_case === "re_sync") {
                this.ob_set_scene(ob_scene_index);
                this.ob_scene_init(ob_scene_index);
                this.setGregorianUnitLengths(ob_scene_index);
                this.ob_scene.sync_time = this.get_synced_time();
                this.ob_scene[ob_scene_index].date = new Date(this.ob_scene.sync_time);
                this.set_bands(ob_scene_index);
                this.update_bands_MinDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
                this.update_bands_MaxDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
            } else if (ob_case === "new_search") {
                this.ob_scene.sync_time = this.ob_markerDate.getTime();
            } else if (ob_case === "new_calendar_date") {
                this.first_sync = true;
                const calendarTime = this.staticData ? parseTimelineDate(this.ob_scene[ob_scene_index].date_cal) : Date.parse(this.ob_scene[ob_scene_index].date_cal);
                if (this.timeZone === "UTC" && !this.ob_results?.remoteData)
                    this.ob_scene.sync_time =
                        this.getUTCTime(calendarTime);
                else
                    this.ob_scene.sync_time = calendarTime;
                this.ob_scene[ob_scene_index].date = this.ob_scene[ob_scene_index].date_cal;
                this.set_bands(ob_scene_index);
                this.update_bands_MinDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
                this.update_bands_MaxDate(ob_scene_index, this.ob_scene[ob_scene_index].date);
            } else {
                this.ob_scene.sync_time = this.ob_markerDate.getTime();
            }
        } catch (err) {
            timelineTrace('WARNING', "reset_synced_time(): Exception - Cannot sync time");
            if (this.timeZone === "UTC")
                this.ob_scene.sync_time = this.getUTCTime(Date.now());
            else
                this.ob_scene.sync_time = Date.now();
        }
    };

    OB_TIMELINE.prototype.ob_get_url_head = function () {
        this.data_head = this.data.split("?");
        if (this.data.match(/_sse/))
            return this.data_head[0].replace(this.data_default_port, this.data_sse_port).split("?");
        else
            return this.data_head[0].replace("63342", this.data_default_port).split("?");
    };

    OB_TIMELINE.prototype.getTimeZone = function () {
        this.timeZoneOffset = new Date().getTimezoneOffset();
        this.timeZone = "";
        if (this.date.includes("UTC"))
            this.timeZone = "UTC";
        if (this.params[0].timeZone === "UTC")
            this.timeZone = this.params[0].timeZone;
    };

    OB_TIMELINE.prototype.ob_init = function () {
        // Set all timeline parameters:
        if (this.ob_user_name === undefined)
            this.getLocalStorage();
        this.name = this.params[0].name;
        this.date = this.params[0].date;
        this.timeZone = this.params[0].timeZone;
        this.data_default_port = this.params[0].data_default_port;
        this.data_sse_port = this.params[0].data_sse_port;
        this.data = this.params[0].data.replace("data_default_port",
            this.data_default_port).replace("data_sse_port", this.data_sse_port);
        if (this.params[0].title !== undefined)
            this.title = this.params[0].title;
        else
            this.title = "";
        // -- set time zone --
        this.getTimeZone();
        this.camera = this.params[0].camera;
        this.descriptor = this.params[0].descriptor;
        this.top = parseInt(this.params[0].top);
        this.left = parseInt(this.params[0].left);
        this.width = parseInt(this.params[0].width);
        this.height = parseInt(this.params[0].height);
        try {
            this.backgroundColor = this.params[0].backgroundColor;
            if (this.backgroundColor === undefined)
                this.backgroundColor = this.params[0].color;
        } catch (e) {
            this.backgroundColor = "#ffffff";
        }
        this.fontSize = this.params[0].fontSize;
        if (this.fontSize !== undefined && !isNaN(this.fontSize)) {
            try {
                this.fontSizeInt = this.params[0].fontSize.replace("px", "");
            } catch (e) {
                this.fontSizeInt = this.params[0].fontSize;
            }
            this.fontSize = this.fontSizeInt + "px";
        } else {
            this.fontSize = "12px";
            this.fontSizeInt = "12";
        }
        if (this.params[0].fontFamily === undefined) {
            this.fontFamily = 'Arial';
        } else {
            this.fontFamily = this.params[0].fontFamily;
        }
        if (this.params[0].fontStyle === undefined) {
            this.fontStyle = 'Normal';
        } else {
            this.fontStyle = this.params[0].fontStyle;
        }
        if (this.params[0].fontWeight === undefined) {
            this.fontWeight = 'Normal';
        } else {
            this.fontWeight = this.params[0].fontWeight;
        }
    }
    OB_TIMELINE.prototype.ob_scene_init = function (ob_scene_index) {
        // Set all timeline scene parameters:
        //this.ob_scene[ob_scene_index].multiples = 45;
        this.ob_scene[ob_scene_index].multiples = 22;
        this.ob_scene[ob_scene_index].increment = 20;

        if (this.ob_scene[ob_scene_index].ob_filter_name === undefined)
            this.ob_scene[ob_scene_index].ob_filter_name = "ALL";
        if (this.ob_scene[ob_scene_index].ob_filter_value === undefined)
            this.ob_scene[ob_scene_index].ob_filter_value = "";
        if (this.ob_scene[ob_scene_index].ob_search_value === undefined)
            this.ob_scene[ob_scene_index].ob_search_value = "";
        this.regex = "^(?=.*(?:--|--))(?!.*(?:--|--)).*$";

        this.ob_scene[ob_scene_index].ob_camera_type = this.camera;
        this.ob_scene[ob_scene_index].ob_pos_camera_y = this.ob_scene[ob_scene_index].ob_height / 2;
        if (this.ob_scene[ob_scene_index].ob_height > 2000) {
            this.ob_scene[ob_scene_index].ob_pos_camera_x = -1500;
        } else if (this.ob_scene[ob_scene_index].ob_height > 1000) {
            this.ob_scene[ob_scene_index].ob_pos_camera_x = -1000;
        } else {
            this.ob_scene[ob_scene_index].ob_pos_camera_x = -100;
        }
        this.ob_scene[ob_scene_index].ob_pos_camera_z = this.ob_scene[ob_scene_index].ob_height / 2;

        this.ob_scene[ob_scene_index].ob_far = 50000;
        this.ob_scene[ob_scene_index].ob_near = 1;
        this.ob_scene[ob_scene_index].ob_fov = 70;
        this.ob_scene[ob_scene_index].ob_lookAt_x = 0;
        this.ob_scene[ob_scene_index].ob_lookAt_y = this.ob_scene[ob_scene_index].ob_height / 2;
        this.ob_scene[ob_scene_index].ob_lookAt_z = 0;

        this.ob_scene[ob_scene_index].descriptor = this.descriptor;
        this.ob_scene[ob_scene_index].center = "center";
        this.ob_scene[ob_scene_index].font_align = "right";

        // -- set timeline top --
        try {
            if (this.top !== undefined && !isNaN(this.top)) {
                this.ob_scene[ob_scene_index].top = this.top;
            } else {
                timelineTrace('INFO', "ob_scene_init(): timeline top not defined - set to default : 0");
                this.top = 0;
                this.ob_scene[ob_scene_index].top = this.top;
            }
        } catch (err) {
            timelineTrace('WARNING', "ob_scene_init(): Wrong timeline top - set to default : 0");
            this.ob_scene[ob_scene_index].top = 0;
        }

        // -- set timeline height --
        try {

            if (this.height !== undefined && !isNaN(this.height)) {
                this.ob_scene[ob_scene_index].ob_height = parseInt(this.height);
            } else {
                timelineTrace('INFO', "ob_scene_init(): timeline height not defined - set to default : 800");
                this.height = 800;
                this.ob_scene[ob_scene_index].ob_height = this.height;
            }
        } catch (err) {
            timelineTrace('WARNING', "ob_scene_init(): Wrong timeline height - set to default : 800");
            this.ob_scene[ob_scene_index].ob_height = 800;
        }

        // -- set timeline width --
        try {
            if (this.width !== undefined && !isNaN(this.width)) {
                this.ob_scene[ob_scene_index].width = this.width;
            } else {
                timelineTrace('INFO', "ob_scene_init(): timeline width not defined - set to default : 800");
                this.width = 1350;
                this.ob_scene[ob_scene_index].width = this.width;
            }
        } catch (err) {
            timelineTrace('WARNING', "ob_scene_init(): Wrong timeline width - set to default : 800");
            this.ob_scene[ob_scene_index].width = 800;
        }
        // -- set timeline left --
        try {
            if (this.left !== undefined && !isNaN(this.left)) {
                this.ob_scene[ob_scene_index].left = this.left;
            } else {
                timelineTrace('INFO', "ob_scene_init(): timeline left not defined - set to default : 0");
                this.left = 0;
                this.ob_scene[ob_scene_index].left = this.left;
            }
        } catch (err) {
            timelineTrace('WARNING', "ob_scene_init(): Wrong timeline width - set to default : 0");
            this.ob_scene[ob_scene_index].left = 0;
        }
    };

    OB_TIMELINE.prototype.ob_apply_timeline_info = function (ob_scene_index) {
        if (this.ob_viewport) { this.ob_viewport.applySettings(); return; }
        this.top = parseInt(document.getElementById(this.name + "_top").value);
        this.left = parseInt(document.getElementById(this.name + "_left").value);
        this.height = parseInt(document.getElementById(this.name + "_height").value);
        this.width = parseInt(document.getElementById(this.name + "_width").value);
        this.update_scene(ob_scene_index, this.header, this.params, this.ob_scene[ob_scene_index].bands,
            this.ob_scene[ob_scene_index].model, this.ob_scene[ob_scene_index].sessions,
            this.ob_scene[ob_scene_index].ob_camera_type, null, false);
    };

    OB_TIMELINE.prototype.ob_apply_timeline_sorting = function (ob_scene_index) {
        if (this.ob_results?.loading) return;
        const scene = this.ob_scene[ob_scene_index];
        this.ob_sortBy = document.getElementById('ob_sort_by')?.value || 'NONE';
        const legend = document.getElementById(this.name + '_setting')?.querySelector('[data-filter-sorting] legend');
        if (legend) legend.textContent = 'Timeline sorting by ' + this.ob_sortBy;
        scene.cancelPan?.();
        if (this.ob_results?.supported) {
            this.ob_results.captureRanges();
            this.ob_results.regroupRange = this.ob_results.ranges.get(scene.bands.find(b => !b.name.includes('overview_'))?.name);
            this.ob_results.navigationMap = this.ob_results.map;
            this.ob_results.scaleEngaged = true;
            this.ob_results.request();
        } else {
            scene.bands[0].model[0].sortBy = this.ob_sortBy;
            this.update_scene(ob_scene_index, this.header, this.params, this.ob_scene[ob_scene_index].bands,
                this.ob_scene[ob_scene_index].model, this.ob_scene[ob_scene_index].sessions,
                this.ob_scene[ob_scene_index].ob_camera_type, null, false);
        }
    };
    OB_TIMELINE.prototype.ob_apply_orthographic_camera = function (ob_scene_index) {
        if(this.ob_perspective) {this.ob_perspective.setMode(false);return;}
        this.ob_scene[ob_scene_index].ob_camera_type = "Orthographic";
        this.update_scene(ob_scene_index, this.header, this.params, this.ob_scene[ob_scene_index].bands,
            this.ob_scene[ob_scene_index].model, this.ob_scene[ob_scene_index].sessions,
            this.ob_scene[ob_scene_index].ob_camera_type, null, false);
    };
    OB_TIMELINE.prototype.ob_apply_perspective_camera = function (ob_scene_index) {
        if(this.ob_perspective) {this.ob_perspective.setMode(true);return;}
        this.ob_scene[ob_scene_index].ob_camera_type = "Perspective";
        this.update_scene(ob_scene_index, this.header, this.params, this.ob_scene[ob_scene_index].bands,
            this.ob_scene[ob_scene_index].model, this.ob_scene[ob_scene_index].sessions,
            this.ob_scene[ob_scene_index].ob_camera_type, null, false);
    };
    OB_TIMELINE.prototype.ob_cancel_setting = function (ob_scene_index) {
        this.ob_remove_setting();
        this.update_scene(ob_scene_index, this.header, this.params, this.ob_scene[ob_scene_index].bands,
            this.ob_scene[ob_scene_index].model, this.ob_scene[ob_scene_index].sessions,
            this.ob_scene[ob_scene_index].ob_camera_type, null, false);
    };
    OB_TIMELINE.prototype.ob_add_event = function (ob_scene_index) {
        let title = document.getElementById(this.name + "_addEvent").value;
        let startEventUTC;
        try {
            let startEvent = document.getElementById(this.name + "_start").value;
            startEventUTC = new Date(this.getUTCTime(Date.parse(startEvent))).toString().substring(0, 24) + " UTC";
            if (startEventUTC.includes("Invalid")) return;
        } catch (e) {
            startEventUTC = "";
        }
        let endEventUTC = "";
        try {
            let endEvent = document.getElementById(this.name + "_end").value;
            endEventUTC = new Date(this.getUTCTime(Date.parse(endEvent))).toString().substring(0, 24) + " UTC";
            if (endEventUTC.includes("Invalid")) endEventUTC = "";
        } catch (e) {
            endEventUTC = "";
        }
        let description = document.getElementById(this.name + "_description").value;
        let icon = document.getElementById(this.name + "_icon").value;

        this.data = this.ob_get_url_head(ob_scene_index) +
            "?ob_request=" + "addEvent" +
            "&scene=" + ob_scene_index +
            "&title=" + title +
            "&namespace=" + namespace +
            "&startEvent=" + startEventUTC +
            "&endEvent=" + endEventUTC +
            "&description=" + description +
            "&startDate=" + this.ob_scene[ob_scene_index].minDate +
            "&endDate=" + this.ob_scene[ob_scene_index].maxDate +
            "&icon=" + icon +
            "&filterName=" + encodeURIComponent(this.ob_scene[ob_scene_index].ob_filter_name || '') +
            "&filter=" + encodeURIComponent(this.ob_scene[ob_scene_index].ob_filter_value) +
            "&search=" + this.ob_scene[ob_scene_index].ob_search_value +
            "&timelineName=" + this.name +
            "&userName=" + this.ob_user_name;
        this.load_data(ob_scene_index);
    };

    OB_TIMELINE.prototype.ob_get_all_sorting_options = function (ob_scene_index) {
        if (this.ob_results?.supported) {
            const fields = new Set(filterDataOptions(this, ob_scene_index).fields);
            if (this.ob_sortBy) fields.add(this.ob_sortBy);
            return ['NONE', ...[...fields].filter(field => field !== 'NONE').sort()].map(field => {
                const option = document.createElement('option'); option.value = field; option.textContent = field;
                return option.outerHTML;
            }).join('');
        }
        let ob_build_all_sorting_options = "<option value='" + "NONE" + "'>" + "NONE" + "</option>\n";
        try {
            for (let [key, value] of this.ob_scene[ob_scene_index].model.entries()) {
                if (value !== null) {
                    let value_items = value.toString().split(",");
                    if (value_items.length > 1) {
                        if (key.length < 15 && value_items.length < 15 && value_items[0].length < 15 && typeof value_items[0] === 'string') {
                            ob_build_all_sorting_options += "  <option value='" + key + "'>" + key + " </option>\n";
                        }
                    }
                }
            }
        } catch (err) {
            return "";
        }
        return ob_build_all_sorting_options;
    };

    OB_TIMELINE.prototype.ob_help_filters = function () {
        showFilterSyntax(this);
    };

    OB_TIMELINE.prototype.ob_get_filter_value = function (ob_scene_index, ob_filter_index) {
        const saved=this.ob_filters?.[ob_filter_index];
        const input=document.getElementById("textarea2_"+this.name+"_"+(saved?.name || "new"));
        const value=decodeFilter(input?.value ?? saved?.filter_value ?? '');
        return value.replaceAll("|", "_PIPE_").replaceAll("+", "_PLUS_").replaceAll("%", "_PERC_")
            .replaceAll("(", "_PARL_").replaceAll(")", "_PARR_");
    };


    OB_TIMELINE.prototype.ob_get_filter_name = function (ob_scene_index, ob_filter_index) {
        let ob_filter_name = "";
        try {
            if (this.ob_filters !== undefined && ob_filter_index !== undefined) {
                ob_filter_name = this.ob_filters[ob_filter_index].name;
            } else
                ob_filter_name = document.getElementById("textarea_" + this.name + "_new").value;
            ob_filter_name = ob_filter_name.replaceAll(" ", "_").replace(/[^a-zA-Z0-9_]/g, "");
            return ob_filter_name;
        } catch (err) {
        }
        return ob_filter_name;
    };

    OB_TIMELINE.prototype.ob_add_filters = function (ob_scene_index) {
        this.ob_create_filters(ob_scene_index, undefined, "add_filter");
    };

    OB_TIMELINE.prototype.ob_read_filter = function (ob_scene_index, ob_filter_index) {
        this.ob_load_filters("readFilters", ob_scene_index, ob_filter_index, false);
    };

    OB_TIMELINE.prototype.ob_update_filter = function (ob_scene_index, ob_filter_index) {
        const sorting = document.getElementById("ob_sort_by");
        if (sorting) sorting.value = this.ob_filters[ob_filter_index].sortBy || 'NONE';
        this.ob_load_filters("updateFilter", ob_scene_index, ob_filter_index, false);
    };

    OB_TIMELINE.prototype.ob_save_filter = function (ob_scene_index, ob_filter_index) {
        this.ob_load_filters("saveFilter", ob_scene_index, ob_filter_index, true);
    };

    OB_TIMELINE.prototype.ob_delete_filters = function (ob_scene_index, ob_filter_index) {
        this.ob_load_filters("deleteFilter", ob_scene_index, ob_filter_index, true);
    };

    OB_TIMELINE.prototype.ob_load_filters = function (ob_request, ob_scene_index, ob_filter_index, ob_show) {
        try {
            if(ob_request==='addFilter')validateNewFilter(this,ob_scene_index);
            if (['saveFilter','addFilter','updateFilter'].includes(ob_request))
                compileFilter(this.ob_get_filter_value(ob_scene_index,ob_filter_index));
            showFilterError(this,null);
            if (applyLocalFilterOperation(this, ob_request, ob_filter_index, ob_scene_index)) return;
        } catch (error) { showFilterError(this,error); return; }
        let backgroundColor = "";
        if (this.backgroundColor !== undefined)
            backgroundColor = this.backgroundColor;
        if (this.ob_scene[ob_scene_index].ob_camera_type === undefined)
            this.ob_scene[ob_scene_index].ob_camera_type = "Orthographic";
        let ob_filter_name = this.ob_get_filter_name(ob_scene_index, ob_filter_index);
        let ob_filter_value = this.ob_get_filter_value(ob_scene_index, ob_filter_index);
        let ob_sortBy;
        try {
            if (ob_request === "saveFilter" || ob_request === "addFilter") {
                ob_sortBy = filterSortBy(this,ob_request);
                if (ob_sortBy === "") ob_sortBy = "NONE";
                document.getElementById("ob_sort_by").value = ob_sortBy;
            } else
                ob_sortBy = this.ob_filters[ob_filter_index].sortBy;
        } catch (err) {
            ob_sortBy = "NONE";
        }
        if (this.ob_filters !== undefined && this.ob_filters[ob_filter_index] !== undefined) {
            backgroundColor = this.ob_filters[ob_filter_index].backgroundColor;
        }
        backgroundColor = String(backgroundColor || this.backgroundColor || '#eef1f2').replaceAll("#", "@");

        this.data = this.ob_get_url_head(ob_scene_index) + "?ob_request=" + ob_request +
            "&filterName=" + encodeURIComponent(ob_filter_name || '') +
            "&scene=" + ob_scene_index +
            "&namespace=" + encodeURIComponent(this.hbdsNamespace || namespace) +
            "&timelineName=" + this.name +
            "&title=" + this.title +
            "&backgroundColor=" + backgroundColor +
            "&userName=" + this.ob_user_name +
            "&email=" + this.ob_email_name +
            "&top=" + this.ob_scene[ob_scene_index].top +
            "&left=" + this.ob_scene[ob_scene_index].left +
            "&width=" + this.ob_scene[ob_scene_index].width +
            "&height=" + this.ob_scene[ob_scene_index].height +
            "&camera=" + this.ob_scene[ob_scene_index].ob_camera_type +
            "&sortBy=" + encodeURIComponent(ob_sortBy) +
            "&filter=" + encodeURIComponent(ob_filter_value);
        this.load_data(ob_scene_index);
        this.show_filters = ob_show;
    };

    OB_TIMELINE.prototype.ob_edit_filters = function (ob_scene_index, ob_filter_index) {
        this.ob_create_filters(ob_scene_index, ob_filter_index, "edit_filter");
    };

    OB_TIMELINE.prototype.ob_select_filters = function (ob_scene_index, ob_filter_index) {
        this.ob_create_filters(ob_scene_index, ob_filter_index, "select_filter");
        if (ob_filter_index !== undefined)
            this.ob_update_filter(ob_scene_index, ob_filter_index);
        this.show_filters = true;
    };

    OB_TIMELINE.prototype.ob_get_all_filters = function (ob_scene_index, ob_filter_index, ob_request) {
        let ob_build_all_filters = "<div>";
        ob_build_all_filters += "<table><tr>\n";
        try {
            if (this.ob_filters !== undefined) {
                for (let i = 0; i < this.ob_filters.length; i++) {
                    try {
                        ob_build_all_filters += "<tr>";
                        ob_build_all_filters += "<td>";
                        if (ob_filter_index === i) {
                            ob_build_all_filters += "<label class='ob_filter_checkbox_container'><input type='radio' checked='checked' id=checkbox_" + this.name + "_" + this.ob_filters[i].name + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_select_filters(" + ob_scene_index + "," + i + ")\"><span class='ob_filter_span_checkmark'></span></label>";
                            ob_build_all_filters += "</td><td>";
                            ob_build_all_filters += "<textarea disabled class='ob_filter_name id=textarea_" + this.name + "_" + this.ob_filters[i].name + " rows=' 1' >" + this.ob_filters[i].name + "</textarea>";
                            ob_build_all_filters += "</td><td>";
                            if (ob_request === "edit_filter") {
                                ob_build_all_filters += "<img alt='' class='ob_filter_save' id=save_" + this.name + "_" + this.ob_filters[i].name + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_save_filter(" + ob_scene_index + "," + i + ")\">";
                            } else {
                                ob_build_all_filters += "<img alt='' class='ob_filter_edit' id=edit_" + this.name + "_" + this.ob_filters[i].name + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_edit_filters(" + ob_scene_index + "," + i + ")\">";
                            }
                            ob_build_all_filters += "</td><td>";
                            ob_build_all_filters += "<img alt='' class='ob_filter_delete' alt='' id=delete" + this.name + "_" + this.ob_filters[i].name + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_delete_filters(" + ob_scene_index + "," + i + ")\">";
                        } else {
                            ob_build_all_filters += "<label class='ob_filter_checkbox_container'><input type='radio' id=checkbox_" + this.name + "_" + this.ob_filters[i].name + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_select_filters(" + ob_scene_index + "," + i + ")\"><span class='ob_filter_span_checkmark'></span></label>";
                            ob_build_all_filters += "</td><td>";
                            ob_build_all_filters += "<textarea disabled class='ob_filter_name id=textarea_" + this.name + "_" + this.ob_filters[i].name + " rows=' 1'" + ">" + this.ob_filters[i].name + "</textarea>";
                            ob_build_all_filters += "</td ><td>";
                            ob_build_all_filters += "</td ><td>";
                            ob_build_all_filters += "</td><td>";
                            ob_build_all_filters += "</td ><td>";
                        }
                        ob_build_all_filters += "</td>";
                        ob_build_all_filters += "</tr>";
                        if (ob_request === "edit_filter" && i === ob_filter_index) {
                            ob_build_all_filters += "<tr>";
                            ob_build_all_filters += "<td>";
                            ob_build_all_filters += "</td><td>";
                            ob_build_all_filters += "<textarea class='ob_filter_text' id=textarea2_" + this.name + "_" + this.ob_filters[i].name + " rows='2' >" + this.ob_filters[i].filter_value + "</textarea>";
                            ob_build_all_filters += "</td><td>";
                            ob_build_all_filters += "</td><td>";
                            ob_build_all_filters += "</td>";
                            ob_build_all_filters += "</tr>";
                        }
                    } catch (e) {
                        return "";
                    }
                }
                ob_build_all_filters += "<tr>";
                ob_build_all_filters += "<td>";
                if (ob_filter_index === undefined) {
                    ob_build_all_filters += "<label class='ob_filter_checkbox_container'><input type='radio' checked='checked' id=checkbox_" + this.name + "_" + "new" + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_add_filters(" + ob_scene_index + "," + undefined + ")\"><span class='ob_filter_span_checkmark'></span></label>";
                } else {
                    ob_build_all_filters += "<label class='ob_filter_checkbox_container'><input type='radio' id=checkbox_" + this.name + "_" + "new" + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_select_filters(" + ob_scene_index + ")\"><span class='ob_filter_span_checkmark'></span></label>";
                }
                ob_build_all_filters += "</td><td>";
                if (ob_request === "edit_filter" && ob_filter_index === undefined) {
                    ob_build_all_filters += "<textarea class='ob_filter_name' id=textarea_" + this.name + "_new rows='1' >" + "<Add a new filter>" + "</textarea>";
                } else {
                    ob_build_all_filters += "<textarea disabled class='ob_filter_name' id=textarea_" + this.name + "_new rows='1' >" + "<Add a new filter>" + "</textarea>";
                }
                ob_build_all_filters += "</td><td>";
                if (ob_request === "select_filter" && ob_filter_index === undefined) {
                    ob_build_all_filters += "<img alt='' class='ob_filter_edit' alt='' id=edit_" + "new" + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_edit_filters(" + ob_scene_index + "," + undefined + ")\">";
                }
                if (ob_request === "edit_filter" && ob_filter_index === undefined) {
                    ob_build_all_filters += "<img class='ob_filter_save' alt='' id=save_" + this.name + "_" + "new" + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_save_filter(" + ob_scene_index + "," + undefined + ")\">";
                }
                ob_build_all_filters += "</td><td>";
                ob_build_all_filters += "<img alt='' class='ob_filter_help' alt='' id=help_" + this.name + " onclick=\"get_ob_timeline(\'" + this.name + "\').ob_help_filters(" + ob_scene_index + ")\">";
                ob_build_all_filters += "</td>";
                ob_build_all_filters += "</tr>";
                if (ob_request === "edit_filter" && ob_filter_index === undefined) {
                    ob_build_all_filters += "<tr>";
                    ob_build_all_filters += "<td>";
                    ob_build_all_filters += "</td><td>";
                    ob_build_all_filters += "<textarea class='ob_filter_text' id=textarea2_" + this.name + "_new rows='2' >" + "" + "</textarea>";
                    ob_build_all_filters += "</td><td>";
                    ob_build_all_filters += "</td><td>";
                    ob_build_all_filters += "</td>";
                    ob_build_all_filters += "</tr>";
                }
            }
        } catch (err) {
            return "";
        }
        ob_build_all_filters += "</table>";
        return ob_build_all_filters;
    };


    OB_TIMELINE.prototype.ob_create_filters = function (sceneIndex, filterIndex, request) {
        createFilterPanel(this, sceneIndex, filterIndex, request);
    };

    OB_TIMELINE.prototype.ob_remove_sorting = function () {
        try {
            this.ob_timeline_right_panel.style.visibility = "hidden";
            this.ob_timeline_right_panel.removeChild(document.getElementById(this.name + "_sorting"));
        } catch (err) {
        }
    };
    OB_TIMELINE.prototype.ob_create_setting = function (ob_scene_index) {
        createTimelineSettings(this, ob_scene_index);
    };

    OB_TIMELINE.prototype.ob_remove_setting = function () {
        try {
            this.ob_timeline_right_panel.style.visibility = "hidden";
            this.ob_timeline_right_panel.removeChild(document.getElementById(this.name + "_setting"));
        } catch (err) {
        }
    };

    OB_TIMELINE.prototype.ob_connected = function (ob_scene_index) {
        if (this.ob_start === undefined) return;
        if (!this.staticData) {
            this.ob_start.hidden=this.ob_stop.hidden=false;
            this.ob_stop.removeAttribute('aria-disabled');
        }
        this.ob_start.style.visibility = "visible";
        this.ob_stop.style.visibility = "hidden";
        this.ob_scene[ob_scene_index].connected = true;
        updateFilterAvailability(this);
    };

    OB_TIMELINE.prototype.ob_not_connected = function (ob_scene_index) {
        if (this.ob_start === undefined) return;
        if (!this.staticData) { this.ob_stop.hidden=false; this.ob_stop.removeAttribute('aria-disabled'); }
        this.ob_start.style.visibility = "hidden";
        this.ob_stop.style.visibility = "visible";
        this.ob_scene[ob_scene_index].connected = false;
        updateFilterAvailability(this);
    };

    OB_TIMELINE.prototype.ob_save_user = function (ob_scene_index) {
        this.ob_user_name = document.getElementById(this.name + "_user").value.toLowerCase();
        this.ob_email_name = document.getElementById(this.name + "_email").value.toLowerCase();
        if (this.ob_user_name.replace(/ /g, "") !== "") {
            localStorage.user = JSON.stringify({name: this.ob_user_name.toLowerCase()});
            localStorage.email = JSON.stringify({name: this.ob_email_name.toLowerCase()});
        }
        this.ob_remove_login();
        this.ob_read_filter(ob_scene_index, 0);
    };

    OB_TIMELINE.prototype.ob_cancel_user = function () {
        this.ob_remove_login();
    };

    OB_TIMELINE.prototype.ob_login = function (ob_scene_index) {
        this.ob_remove_descriptor();
        this.ob_remove_calendar();
        this.ob_remove_setting();
        this.ob_remove_sorting();
        this.ob_remove_help();
        this.ob_remove_login();
        try {
            if (document.getElementById(this.name + "_help") !== null) {
                return;
            }
            this.ob_timeline_right_panel.style.visibility = "visible";
            let div = document.createElement("div");
            div.className = "ob_head_panel";
            div.id = this.name + '_login';
            div.innerHTML = "<div style='padding:8px;text-align: center;'>OpenBEXI timeline<\div>\n" +
                "<div class=\"ob_form1\">\n" +
                "<br>" + "<br>" +
                "<form>\n" +
                "<legend><span class='number'></span>User</legend>\n" +
                "<br>" +
                "<input type='label' disabled value='Name :'>\n" +
                "<input type='string' id=" + this.name + "_user value='" + this.ob_user_name.toLowerCase() + "'>\n" +
                "<br>" +
                "<input type='label' disabled value='email :'>\n" +
                "<input type='string' id=" + this.name + "_email value='" + this.ob_email_name.toLowerCase() + "'>\n" +
                "<fieldset>\n" +
                "<br>" + "<br>" +
                "<input type='button' onclick=\"get_ob_timeline(\'" + this.name + "\').ob_save_user(" + ob_scene_index + ");\" value='Save user data' />\n" +
                "<input type='button' onclick=\"get_ob_timeline(\'" + this.name + "\').ob_cancel_user(" + ob_scene_index + ");\" value='Close' />\n" +
                "<fieldset>\n" +
                "</form>\n" +
                "<fieldset>\n" +
                "</div>";

            this.ob_timeline_right_panel.style.top = this.ob_timeline_panel.offsetTop + "px";
            this.ob_timeline_right_panel.style.left = this.ob_timeline_panel.offsetLeft + parseInt(this.ob_timeline_panel.style.width) + "px";
            this.ob_timeline_right_panel.appendChild(div);
        } catch (err) {
        }
    };

    OB_TIMELINE.prototype.ob_remove_login = function () {
        try {
            this.ob_timeline_right_panel.style.visibility = "hidden";
            this.ob_timeline_right_panel.removeChild(document.getElementById(this.name + "_login"));
        } catch (err) {
        }
    };

    OB_TIMELINE.prototype.ob_create_help = function (ob_scene_index) {
        this.ob_remove_descriptor();
        this.ob_remove_calendar();
        this.ob_remove_setting();
        this.ob_remove_sorting();
        this.ob_remove_login();
        try {
            if (document.getElementById(this.name + "_help") !== null) {
                this.ob_remove_help();
                return;
            }
            this.ob_timeline_right_panel.style.visibility = "visible";
            const div = createTimelineHelp(this, ob_scene_index);
            this.helpReady = div.ready;

            this.ob_timeline_right_panel.style.top = this.ob_timeline_panel.offsetTop + "px";
            this.ob_timeline_right_panel.style.left = this.ob_timeline_panel.offsetLeft + parseInt(this.ob_timeline_panel.style.width) + "px";
            this.ob_timeline_right_panel.appendChild(div);
        } catch (err) {
        }
    };

    OB_TIMELINE.prototype.ob_remove_help = function () {
        try {
            this.ob_timeline_right_panel.style.visibility = "hidden";
            this.ob_timeline_right_panel.removeChild(document.getElementById(this.name + "_help"));
        } catch (err) {
        }
    };

    OB_TIMELINE.prototype.ob_start_clock = function (ob_scene_index) {
        if (this.params[0].date !== "current_time" && this.params[0].date !== "Date.now()") {
            clearInterval(this.ob_interval_clock);
            return;
        }

        const currentTime = this.get_current_time();
        const markerTime = Date.parse(this.ob_markerDate.toString());
        const timeDifference = Math.abs(markerTime - currentTime);

        // Check if the time difference is within 10000 seconds (10000,000 milliseconds)
        if (timeDifference > 10000) {
            clearInterval(this.ob_interval_clock);
            return;
        }
        let that_clock = this;
        this.ob_sec_incr = 0;
        try {
            clearInterval(this.ob_interval_clock);
            this.ob_interval_clock = setInterval(function () {
                that_clock.ob_sec_incr++;
                let ob_current_date = new Date(that_clock.get_current_time());
                that_clock.update_time_marker(ob_current_date);
                if (that_clock.ob_sec_incr === 10) {
                    that_clock.ob_sec_incr = 0;
                    that_clock.center_bands(ob_scene_index);
                }
            }, 1000);
        } catch (e) {
        }
    };

    OB_TIMELINE.prototype.ob_create_calendar = function (ob_scene_index, date) {
        if (date === undefined || date === "current_time") date = "now";
        // Scene refreshes must retain the live calendar: its month/date events
        // are dispatched asynchronously, and replacing it can lose a click or
        // restore the previous month while a data batch or resize is finishing.
        if (this.ob_cal && document.getElementById(this.name + '_cal')) {
            this.ob_scene[ob_scene_index].show_calendar = true;
            this.ob_timeline_right_panel.style.visibility = 'visible';
            return;
        }
        this.ob_remove_descriptor();
        this.ob_remove_help();
        this.ob_remove_setting();
        this.ob_remove_sorting();
        this.ob_remove_login();

        try {
            if (document.getElementById(this.name + "_cal") !== null) {
                date = this.ob_scene[ob_scene_index].calendar_browse_date || date;
                this.ob_remove_calendar();
                //return;
            }

            let div = document.createElement("div");
            div.className = "ob_head_panel";
            div.id = this.name + '_calendar_heading';
            div.className = 'ob_side_content';
            div.innerHTML = "<div class='ob_panel_heading'>Calendar</div>";
            const closeCalendar=document.createElement('button'); closeCalendar.type='button'; closeCalendar.textContent='Close';
            closeCalendar.setAttribute('aria-label','Close calendar'); closeCalendar.onclick=()=>this.ob_remove_calendar();
            div.firstChild.append(closeCalendar);
            this.ob_timeline_right_panel.appendChild(div);

            this.ob_timeline_right_panel.style.visibility = "visible";

            this.div_cal = document.createElement("div");
            this.div_cal.id = this.name + "_cal";
            this.div_cal.className = "auto-jsCalendar";
            this.ob_cal = jsCalendar.new(this.div_cal, date, {
                navigator: true,
                navigatorPosition: "both",
                zeroFill: true,
                monthFormat: "MONTH YYYY",
                dayFormat: "DDD",
                firstDayOfTheWeek: "2",
                language: "en"
            });

            let that = this;

            this.ob_cal.onDateClick(function (event, date) {
                if (that.ob_scene[ob_scene_index].ob_interval_move !== undefined)
                    clearInterval(that.ob_scene[ob_scene_index].ob_interval_move);
                const scene=that.ob_scene[ob_scene_index],results=that.ob_results;
                scene.calendar_browse_date=date;
                that.ob_cal.set(date);
                if (results?.supported) {
                    scene.cancelPan?.();results.captureRanges();
                    const band=scene.bands.find(band=>!band.name.includes('overview_'));
                    const range=results.visibleRanges.get(band?.name) || results.ranges.get(band?.name);
                    if (range) {
                        // Calendar cells describe a day in the model's display
                        // offset, independent of the browser's local timezone.
                        const selected=new Date(0);
                        selected.setUTCFullYear(date.getFullYear(),date.getMonth(),date.getDate());
                        selected.setUTCHours(0,0,0,0);
                        const center=selected.getTime()-(Number(that.params[0].displayOffsetMinutes) || 0)*60000;
                        const span=range.to-range.from;
                        scene.date_cal=date;scene.date=new Date(center).toISOString();scene.show_calendar=true;
                        clearInterval(that.ob_interval_clock);
                        results.navigate({from:center-span/2,to:center+span/2},true,{immediate:true});
                        return;
                    }
                }
                that.ob_scene[ob_scene_index].date_cal = date.toString();
                that.reset_synced_time("new_calendar_date", ob_scene_index);
                that.ob_remove_calendar();
                that.ob_scene[ob_scene_index].show_calendar = true;
                if (that.data && (that.data.match(/^(http?):\/\//) || that.data.match(/^(https?):\/\//))) {
                    that.data_head = that.ob_get_url_head(that.ob_scene[ob_scene_index]);
                    that.update_scene(ob_scene_index, that.header, that.params, that.ob_scene[ob_scene_index].bands,
                        that.ob_scene[ob_scene_index].model, that.ob_scene[ob_scene_index].sessions,
                        that.ob_scene[ob_scene_index].ob_camera_type, null, true);
                } else {
                    that.update_scene(ob_scene_index, that.header, that.params, that.ob_scene[ob_scene_index].bands,
                        that.ob_scene[ob_scene_index].model, that.ob_scene[ob_scene_index].sessions,
                        that.ob_scene[ob_scene_index].ob_camera_type, null, false);
                }
            });

            this.ob_cal.onMonthChange(function (event, date) {
                // Browsing months is not a timeline navigation. Remember it
                // separately so background data updates retain the browsed month.
                that.ob_scene[ob_scene_index].calendar_browse_date = date;
                that.ob_scene[ob_scene_index].show_calendar = true;
            });

            this.ob_timeline_right_panel.style.top = this.ob_timeline_panel.offsetTop + "px";
            this.ob_timeline_right_panel.style.left = this.ob_timeline_panel.offsetLeft +
                parseInt(this.ob_timeline_panel.style.width) + "px";

            let ob_add_event_div = document.createElement("div");
            ob_add_event_div.innerHTML = "<br><div style='padding:8px;text-align: left;' class='ob_form1'>\n" +
                "<form>\n" +
                "<fieldset>\n" +
                "<legend><span class='number'> </span><b>Add an event or session:</b></legend>\n" +
                "<input type='label' disabled value='Title:'>\n" +
                "<input type='text' id=" + this.name + "_addEvent value='title1'>\n" +
                "<br>" +
                "<input type='label' disabled value='Start:'>\n" +
                "<input type='datetime-local' id=" + this.name + "_start value=''>\n" +
                "<br>" +
                "<input type='label' disabled value='End:'>\n" +
                "<input type='datetime-local' id=" + this.name + "_end value=''>\n" +
                "<br>" +
                "<input type='label' disabled value='Description:'>\n" +
                "<input type='text' id=" + this.name + "_description value=''>\n" +
                "<br>" +
                "<input type='label' disabled value='Icon:'>\n" +
                "<input type='text' id=" + this.name + "_icon value=''>\n" +
                "<br>" +
                "</fieldset>\n" +
                "<br>" +
                "<input type='button' onclick=\"get_ob_timeline('" + this.name + "').ob_add_event(" + ob_scene_index + ");\" value='Add' />\n" +
                "<input type='button' onclick=\"get_ob_timeline('" + this.name + "').ob_cancel_setting(" + ob_scene_index + ");\" value='Close' />\n" +
                "<fieldset>\n" +
                "</form>\n" +
                "<div class='ob_gui_iframe_container2' id='" + this.name + "_gui_iframe_container2' style='position:absolute;'> </div>\n" +
                "</div>";

            if (!this.staticData) this.div_cal.appendChild(ob_add_event_div);
            this.ob_timeline_right_panel.appendChild(this.div_cal);
            this.ob_scene[ob_scene_index].date_cal = date === "now" ? new Date() : date;
            this.ob_scene[ob_scene_index].calendar_browse_date = this.ob_scene[ob_scene_index].date_cal;
            this.ob_scene[ob_scene_index].show_calendar = true;
        } catch (err) {
            // Handle the error if needed
        }
    };

    OB_TIMELINE.prototype.ob_remove_calendar = function () {
        for (const scene of this.ob_scene || []) {
            if (scene) scene.show_calendar = false;
        }
        document.getElementById(this.name + '_calendar_heading')?.remove();
        try {
            this.ob_timeline_right_panel.style.visibility = "hidden";
            this.ob_timeline_right_panel.removeChild(document.getElementById(this.name + "_cal"));
        } catch (err) {
        }
    };

    OB_TIMELINE.prototype.ob_read_descriptor = function (index, id, start, namespace) {
        const record=String(this.ob_descriptor_record?.id)===String(id)?this.ob_descriptor_record:{id,start,namespace,data:{}};
        if (this.staticData) return renderDescriptor(this,index,record);
        return loadDescriptor(this,index,record);
    };

    OB_TIMELINE.prototype.ob_open_descriptor = function (index, record) {
        if (!record) return;
        if(record.cluster) {this.ob_results?.explorer.expandCluster(record.cluster);return;}
        this.ob_results?.explorer.interrupt();
        if (record.matchKey && this.ob_results) {
            this.ob_results.selectActivity(record.matchKey);
            this.ob_results.updateUI();
            this.ob_render(index);
        }
        this.ob_remove_help();this.ob_remove_calendar();this.ob_remove_setting();
        this.ob_remove_sorting();this.ob_remove_login();
        this.ob_descriptor_record=record;
        if (this.staticData) {cancelDescriptor(this);this.ob_createDescriptor(index,record);}
        else loadDescriptor(this,index,record);
        this.ob_results?.focusRecord(record);
    };

    OB_TIMELINE.prototype.ob_remove_descriptor = function () {
        cancelDescriptor(this);
        document.getElementById(this.name+'_descriptor')?.remove();
        if (this.ob_timeline_right_panel) this.ob_timeline_right_panel.style.visibility='hidden';
    };

    OB_TIMELINE.prototype.ob_createDescriptor = function (index, record) {
        return renderDescriptor(this,index,record);
    };

    OB_TIMELINE.prototype.ob_sync_overview_control = function () {
        if (!this.ob_view || !this.ob_no_view) return;
        const hasOverview = this.bands?.some(band => band.name.includes('overview_')) ||
            (!this.staticData && !this.ob_results?.remoteData);
        const table = this.ob_views?.mode === 'table';
        const visible = hasOverview && this.ob_visible_view && !table;
        for (const [icon, active] of [[this.ob_view, visible], [this.ob_no_view, !visible]]) {
            icon.hidden = false;
            icon.style.visibility = active ? 'visible' : 'hidden';
            icon.tabIndex = active ? 0 : -1;
            icon.setAttribute('aria-disabled', String(!hasOverview || table));
            icon.setAttribute('aria-expanded', String(Boolean(visible)));
            icon.title = !hasOverview ? 'This model has no Overview band' : table ?
                'Switch to Timeline or Split view to show Overview' : visible ? 'Hide Overview' : 'Show Overview';
        }
    };

    OB_TIMELINE.prototype.ob_createTimelineHeader = function (ob_scene_index) {
        let that2 = this;
        this.ob_timeline_header = document.getElementById(this.name + "_header");
        if (this.ob_timeline_header === null || this.ob_timeline_header === undefined) {
            this.ob_timeline_header = document.createElement("div");
            this.ob_timeline_header.className = "ob_head_panel";
            this.ob_timeline_header.style.position = "absolute";
            this.ob_timeline_header.id = this.name + "_header";
            //this.ob_timeline_header.innerText = this.name;
            this.ob_timeline_panel.appendChild(this.ob_timeline_header);
            this.ob_timeline_header.onmousedown = function (event) {
                if (that2.ob_viewport || event.button !== 0 || event.target.closest('button,input,select,textarea,summary,a,img,[role="button"]')) return;
                that2.moving = true;
                // get the mouse cursor position at startup:
                that2.pos3 = event.clientX;
                that2.pos4 = event.clientY;
            };
            this.ob_timeline_header.onmousemove = function (event) {
                if (that2.moving !== true) return;
                that2.ob_timeline_header.style.cursor = "move";
                that2.ob_remove_help();
                that2.ob_remove_calendar();
                that2.ob_remove_descriptor();
                that2.ob_remove_setting();
                that2.ob_remove_login();
                that2.pos1 = that2.pos3 - event.clientX;
                that2.pos2 = that2.pos4 - event.clientY;
                that2.pos3 = event.clientX;
                that2.pos4 = event.clientY;
                that2.ob_timeline_panel.style.top = that2.ob_timeline_panel.offsetTop - that2.pos2 + "px";
                that2.ob_timeline_panel.style.left = that2.ob_timeline_panel.offsetLeft - that2.pos1 + "px";
                that2.ob_timeline_panel_resizer.style.top = (that2.ob_timeline_panel.offsetHeight - 8) + "px";
                that2.ob_timeline_panel_resizer.style.left = (that2.ob_timeline_panel.offsetWidth - 8) + "px";
            };
            this.ob_timeline_header.onmouseup = function () {
                that2.moving = false;
                //that2.ob_timeline_header.style.zIndex = "0";
            };
            this.ob_timeline_header.onmouseout = function () {
                that2.moving = false;
                that2.ob_timeline_header.style.cursor = "default";
                //that2.ob_timeline_header.style.zIndex = "0";
            };

            // Build header menu
            this.ob_start = document.createElement("IMG");
            this.ob_start.className = "ob_start";
            this.ob_start.alt = "Connected to server";
            this.ob_start.style.left = "5px";
            this.ob_start.style.height = 32 + "px";
            this.ob_start.style.width = 32 + "px";
            this.ob_start.onclick = function () {
                if (that2.ob_scene[ob_scene_index].ob_interval_move !== undefined)
                    clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                that2.moving = false;
                that2.ob_login(ob_scene_index);
            };
            this.ob_start.onmousemove = function () {
                that2.moving = false;
                that2.ob_start.style.cursor = "pointer";
            };

            this.ob_stop = document.createElement("IMG");
            this.ob_stop.className = "ob_stop";
            this.ob_stop.alt = "Not connected to server";
            this.ob_stop.style.left = "5px";
            this.ob_stop.style.height = 32 + "px";
            this.ob_stop.style.width = 32 + "px";
            this.ob_stop.onclick = function () {
                if (that2.ob_results?.loading || that2.ob_results?.fetching) { that2.ob_results.cancelLoad(); return; }
                if (that2.staticData) return;
                if (!that2.ob_scene[ob_scene_index].connected && that2.first_sync) {
                    that2.data = that2.ob_get_url_head(ob_scene_index);
                    that2.ob_read_filter(ob_scene_index, 0);
                    return;
                }
                that2.ob_scene[ob_scene_index].cancelPan?.();
                if (that2.ob_scene[ob_scene_index].ob_interval_move !== undefined)
                    clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                that2.moving = false;
                that2.ob_login();
            };
            this.ob_stop.onmousemove = function () {
                that2.moving = false;
                that2.ob_stop.style.cursor = "pointer";
            };

            this.ob_calendar = document.createElement("IMG");
            this.ob_calendar.className = "ob_calendar";
            this.ob_calendar.alt = "Calendar browser";
            this.ob_calendar.style.left = "47px";
            this.ob_calendar.style.height = 32 + "px";
            this.ob_calendar.style.width = 32 + "px";
            this.ob_calendar.onclick = function () {
                that2.moving = false;
                that2.ob_create_calendar(ob_scene_index, that2.ob_markerDate);
            };
            this.ob_calendar.onmousemove = function () {
                that2.moving = false;
                that2.ob_calendar.style.cursor = "pointer";
            };

            this.ob_sync = document.createElement("IMG");
            this.ob_sync.className = "ob_sync";
            this.ob_sync.alt = "Go to current time";
            this.ob_sync.title = "Resync — center the current date and time";
            this.ob_sync.style.left = "89px";
            this.ob_sync.style.height = 32 + "px";
            this.ob_sync.style.width = 32 + "px";
            this.ob_sync.onclick = function () {
                that2.ob_scene.sync_view = true;
                if (that2.ob_scene[ob_scene_index].ob_interval_move !== undefined)
                    clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                that2.moving = false;
                that2.first_sync = undefined;
                clearInterval(that2.ob_interval_clock);
                const results=that2.ob_results,scene=that2.ob_scene[ob_scene_index];
                if(results?.supported) {
                    scene.cancelPan?.();results.captureRanges();
                    const range=results.visibleRanges.values().next().value || results.ranges.values().next().value || results.domain;
                    const now=Date.now(),span=range.to-range.from;
                    results.explorer.interrupt();results.explorer.suppressed=true;results.explorer.message='';
                    results.navigationMap=null;
                    results.navigate({from:now-span/2,to:now+span/2},true,{immediate:true,centerBounds:{from:now,to:now}});
                    return;
                }
                that2.date='current_time';
                that2.reset_synced_time("new_sync", ob_scene_index);
                that2.update_scene(ob_scene_index, that2.header, that2.params, that2.ob_scene[ob_scene_index].bands,
                    that2.ob_scene[ob_scene_index].model, that2.ob_scene[ob_scene_index].sessions,
                    that2.ob_scene[ob_scene_index].ob_camera_type, null, false);
            };
            this.ob_sync.onmousemove = function () {
                that2.moving = false;
                that2.ob_sync.style.cursor = "pointer";
            };

            this.ob_filter = document.createElement("IMG");
            this.ob_filter.className = "ob_filter";
            this.ob_filter.alt = "Sorting and filtering";
            this.ob_filter.style.left = "131px";
            this.ob_filter.style.height = 32 + "px";
            this.ob_filter.style.width = 32 + "px";
            this.ob_filter.onclick = function () {
                that2.moving = false;
                that2.ob_settings.style.zIndex = "9999";
                if (that2.ob_scene[ob_scene_index].ob_interval_move !== undefined)
                    clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                that2.ob_create_filters(ob_scene_index, undefined, "select_filter");
            };
            this.ob_filter.onmousemove = function () {
                that2.moving = false;
                that2.ob_filter.style.cursor = "pointer";
            };

            this.ob_search = document.createElement("IMG");
            this.ob_search.className = "ob_search";
            this.ob_search.alt = "Sessions&Events search";
            this.ob_search.style.left = "173px";
            this.ob_search.style.height = 32 + "px";
            this.ob_search.style.width = 32 + "px";
            this.ob_search.onclick = function () {
                that2.moving = false;
                that2.ob_settings.style.zIndex = "9999";
                that2.reset_synced_time("new_search", ob_scene_index);
                clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                that2.ob_scene[ob_scene_index].ob_search_value = that2.ob_search_input.value;
                that2.update_scene(ob_scene_index, that2.header, that2.params,
                    that2.ob_scene[ob_scene_index].bands, that2.ob_scene[ob_scene_index].model,
                    that2.ob_scene[ob_scene_index].sessions, that2.ob_scene[ob_scene_index].ob_camera_type, null, true);
            };
            this.ob_search.onmousemove = function () {
                that2.moving = false;
                that2.ob_search.style.cursor = "pointer";
            };

            this.ob_marker = document.createElement("IMG");
            this.ob_marker.className = "ob_marker";
            this.ob_marker.alt = "";
            this.ob_marker.style.zIndex = "10";
            this.ob_marker.style.height = 20 + "px";
            this.ob_marker.style.width = 16 + "px";
            this.ob_marker.style.visibility = "visible";

            this.ob_time_marker = document.createElement("DIV");
            this.ob_time_marker.id = this.name + "_time_marker";
            this.ob_time_marker.className = "ob_time_marker";
            this.ob_time_marker.style.zIndex = "10";
            this.ob_time_marker.style.visibility = "visible";

            this.ob_view = document.createElement("IMG");
            this.ob_no_view = document.createElement("IMG");
            this.ob_view.className = "ob_view";
            this.ob_no_view.className = "ob_no_view";
            this.ob_view.alt = "Overview";
            this.ob_no_view.alt = "No overview";
            this.ob_view.style.visibility = "hidden";
            this.ob_no_view.style.visibility = "visible";
            this.ob_view.style.zIndex = "10";
            this.ob_no_view.style.zIndex = "10";
            this.ob_view.style.height = 32 + "px";
            this.ob_no_view.style.height = 32 + "px";
            this.ob_view.style.width = 32 + "px";
            this.ob_no_view.style.width = 32 + "px";
            this.ob_view.onclick = this.ob_no_view.onclick = function () {
                that2.moving = false;
                const scene = that2.ob_scene[ob_scene_index];
                clearInterval(scene.ob_interval_move);
                scene.cancelPan?.();
                const focused = document.activeElement === that2.ob_view || document.activeElement === that2.ob_no_view;
                that2.ob_visible_view = !that2.ob_visible_view;
                that2.ob_sync_overview_control();
                if (focused) (that2.ob_visible_view ? that2.ob_view : that2.ob_no_view).focus({preventScroll:true});
                // Visibility is presentation state. A cached/unchanged server
                // response need not rebuild the scene, so repaint it directly.
                that2.update_scene(ob_scene_index, that2.header, that2.params,
                    scene.bands, scene.model, scene.sessions, scene.ob_camera_type, null, false);
                if (that2.ob_loader?.navigation?.enabled) that2.ob_loader.navigationChanged();
            };
            this.ob_view.onmousemove = function () {
                that2.moving = false;
                that2.ob_view.style.cursor = "pointer";
            };
            this.ob_no_view.onmousemove = function () {
                that2.moving = false;
                that2.ob_no_view.style.cursor = "pointer";
            };

            this.ob_3d = document.createElement("IMG");
            this.ob_3d.className = "ob_3d";
            this.ob_3d.alt = "2D or 3D view";
            this.ob_3d.title = "2D or 3D view — in 3D, Shift + drag rotates the view";
            this.ob_3d.style.zIndex = "10";
            this.ob_3d.style.height = 32 + "px";
            this.ob_3d.style.width = 32 + "px";
            this.ob_3d.onmouseenter = function (e) {
            };
            this.ob_3d.onclick = function () {
                that2.moving = false;
                that2.ob_3d.style.zIndex = "9999";
                clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                if (that2.ob_scene[ob_scene_index].ob_camera_type === "Perspective") {
                    get_ob_timeline(that2.name).ob_apply_orthographic_camera(ob_scene_index);
                    that2.ob_camera_type = "Orthographic";
                    that2.ob_3d.className = "ob_3d";
                } else {
                    get_ob_timeline(that2.name).ob_apply_perspective_camera(ob_scene_index);
                    that2.ob_scene[ob_scene_index].ob_camera_type = "Perspective";
                    that2.ob_3d.className = "ob_2d";
                }
            };
            this.ob_3d.onmousemove = function () {
                that2.moving = false;
                that2.ob_3d.style.cursor = "pointer";
            };

            this.ob_settings = document.createElement("IMG");
            this.ob_settings.className = "ob_settings";
            this.ob_settings.alt = "Settings";
            this.ob_settings.style.zIndex = "10";
            this.ob_settings.style.height = 32 + "px";
            this.ob_settings.style.width = 32 + "px";
            this.ob_settings.onmouseenter = function (e) {
            };
            this.ob_settings.onclick = function () {
                that2.moving = false;
                that2.ob_settings.style.zIndex = "9999";
                clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                that2.ob_create_setting(ob_scene_index);
            };
            this.ob_settings.onmousemove = function () {
                that2.moving = false;
                that2.ob_settings.style.cursor = "pointer";
            };

            this.ob_help = document.createElement("IMG");
            this.ob_help.className = "ob_help";
            this.ob_help.alt = "Help";
            this.ob_help.setAttribute('role', 'button');
            this.ob_help.tabIndex = 0;
            this.ob_help.onkeydown = function (event) {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    this.click();
                }
            };
            this.ob_help.style.height = 32 + "px";
            this.ob_help.style.width = 32 + "px";
            this.ob_help.onclick = function () {
                clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                that2.moving = false;
                that2.ob_create_help(ob_scene_index);
            };
            this.ob_help.onmousemove = function () {
                that2.moving = false;
                that2.ob_help.style.cursor = "pointer";
            };

            this.ob_search_input = document.createElement("INPUT");
            this.ob_search_input.id = this.name + "_label";
            this.ob_search_input.type = "search";
            this.ob_search_label = document.createElement("label");
            this.ob_search_label.setAttribute("for", this.ob_search_input.id);
            this.ob_search_input.className = "ob_search_input";
            this.ob_search_input.style.left = "214px";
            this.ob_search_input.onmousemove = function () {
                that2.moving = false;
                that2.ob_search_input.style.cursor = "default";
            };
            this.ob_search_input.onkeydown = function (event) {
                if (event.key === "Enter") {
                    that2.moving = false;
                    that2.ob_settings.style.zIndex = "9999";
                    that2.reset_synced_time("new_search", ob_scene_index);
                    clearInterval(that2.ob_scene[ob_scene_index].ob_interval_move);
                    that2.ob_scene[ob_scene_index].ob_search_value = that2.ob_search_input.value;
                    that2.update_scene(ob_scene_index, that2.header, that2.params,
                        that2.ob_scene[ob_scene_index].bands, that2.ob_scene[ob_scene_index].model,
                        that2.ob_scene[ob_scene_index].sessions, that2.ob_scene[ob_scene_index].ob_camera_type,
                        null, true);
                }
            };
            this.ob_timeline_header.appendChild(this.ob_start);
            this.ob_timeline_header.appendChild(this.ob_stop);
            this.ob_timeline_header.appendChild(this.ob_calendar);
            this.ob_timeline_header.appendChild(this.ob_sync);
            this.ob_timeline_header.appendChild(this.ob_filter);
            this.ob_timeline_header.appendChild(this.ob_search);
            this.ob_timeline_header.appendChild(this.ob_marker);
            this.ob_timeline_header.appendChild(this.ob_time_marker);
            this.ob_timeline_header.appendChild(this.ob_view);
            this.ob_timeline_header.appendChild(this.ob_no_view);
            this.ob_timeline_header.appendChild(this.ob_3d);
            this.ob_timeline_header.appendChild(this.ob_settings);
            this.ob_timeline_header.appendChild(this.ob_help);
            this.ob_timeline_header.appendChild(this.ob_search_input);
            this.ob_timeline_header.appendChild(this.ob_search_label);
            this.ob_connected(ob_scene_index);
        }

        if (this.header !== undefined) {
            if (this.header[0].description !== undefined)
                this.ob_timeline_header.innerText = this.header[0].description;
            if (this.header[0].background !== undefined)
                this.ob_timeline_header.style.background = this.header[0].background;
            else
                this.ob_timeline_header.style.background = "#383838";
            if (this.header[0].color !== undefined)
                this.ob_timeline_header.style.color = this.header[0].color;
            if (this.header[0].textAlign !== undefined)
                this.ob_timeline_header.style.textAlign = this.header[0].textAlign;
            if (this.header[0].fontFamily !== undefined)
                this.ob_timeline_header.style.fontFamily = this.header[0].fontFamily;
            if (this.header[0].fontSize !== undefined)
                this.ob_timeline_header.style.fontSize = this.header[0].fontSize;
            if (this.header[0].width !== undefined)
                this.ob_timeline_header.style.width = this.header[0].width;
            if (this.header[0].height !== undefined)
                this.ob_timeline_header.style.height = this.header[0].height;
        } else
            this.header = {};
        if (this.ob_timeline_header.style.height === undefined || this.ob_timeline_header.style.height === "")
            this.ob_timeline_header.style.height = "40px";
        if (this.ob_timeline_header.style.width === undefined || this.ob_timeline_header.style.width === "")
            this.ob_timeline_header.style.width = "100%";

        if (this.ob_views === undefined)
            this.ob_views = new TimelineViews(this);
        if (this.staticData) {
            this.ob_start.hidden = true;
            this.ob_stop.hidden = false;
            this.ob_stop.style.visibility = 'visible';
            this.ob_stop.setAttribute('aria-disabled', 'true');
            this.ob_stop.title = 'Local dataset — no server connection required';
            this.ob_filter.hidden = false;
            this.ob_calendar.hidden = false;
            this.ob_calendar.setAttribute('aria-disabled', String(this.staticTimeAxis?.kind === 'numeric'));
            if (this.staticTimeAxis?.kind === 'numeric') this.ob_calendar.title = 'Calendar dates do not apply to this numeric time scale';
        }
        for (const icon of this.ob_timeline_header.querySelectorAll('img')) {
            if (!icon.onclick) continue;
            icon.setAttribute('role','button'); icon.tabIndex=0;
            if (!icon.dataset.accessibleAction) {
                const action=icon.onclick;
                icon.onclick=event=>{ if (icon.getAttribute('aria-disabled')!=='true') action.call(icon,event); };
                icon.onkeydown=event=>{ if (event.key==='Enter' || event.key===' ') { event.preventDefault(); icon.click(); } };
                icon.dataset.accessibleAction='true';
            }
        }
        this.ob_sync_overview_control();

        // Mouse events
        //this.ob_timeline_header.addEventListener('mousedown', this.ob_onMouseDown);
        //this.ob_timeline_header.addEventListener('mousemove', this.ob_onMove);
        //this.ob_timeline_header.addEventListener('mouseup', this.ob_onUp);

        // Touch events
        //this.ob_timeline_panel.addEventListener('touchstart', this.ob_onTouchDown);
        //this.ob_timeline_header.addEventListener('touchmove', this.onTouchMove);
        //this.ob_timeline_header.addEventListener('touchend', this.ob_onTouchEnd);

    };

    OB_TIMELINE.prototype.ob_set_body_menu = function (ob_scene_index) {
        // If timeline header already define, do not rebuild
        let that2 = this;
        this.ob_timeline_panel = document.getElementById(this.name + "_panel");
        if (this.ob_timeline_panel === null || this.ob_timeline_panel === undefined) {
            this.ob_timeline_panel = document.createElement("div");
            this.ob_timeline_panel.id = this.name + "_panel";
            this.ob_timeline_panel.className = "ob_timeline_panel";
            this.ob_timeline_panel.style.position = "absolute";
            document.body.appendChild(this.ob_timeline_panel);

            this.ob_timeline_panel_resizer = document.createElement("div");
            this.ob_timeline_panel_resizer.id = this.name + "_resize";
            this.ob_timeline_panel_resizer.className = "ob_timeline_panel_resizer";
            this.ob_timeline_panel_resizer.style.position = "absolute";
            this.ob_timeline_panel_resizer.style.visibility = "visible";
            this.ob_timeline_panel.appendChild(this.ob_timeline_panel_resizer);

            this.ob_timeline_panel_resizer.onmousedown = function (event) {
                that2.moving = true;
                that2.ob_timeline_panel_resizer.style.width = "100px";
                that2.ob_timeline_panel_resizer.style.height = "100px";

                // get the mouse cursor position at startup:
                that2.pos3 = event.clientX;
                that2.pos4 = event.clientY;
                that2.ob_timeline_panel_resizer.style.cursor = "nw-resize";
                that2.ob_timeline_panel_resizer.style.visibility = "visible";
                that2.ob_remove_help();
                that2.ob_remove_calendar();
                that2.ob_remove_descriptor();
                that2.ob_remove_setting();
                that2.ob_remove_login();
            };
            this.ob_timeline_panel_resizer.onmousemove = function (event) {
                if (that2.moving !== true) return;
                that2.pos1 = that2.pos3 - event.clientX;
                that2.pos2 = that2.pos4 - event.clientY;
                that2.pos3 = event.clientX;
                that2.pos4 = event.clientY;

                that2.ob_timeline_panel.style.height = (that2.ob_timeline_panel_resizer.offsetTop - that2.pos2) + "px";
                that2.ob_timeline_panel.style.width = (that2.ob_timeline_panel_resizer.offsetLeft - that2.pos1) + "px";
                that2.ob_timeline_panel_resizer.style.top = (that2.ob_timeline_panel_resizer.offsetTop - that2.pos2) + "px";
                that2.ob_timeline_panel_resizer.style.left = (that2.ob_timeline_panel_resizer.offsetLeft - that2.pos1) + "px";
            };
            this.ob_timeline_panel_resizer.onmouseup = function () {
                that2.moving = false;
                that2.ob_timeline_panel_resizer.style.width = "20px";
                that2.ob_timeline_panel_resizer.style.height = "20px";
                that2.ob_timeline_panel.style.height = (that2.ob_timeline_panel_resizer.offsetTop - that2.pos2) + "px";
                that2.ob_timeline_panel.style.width = (that2.ob_timeline_panel_resizer.offsetLeft - that2.pos1) + "px";
                that2.ob_timeline_panel_resizer.style.top = (that2.ob_timeline_panel_resizer.offsetTop - that2.pos2) + "px";
                that2.ob_timeline_panel_resizer.style.left = (that2.ob_timeline_panel_resizer.offsetLeft - that2.pos1) + "px";
                that2.ob_scene[ob_scene_index].width = parseInt(that2.ob_timeline_panel.style.width);
                that2.ob_scene[ob_scene_index].height = parseInt(that2.ob_timeline_panel.style.height);
                that2.update_scene(ob_scene_index, that2.header, that2.params,
                    that2.ob_scene[ob_scene_index].bands, that2.ob_scene[ob_scene_index].model,
                    that2.ob_scene[ob_scene_index].sessions, that2.ob_scene[ob_scene_index].ob_camera_type,
                    null, false);
                that2.pos1 = undefined;
            };
            this.ob_timeline_panel_resizer.onmouseenter = function () {
                that2.ob_timeline_panel_resizer.style.cursor = "nw-resize";
                that2.pos1 = undefined;
                that2.moving = false;
            };
            this.ob_timeline_panel_resizer.onmouseout = function () {
                that2.ob_timeline_panel_resizer.style.width = "20px";
                that2.ob_timeline_panel_resizer.style.height = "20px";
                if (that2.pos1 === undefined) return;
                that2.ob_timeline_panel.style.height = (that2.ob_timeline_panel_resizer.offsetTop - that2.pos2) + "px";
                that2.ob_timeline_panel.style.width = (that2.ob_timeline_panel_resizer.offsetLeft - that2.pos1) + "px";
                that2.ob_timeline_panel_resizer.style.top = (that2.ob_timeline_panel_resizer.offsetTop - that2.pos2) + "px";
                that2.ob_timeline_panel_resizer.style.left = (that2.ob_timeline_panel_resizer.offsetLeft - that2.pos1) + "px";
                that2.ob_scene[ob_scene_index].width = parseInt(that2.ob_timeline_panel.style.width);
                that2.ob_scene[ob_scene_index].height = parseInt(that2.ob_timeline_panel.style.height);
                that2.update_scene(ob_scene_index, that2.header, that2.params,
                    that2.ob_scene[ob_scene_index].bands, that2.ob_scene[ob_scene_index].model,
                    that2.ob_scene[ob_scene_index].sessions, that2.ob_scene[ob_scene_index].ob_camera_type,
                    null, false);
            };
            // Set Header description if any otherwise keep default
            this.ob_createTimelineHeader(ob_scene_index);
        }

        // Set ob_timeline body
        if (this.ob_timeline_body_frame === undefined) {
            this.ob_timeline_body_frame = document.createElement("div");
            this.ob_timeline_body_frame.id = this.name + "_body_frame";
            this.ob_timeline_body_frame.style.position = "absolute";

            this.ob_timeline_body = document.createElement("div");
            this.ob_timeline_body.className = "ob_timeline_body";
            this.ob_timeline_body.id = this.name + "_body";
            this.ob_timeline_body.style.position = "relative";

            this.ob_timeline_body_frame.appendChild(this.ob_timeline_body);
            this.ob_timeline_panel.appendChild(this.ob_timeline_body_frame);
        }
        this.ob_timeline_body_frame.style.width = "100%";
        this.ob_timeline_body_frame.style.top = this.ob_timeline_header.style.height;
        this.ob_timeline_body_frame.style.overflowY = "auto";
        this.ob_timeline_panel.style.top = parseInt(this.ob_scene[ob_scene_index].top) + "px";
        this.ob_timeline_panel.style.left = parseInt(this.ob_scene[ob_scene_index].left) + "px";
        this.ob_timeline_panel.style.width = parseInt(this.ob_viewport?.width || this.ob_scene[ob_scene_index].width) + "px";
        this.ob_timeline_panel.style.height = parseInt(this.ob_scene[ob_scene_index].ob_height) +
            parseInt(this.ob_timeline_header.style.height) + "px";

        // Set ob_timeline right panel
        if (this.ob_timeline_right_panel === null || this.ob_timeline_right_panel === undefined) {
            this.ob_timeline_right_panel = document.createElement("div");
            this.ob_timeline_right_panel.id = this.name + '_right_panel';
            this.ob_timeline_right_panel.className = "ob_timeline_right_panel";
            this.ob_timeline_right_panel.style.visibility = "hidden";
            document.body.appendChild(this.ob_timeline_right_panel);
        }

        this.ob_timeline_right_panel.id = this.name + "_right";
        this.ob_timeline_right_panel.style.top = parseInt(this.ob_timeline_panel.style.top) + "px";
        this.ob_timeline_right_panel.style.left = this.ob_scene[ob_scene_index].left + this.ob_scene[ob_scene_index].width + "px";
        this.ob_timeline_right_panel.style.height = parseInt(this.ob_timeline_panel.style.height) + "px";
        this.ob_timeline_panel_resizer.style.top = (this.ob_timeline_panel.offsetHeight - 8) + "px";
        this.ob_timeline_panel_resizer.style.left = (this.ob_timeline_panel.offsetWidth - 8) + "px";

        if (this.ob_help !== undefined)
            this.ob_help.style.left = (this.ob_timeline_header.offsetWidth - 37) + "px";
        if (this.ob_settings !== undefined)
            this.ob_settings.style.left = (this.ob_timeline_header.offsetWidth - 72) + "px";
        if (this.ob_3d !== undefined)
            this.ob_3d.style.left = (this.ob_timeline_header.offsetWidth - 110) + "px";
        if (this.ob_view !== undefined)
            this.ob_view.style.left = (this.ob_timeline_header.offsetWidth - 150) + "px";
        if (this.ob_no_view !== undefined)
            this.ob_no_view.style.left = (this.ob_timeline_header.offsetWidth - 150) + "px";

        this.ob_views.refresh(ob_scene_index);
        this.ob_results?.mount();
        this.ob_viewport?.mount();
        this.ob_viewport?.layout();
    };

    OB_TIMELINE.prototype.setGregorianUnitLengths = function (ob_scene_index) {
        const unitLengths = {
            "MILLISECOND": 1,
            "SECOND": 1000,
            "MINUTE": 1000 * 60,
            "HOUR": 1000 * 60 * 60,
            "DAY": 1000 * 60 * 60 * 24,
            "WEEK": 1000 * 60 * 60 * 24 * 7,
            "MONTH": 1000 * 60 * 60 * 24 * 31,
            "YEAR": 1000 * 60 * 60 * 24 * 365,
            "DECADE": 1000 * 60 * 60 * 24 * 365 * 10,
            "CENTURY": 1000 * 60 * 60 * 24 * 365 * 100,
            "MILLENNIUM": 1000 * 60 * 60 * 24 * 365 * 1000,
            "EPOCH": -1,
            "ERA": -2
        };

        const bands = this.ob_scene[ob_scene_index].bands;

        bands.forEach(band => {
            const trimmedUnit = band.intervalUnit.trim();
            band.gregorianUnitLengths = unitLengths[trimmedUnit] || 1000 * 60 * 60;
        });
    };


    OB_TIMELINE.prototype.getUTCTime = function (ob_date) {
        if (this.staticData) return ob_date;
        return ob_date + (this.timeZoneOffset * 60000);
    };

    OB_TIMELINE.prototype.getUTCFullYearTime = function (ob_date) {
        return new Date(0).setUTCFullYear(ob_date);
    };

    OB_TIMELINE.prototype.getHour = function (totalGregorianUnitLengths) {
        let hh = new Date(totalGregorianUnitLengths).getHours();
        if (String(hh).length === 1)
            return "0" + hh;
        else
            return hh;
    };

    OB_TIMELINE.prototype.getMinute = function (totalGregorianUnitLengths) {
        let mm = new Date(totalGregorianUnitLengths).getMinutes();
        if (String(mm).length === 1)
            return "0" + mm;
        else
            return mm;
    };

    OB_TIMELINE.prototype.getDay = function (totalGregorianUnitLengths, format) {
        if (format === "ddd") {
            if (new Date(totalGregorianUnitLengths).getDay() === 0)
                return "Sun";
            else if (new Date(totalGregorianUnitLengths).getDay() === 1)
                return "Mon";
            else if (new Date(totalGregorianUnitLengths).getDay() === 2)
                return "Tue";
            else if (new Date(totalGregorianUnitLengths).getDay() === 3)
                return "Wed";
            else if (new Date(totalGregorianUnitLengths).getDay() === 4)
                return "Thu";
            else if (new Date(totalGregorianUnitLengths).getDay() === 5)
                return "Fri";
            else
                return "Sat";
        } else
            return String(new Date(totalGregorianUnitLengths).getDate());
    };
    OB_TIMELINE.prototype.getMonth = function (totalGregorianUnitLengths, format) {
        const monthIndex = new Date(totalGregorianUnitLengths).getMonth();
        if (format === "mmm") {
            const monthNames = [
                "Jan", "Feb", "Mar", "Apr", "May", "Jun",
                "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
            ];
            return monthNames[monthIndex];
        } else {
            return String(monthIndex + 1);
        }
    };

    OB_TIMELINE.prototype.convertDate = function (totalGregorianUnitLengths, dateFormat) {
        let ob_date_separator = " ";
        if (dateFormat.includes("/")) ob_date_separator = "/";
        if (dateFormat.includes("-")) ob_date_separator = "-";

        if (dateFormat === "MM/dd/yyyy" + ob_date_separator + "hh:mm")
            return String(this.getMonth(totalGregorianUnitLengths, "mm") + "/"
                + new Date(totalGregorianUnitLengths).getDate() + "/"
                + new Date(totalGregorianUnitLengths).getFullYear() + ob_date_separator
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "MM-dd-yyyy hh:mm")
            return String(this.getMonth(totalGregorianUnitLengths, "mm") + "-"
                + new Date(totalGregorianUnitLengths).getDate() + "-"
                + new Date(totalGregorianUnitLengths).getFullYear() + " "
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "dd/MM/yyyy" + ob_date_separator + "hh:mm")
            return String(new Date(totalGregorianUnitLengths).getDate() + "/"
                + this.getMonth(totalGregorianUnitLengths, "mm") + "/"
                + new Date(totalGregorianUnitLengths).getFullYear() + ob_date_separator
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "dd/MM/yyyy hh:mm")
            return String(new Date(totalGregorianUnitLengths).getDate() + "/"
                + this.getMonth(totalGregorianUnitLengths, "mm") + "/"
                + new Date(totalGregorianUnitLengths).getFullYear() + " "
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "MM/dd" + ob_date_separator + "hh:mm")
            return String(this.getMonth(totalGregorianUnitLengths, "mm") + "/"
                + new Date(totalGregorianUnitLengths).getDate() + ob_date_separator
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "MM/dd")
            return String(this.getMonth(totalGregorianUnitLengths, "mm") + "/"
                + new Date(totalGregorianUnitLengths).getDate());
        else if (dateFormat === "mmm dd")
            return String(this.getMonth(totalGregorianUnitLengths, "mmm") + " "
                + new Date(totalGregorianUnitLengths).getDate());
        else if (dateFormat === "mmm/dd")
            return String(this.getMonth(totalGregorianUnitLengths, "mmm") + "/"
                + new Date(totalGregorianUnitLengths).getDate());
        else if (dateFormat === "dd" + ob_date_separator + "hh:mm")
            return String(
                +new Date(totalGregorianUnitLengths).getDate() + ob_date_separator
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "ddd dd" + ob_date_separator + "hh:mm")
            return String(this.getDay(totalGregorianUnitLengths, "ddd") + ob_date_separator
                + new Date(totalGregorianUnitLengths).getDate() + " "
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "mmm/dd" + ob_date_separator + "hh:mm")
            return String(this.getMonth(totalGregorianUnitLengths, "mmm") + "/"
                + new Date(totalGregorianUnitLengths).getDate() + ob_date_separator
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "dd/MM" + ob_date_separator + "hh:mm")
            return String(new Date(totalGregorianUnitLengths).getDate() + "/"
                + this.getMonth(totalGregorianUnitLengths, "mm") + ob_date_separator
                + this.getHour(totalGregorianUnitLengths) + ":"
                + this.getMinute(totalGregorianUnitLengths));
        else if (dateFormat === "mmm")
            return this.getMonth(totalGregorianUnitLengths, dateFormat);
        else if (dateFormat === "MM")
            return this.getMonth(totalGregorianUnitLengths, dateFormat);
        else if (dateFormat === "yyyy" + ob_date_separator + "MM")
            return String(new Date(totalGregorianUnitLengths).getFullYear() + ob_date_separator
                + new Date(totalGregorianUnitLengths).getMonth());
        if (dateFormat === "yyyy" + ob_date_separator + "mmm" + ob_date_separator + "dd")
            return new Date(totalGregorianUnitLengths).getFullYear() + ob_date_separator
                + this.getMonth(totalGregorianUnitLengths, "mmm") + ob_date_separator +
                this.getDay(totalGregorianUnitLengths, "dd");
        if (dateFormat === "yyyy" + ob_date_separator + "mmm")
            return new Date(totalGregorianUnitLengths).getFullYear() + ob_date_separator
                + this.getMonth(totalGregorianUnitLengths, "mmm");
        if (dateFormat === "yyyy")
            return new Date(totalGregorianUnitLengths).getFullYear();
        else if (dateFormat === "UTC")
            return String(new Date(totalGregorianUnitLengths).toUTCString());
        else if (dateFormat === "ISO")
            return String(new Date(totalGregorianUnitLengths).toISOString());
        else
            return String(new Date(totalGregorianUnitLengths).getHours());
    };

    OB_TIMELINE.prototype.dateToBandPixelOffSet = function (index, band, date) {
        return this.staticData || band.timeScale ? bandTimeToPixel(this, index, band, date) :
            this.dateToPixelOffSet(index, date, band.gregorianUnitLengths, band.intervalPixels);
    };

    OB_TIMELINE.prototype.pixelOffSetToBandDate = function (index, band, pixel) {
        return this.staticData || band.timeScale ? new Date(bandPixelToTime(this, index, band, pixel)) :
            this.pixelOffSetToDate(index, pixel, band.gregorianUnitLengths, band.intervalPixels);
    };

    OB_TIMELINE.prototype.dateToPixelOffSet = function (ob_scene_index, date, gregorianUnitLengths, intervalPixels) {
        if (this.staticData) return (parseTimelineDate(date) - this.ob_scene.sync_time) / (gregorianUnitLengths / intervalPixels);
        if (date === undefined || date === "") {
            return NaN;
        }
        if (this.timeZone === "UTC")
            if (date.toString().includes("UTC"))
                return (this.getUTCTime(Date.parse(date)) -
                    this.ob_scene.sync_time) / (gregorianUnitLengths / intervalPixels);
        return (Date.parse(date) - this.ob_scene.sync_time) / (gregorianUnitLengths / intervalPixels);
    };

    OB_TIMELINE.prototype.pixelOffSetToDateText = function (
        ob_scene_index,
        pixels,
        gregorianUnitLengths,
        intervalPixels,
        intervalUnit,
        dateFormat
    ) {
        const totalGregorianUnitLengths =
            this.ob_scene.sync_time + pixels * (gregorianUnitLengths / intervalPixels);

        if (this.staticData) return formatTimelineValue(totalGregorianUnitLengths, this.staticTimeAxis,
            dateFormat === "DEFAULT" ? "yyyy-MM-dd HH:mm" : dateFormat, this.params[0].displayOffsetMinutes || 0);

        if (dateFormat !== "DEFAULT") {
            return this.convertDate(totalGregorianUnitLengths, dateFormat);
        }

        switch (intervalUnit) {
            case "CENTURY":
                return String(new Date(totalGregorianUnitLengths).getFullYear() * 100);
            case "DECADE":
                return String(new Date(totalGregorianUnitLengths).getFullYear() * 10);
            case "YEAR":
                return String(new Date(totalGregorianUnitLengths).getFullYear());
            case "MONTH":
                return this.convertDate(totalGregorianUnitLengths, "MM");
            case "DAY":
                return String(new Date(totalGregorianUnitLengths).getDate());
            case "HOUR":
                return String(new Date(totalGregorianUnitLengths).getHours());
            case "MINUTE":
                return String(new Date(totalGregorianUnitLengths).getMinutes());
            case "SECOND":
                return String(new Date(totalGregorianUnitLengths).getSeconds());
            default:
                return String(new Date(totalGregorianUnitLengths));
        }
    };

    OB_TIMELINE.prototype.pixelOffSetToDate = function (ob_scene_index, pixels, gregorianUnitLengths, intervalPixels) {
        let totalGregorianUnitLengths = this.ob_scene.sync_time +
            (pixels * (gregorianUnitLengths / intervalPixels));
        return new Date(totalGregorianUnitLengths);
    };

    OB_TIMELINE.prototype.get_band = function (ob_scene_index, name) {
        for (let i = 0; i < this.ob_scene[ob_scene_index].bands.length; i++) {
            if (this.ob_scene[ob_scene_index].bands[i].name === name)
                return this.ob_scene[ob_scene_index].bands[i];
        }
    };

    OB_TIMELINE.prototype.center_bands = function (ob_scene_index) {
        let ob_sync = false;
        const scene = this.ob_scene[ob_scene_index];
        const {bands, width, center} = scene;

        if ((this.staticData || this.ob_results?.remoteData) && bands.some(band => band.timeScale)) {
            for (const band of bands) this.move_band(ob_scene_index, band.name, 0, band.y, band.z, false);
            this.ob_markerDate = new Date(this.ob_scene.sync_time);
            this.update_time_marker();
            return;
        }

        for (let i = 0; i < bands.length; i++) {
            const band = bands[i];
            band.viewOffset = -width * (band.multiples - 1) / 2;
            band.width = width * band.multiples;

            switch (center) {
                case 'center':
                    band.x = 0;
                    break;
                case 'left':
                    band.x = -width / 3;
                    break;
                case 'right':
                    band.x = width / 3;
                    break;
                default:
                    band.x = 0;
            }

            if (i === bands.length - 1) {
                ob_sync = true;
            }

            this.move_band(ob_scene_index, band.name, band.x, band.y, band.z, ob_sync);
        }
    };

    OB_TIMELINE.prototype.update_bands_MinDate = function (ob_scene_index, date) {
        if (this.staticData) return;
        let scene = this.ob_scene[ob_scene_index];
        scene.minDateL = 0;
        this.iniMinDateL = 0;

        scene.bands.forEach(band => {
            let pixelOffset = this.dateToPixelOffSet(ob_scene_index, date, band.gregorianUnitLengths, band.intervalPixels);
            let offsetDate = pixelOffset + band.viewOffset;
            let iniOffsetDate = pixelOffset + band.minViewOffset;

            // Calculate minimum and initial minimum dates for the band
            band.minDate = this.pixelOffSetToDate(ob_scene_index, offsetDate, band.gregorianUnitLengths, band.intervalPixels);
            band.iniMinDate = this.pixelOffSetToDate(ob_scene_index, iniOffsetDate, band.gregorianUnitLengths, band.intervalPixels);

            // Round hour to 0 and reset minutes and seconds
            band.minDate = new Date(band.minDate.setHours(band.minDate.getHours(), 0, 0));
            band.iniMinDate = new Date(band.iniMinDate.setHours(band.iniMinDate.getHours(), 0, 0));

            // Update global minimum dates if necessary
            let minDateL = band.minDate.getTime();
            if (minDateL > scene.minDateL) {
                scene.minDateL = minDateL;
                scene.minDate = band.minDate.toString().substring(0, 24) + " UTC";
            }

            let iniMinDateL = band.iniMinDate.getTime();
            if (iniMinDateL > this.iniMinDateL) {
                this.iniMinDateL = iniMinDateL;
                this.iniMinDate = band.iniMinDate.toString().substring(0, 24) + " UTC";
            }
        });
    };

    OB_TIMELINE.prototype.update_bands_MaxDate = function (ob_scene_index, date) {
        if (this.staticData) return;
        const currentScene = this.ob_scene[ob_scene_index];
        currentScene.maxDateL = 0;
        this.iniMaxDateL = 0;
        for (let i = 0; i < currentScene.bands.length; i++) {
            let pixelOffSet = this.dateToPixelOffSet(ob_scene_index, date,
                currentScene.bands[i].gregorianUnitLengths,
                currentScene.bands[i].intervalPixels);
            currentScene.bands[i].maxDate =
                this.pixelOffSetToDate(ob_scene_index, -currentScene.bands[i].viewOffset +
                    pixelOffSet, currentScene.bands[i].gregorianUnitLengths,
                    currentScene.bands[i].intervalPixels);
            currentScene.bands[i].iniMaxDate =
                this.pixelOffSetToDate(ob_scene_index, -currentScene.bands[i].minViewOffset +
                    pixelOffSet, currentScene.bands[i].gregorianUnitLengths,
                    currentScene.bands[i].intervalPixels);
            currentScene.bands[i].iniMaxDate =
                new Date(new Date(currentScene.bands[0].iniMaxDate).setMinutes(0));
            currentScene.bands[i].iniMaxDate =
                new Date(new Date(currentScene.bands[0].iniMaxDate).setSeconds(0));
            let iniMaxDateL = new Date(currentScene.bands[i].iniMaxDate).getTime();
            if (iniMaxDateL > this.iniMaxDateL) {
                this.iniMaxDateL = iniMaxDateL;
                this.iniMaxDate = new Date(this.iniMaxDateL).toString().substring(0, 24) + " UTC";
            }
        }
    };

    OB_TIMELINE.prototype.set_bands_minDate = function (ob_scene_index) {
        const currentScene = this.ob_scene[ob_scene_index];
        this.ob_scene[ob_scene_index].minDateL = 0;
        for (let i = 0; i < currentScene.bands.length; i++) {
            currentScene.bands[i].minDate = this.pixelOffSetToDate(ob_scene_index,
                currentScene.bands[i].viewOffset,
                currentScene.bands[i].gregorianUnitLengths,
                currentScene.bands[i].intervalPixels);
            // Round hour to 0
            currentScene.bands[i].minDate =
                new Date(new Date(currentScene.bands[0].minDate).setMinutes(0));
            currentScene.bands[i].minDate =
                new Date(new Date(currentScene.bands[0].minDate).setSeconds(0));
            let minDateL = new Date(currentScene.bands[i].minDate).getTime();
            if (minDateL > currentScene.minDateL) {
                currentScene.minDateL = minDateL;
                currentScene.minDate =
                    new Date(currentScene.minDateL).toString().substring(0, 24) + " UTC";
            }
            if (this.get_band_overview_index(ob_scene_index) === i) {
                currentScene.overviewMinDate = currentScene.bands[i].minDate;
                currentScene.overviewMinDateL = minDateL;
            } else {
                currentScene.minDate = currentScene.bands[i].minDate;
                currentScene.minDateL = minDateL;
            }
        }
    };

    OB_TIMELINE.prototype.set_bands_maxDate = function (ob_scene_index) {
        const currentScene = this.ob_scene[ob_scene_index];
        currentScene.maxDateL = 0;
        for (let i = 0; i < currentScene.bands.length; i++) {
            currentScene.bands[i].maxDate = this.pixelOffSetToDate(ob_scene_index,
                -currentScene.bands[i].viewOffset,
                currentScene.bands[i].gregorianUnitLengths,
                currentScene.bands[i].intervalPixels);
            currentScene.bands[i].maxDate =
                new Date(new Date(currentScene.bands[0].maxDate).setMinutes(0));
            currentScene.bands[i].maxDate =
                new Date(new Date(currentScene.bands[0].maxDate).setSeconds(0));
            let maxDateL = new Date(currentScene.bands[i].maxDate).getTime();
            if (maxDateL > currentScene.maxDateL) {
                currentScene.maxDateL = maxDateL;
                currentScene.maxDate =
                    new Date(currentScene.maxDateL).toString().substring(0, 24) + " UTC";
            }
            if (this.get_band_overview_index(ob_scene_index) === i) {
                currentScene.overviewMaxDate = currentScene.bands[i].maxDate;
                currentScene.overviewMaxDateL = maxDateL;
            } else {
                currentScene.maxDate = currentScene.bands[i].maxDate;
                currentScene.maxDateL = maxDateL;
            }
        }
    };

    OB_TIMELINE.prototype.set_bands_viewOffset = function (ob_scene_index) {
        const currentScene = this.ob_scene[ob_scene_index];
        for (let i = 0; i < currentScene.bands.length; i++) {
            currentScene.bands[i].minWidth = currentScene.width;
            currentScene.bands[i].width =
                currentScene.width * currentScene.bands[i].multiples;
            currentScene.bands[i].minViewOffset = -currentScene.bands[i].minWidth;
            currentScene.bands[i].viewOffset = -currentScene.bands[i].width / 2;
            currentScene.bands[i].x = currentScene.bands[i].viewOffset;
        }
    };

    OB_TIMELINE.prototype.get_source_property = function (ob_scene_index, source_name, property_name, color) {
        if (this.ob_scene[ob_scene_index] && this.ob_scene[ob_scene_index].sources) {
            for (let i = 0; i < this.ob_scene[ob_scene_index].sources.length; i++) {
                const source = this.ob_scene[ob_scene_index].sources[i];
                if (source.namespace === source_name) {
                    if (property_name === "color" && source.render !== undefined && source.render.color !== undefined)
                        return source.render.color;
                    if (property_name === "textColor" && source.render !== undefined && source.render.textColor !== undefined)
                        return source.render.textColor;
                    if (property_name === "dateColor" && source.render !== undefined && source.render.dateColor !== undefined)
                        return source.render.dateColor;
                    if (property_name === "alternateColor" && source.render !== undefined && source.render.alternateColor !== undefined)
                        return source.render.alternateColor;
                }
            }
        }
        // Return the default color if no suitable source is found
        return color;
    };

    OB_TIMELINE.prototype.update_timeline_model = function (
        ob_scene_index,
        band,
        ob_attribute,
        ob_color,
        ob_text_color,
        ob_date_color,
        ob_layouts,
        max_name_length
    ) {
        const scene = this.ob_scene[ob_scene_index];
        band.layouts = [...ob_layouts];
        band.layouts.max_name_length = max_name_length;
        band.layout_name = "NONE";
        if (band.name.includes("overview_") || ob_attribute === "NONE" ||
            ob_attribute === "" || !ob_layouts.length) return [band];

        // Return replacement bands rather than overwriting indexes in the scene.
        // Group growth must not replace an adjacent overview or another main band.
        return ob_layouts.map((layout, index) => {
            const color = this.get_source_property(ob_scene_index, layout, "color", ob_color);
            const textColor = this.get_source_property(ob_scene_index, layout, "textColor", ob_text_color);
            const dateColor = this.get_source_property(ob_scene_index, layout, "dateColor", ob_date_color);
            const currentColor = ob_attribute !== "namespace" && index % 2 ? this.hex_Luminance(color, undefined) : color;
            return {
                ...band,
                name: `${band.name}_${index}`,
                layout_name: layout,
                color: currentColor,
                textBackgroundColor: currentColor,
                textColor,
                dateColor,
                maxY: 0,
                minY: 0,
                lastGreaterY: -scene.ob_height,
            };
        });
    };

    OB_TIMELINE.prototype.create_new_bands = function (ob_scene_index) {
        const scene = this.ob_scene[ob_scene_index];
        const events = scene.sessions?.events || [];
        const bands = [];
        for (const band of scene.bands) {
            if (!band.model?.length) band.model = [{sortBy: "NONE"}];
            const sortBy = String(band.model[0].sortBy || "NONE");
            const layouts = new Set();
            let maxNameLength = 0;
            if (!band.name.includes("overview_") && sortBy !== "NONE") {
                for (const event of events) {
                    if (event.zone || !event.data) continue;
                    let value = sortBy.split(".").reduce((data, key) => data?.[key], event.data);
                    if (value === undefined || value === null || value === "") continue;
                    if (!isNaN(value)) value = `${sortBy} ${value}`;
                    layouts.add(value);
                    maxNameLength = Math.max(maxNameLength, String(value).length);
                }
            }
            bands.push(...this.update_timeline_model(ob_scene_index, band, sortBy,
                band.color, band.textColor, band.dateColor, [...layouts], maxNameLength));
        }
        scene.bands = bands;
    };

    OB_TIMELINE.prototype.set_bands_height = function (ob_scene_index) {
        let new_timeline_height = 0;
        let pos = 0;
        let offSet;
        let offSetOverview;
        let ob_overview = false;

        for (let i = 0; i < this.ob_scene[ob_scene_index].bands.length; i++) {
            const band = this.ob_scene[ob_scene_index].bands[i];

            if (band.name.match(/overview_/)) {
                offSetOverview = parseInt(band.gregorianUnitLengths) / parseInt(band.intervalPixels);
                ob_overview = true;
            } else {
                offSet = parseInt(band.gregorianUnitLengths) / parseInt(band.intervalPixels);
                ob_overview = false;
            }

            if (band.height !== undefined) {
                if (band.name.match(/overview_/)) {
                    try {
                        if (band.height.match(/%/) !== null) {
                            band.height = (this.ob_scene[ob_scene_index].ob_height * parseInt(band.height)) / 100;
                        } else if (band.height.match(/px/) !== null) {
                            band.height = parseInt(band.height);
                        } else {
                            band.height = Math.abs(band.maxY) + Math.abs(band.minY);
                        }
                    } catch (err) {
                        //band.height = Math.abs(band.maxY) + Math.abs(band.minY);
                        //console.error(err);
                    }

                    new_timeline_height += band.height;
                } else {
                    band.height = Math.abs(band.maxY) + Math.abs(band.minY);
                    new_timeline_height += band.height;
                }
            } else {
                band.height = band.y = this.ob_scene[ob_scene_index].ob_height;
                band.y =
                    this.ob_scene[ob_scene_index].ob_height -
                    this.ob_scene[ob_scene_index].ob_height / this.ob_scene[ob_scene_index].bands.length / 2;
                band.pos_x = band.x;
                band.pos_y = band.y;
                band.pos_z = band.z;
            }

            // An empty connected timeline has no row extents yet. Normalize
            // those heights before applying the minimum visible band height.
            if (!Number.isFinite(band.height)) band.height = 0;
            if (!Number.isFinite(new_timeline_height)) new_timeline_height = 0;
            if (this.ob_scene[ob_scene_index].bands.length === 1 && i === this.ob_scene[ob_scene_index].bands.length - 1 && this.ob_scene[ob_scene_index].ob_height > new_timeline_height) {
                if (isNaN(new_timeline_height))
                    new_timeline_height = 0;
                band.height += this.ob_scene[ob_scene_index].ob_height - new_timeline_height;
            }

            if (isNaN(band.height))
                band.height = 0

            if (band.height !== undefined) {
                pos += band.height;
                band.heightMax = band.height;
                band.maxY = band.heightMax / 2;
                band.minY = -band.maxY;
            }

            if (band.name.match(/overview_/)) {
                try {
                    band.trackIncrement = this.get_overview_track_increment(offSet, offSetOverview, ob_scene_index);
                } catch {
                    band.trackIncrement = 2;
                }
            }
        }

        // Position every band against the final height, including any minimum-height
        // expansion. Using the previous height leaves the scene background exposed.
        if (pos > 0 && Number.isFinite(pos)) {
            this.ob_scene[ob_scene_index].ob_height = pos;
        }
        let top = this.ob_scene[ob_scene_index].ob_height;
        for (const band of this.ob_scene[ob_scene_index].bands) {
            band.y = top - band.height / 2;
            band.pos_x = band.x;
            band.pos_y = band.y;
            band.pos_z = band.z;
            top -= band.height;
            band.heightMin = top;
        }
    };

    OB_TIMELINE.prototype.get_band_default_index = function (ob_scene_index) {
        for (let i = 0; i < this.ob_scene[ob_scene_index].bands.length; i++) {
            if (!this.ob_scene[ob_scene_index].bands[i].name.match(/overview_/)) {
                return i;
            }
        }
        return 0;
    };

    OB_TIMELINE.prototype.get_band_overview_index = function (ob_scene_index) {
        for (let i = 0; i < this.ob_scene[ob_scene_index].bands.length; i++) {
            if (this.ob_scene[ob_scene_index].bands[i].name.match(/overview_/)) {
                return i;
            }
        }
        return null;
    };

    OB_TIMELINE.prototype.get_overview_track_increment = function (offSet, offSetOverview, ob_scene_index) {
        let ob_overview_track_increment;
        let ob_band_overview_index = this.get_band_overview_index(ob_scene_index);
        let ob_band_default_index = this.get_band_default_index(ob_scene_index);

        try {
            const defaultBand = this.ob_scene[ob_scene_index].bands[ob_band_default_index];
            const overviewBand = this.ob_scene[ob_scene_index].bands[ob_band_overview_index];

            const pixelRatio = defaultBand.intervalPixels / overviewBand.intervalPixels;
            const heightRatio = defaultBand.height / overviewBand.height;

            ob_overview_track_increment = pixelRatio * heightRatio * (offSet / offSetOverview) * defaultBand.trackIncrement;

            if (isNaN(ob_overview_track_increment)) {
                ob_overview_track_increment = 2;
            }
        } catch (e) {
            ob_overview_track_increment = 2;
        }

        return ob_overview_track_increment;
    };

    OB_TIMELINE.prototype.remove_band_overview = function (ob_scene_index) {
        this.ob_scene[ob_scene_index].bands = this.ob_scene[ob_scene_index].bands.filter(function (band) {
            return !band.name.match(/overview_/);
        });
    };

    OB_TIMELINE.prototype.add_band_overview = function (ob_scene_index) {
        let ob_default_overview_index = this.get_band_default_index(ob_scene_index);
        let ob_default_overview = {};
        if (this.get_band_overview_index(ob_scene_index) == null) {
            ob_default_overview = JSON.stringify({
                name: "ob_overview_band",
                height: "25%",
                color: "#8ac7f6",
                intervalPixels: this.ob_scene[ob_scene_index].bands[ob_default_overview_index].intervalPixels,
                intervalUnit: "DAY",
                dateFormat: "yyyy mmm",
                gregorianUnitLengths: "86400000",
                dateColor: "#000000",
                textColor: "#000000",
                SessionColor: "#a110ff",
                eventColor: "#238448",
                defaultEventSize: 1,
            });
            ob_default_overview = JSON.parse(ob_default_overview);
            this.ob_scene[ob_scene_index].bands.push(ob_default_overview);
        }
    };
    OB_TIMELINE.prototype.set_bands_properties = function (ob_scene_index) {
        const scene = this.ob_scene[ob_scene_index];
        const defaultColor = this.get_source_property(ob_scene_index, 0, "color", "#000000") // Black
        this.backgroundColor = this.backgroundColor || scene.bands[0]?.color;
        scene.bands.forEach((band, i) => { // Correctly using 'i' in forEach
            band._rendering = renderingFor(this);
            const useLayouts = band.layouts !== undefined && i < band.layouts.length;
            const layoutIndex = useLayouts ? band.layouts[i] : undefined;

            // Simplify color assignments with proper layoutIndex handling
            band.textColor = useLayouts ?
                this.get_source_property(ob_scene_index, layoutIndex, "textColor", defaultColor) || defaultColor :
                band.textColor || defaultColor;
            band.dateColor = useLayouts ?
                this.get_source_property(ob_scene_index, layoutIndex, "dateColor", defaultColor) || defaultColor :
                band.dateColor || defaultColor;
            band.SessionColor = band.SessionColor || defaultColor;
            band.eventColor = band.eventColor || defaultColor;
            band.color = useLayouts ?
                this.get_source_property(ob_scene_index, layoutIndex, "color", defaultColor) || defaultColor :
                band.color || defaultColor;

            // Default assignments
            band.texture = band.texture || undefined;
            band.defaultSessionTexture = band.defaultSessionTexture || undefined;
            band.sessionHeight = band.sessionHeight || 10;
            band.defaultEventSize = band.defaultEventSize || 5;
            band.fontSize = (parseInt(band.fontSize) || this.fontSize) + "px";
            band.fontSizeInt = parseInt(band.fontSize) || this.fontSizeInt;
            band.fontFamily = band.fontFamily || this.fontFamily;
            band.fontStyle = band.fontStyle || this.fontStyle;
            band.fontWeight = band.fontWeight || this.fontWeight;
            band.x = parseInt(band.x) || -10000;
            band.z = parseInt(band.z) || 0;
            band.depth = parseInt(band.depth) || 0;
            band.width = 100000;
            band.intervalPixels = band.intervalPixels || "200";
            band.intervalUnit = band.intervalUnit || "MINUTE";
            band.dateFormat = band.dateFormat || "DEFAULT";
            band.subIntervalPixels = (band.subIntervalPixels === undefined || band.subIntervalPixels === "NONE") ?
                "NONE" :
                (band.intervalUnit === "HOUR" && parseInt(band.intervalPixels) >= 60) ?
                    parseInt(band.intervalPixels) / 4 :
                    band.subIntervalPixels;

            // Disable this feature for now
            //if (this.ob_scene[ob_scene_index].new_multiples !== undefined)
            //band.multiples = parseInt(this.ob_scene[ob_scene_index].new_multiples);
            //else
            band.multiples = this.ob_scene[ob_scene_index].multiples;
            band.trackIncrement = this.ob_scene[ob_scene_index].increment;
        });
    };


    OB_TIMELINE.prototype.set_bands = function (ob_scene_index) {
        if (this.staticData || this.ob_results?.remoteData) {
            prepareStaticBands(this, ob_scene_index);
            return;
        }
        // If no overview defined, add a default one
        if (this.ob_visible_view) {
            this.add_band_overview(ob_scene_index);
        } else {
            this.remove_band_overview(ob_scene_index);
        }

        this.set_bands_properties(ob_scene_index);
        this.create_new_bands(ob_scene_index);
        configureDateAxes(this.ob_scene[ob_scene_index].bands, this.params[0].dateAxisMode);
        this.set_bands_height(ob_scene_index);
        this.set_bands_viewOffset(ob_scene_index);
        this.set_bands_minDate(ob_scene_index);
        this.set_bands_maxDate(ob_scene_index);
    };

    OB_TIMELINE.prototype.add_zone = function (ob_scene_index, band_number, zone_number, band_name, zone_name, text,
                                               textColor, x, y, z, width, height, depth, color, texture) {
        x = isNaN(x) ? 0 : x;
        y = isNaN(y) ? 0 : y;
        z = isNaN(z) ? 0 : z;
        width = isNaN(width) ? 0 : width;
        height = isNaN(height) ? 0 : height;
        depth = depth === undefined ? 1 : depth;
        color = this.hex_Luminance(color, undefined) || color;

        let ob_box = this.track[ob_scene_index](new THREE.BoxGeometry(width, height, depth));
        let ob_material;
        if (texture !== undefined) {
            let loader = this.track[ob_scene_index](new THREE.CubeTextureLoader());
            loader.setCrossOrigin("");
            loader.setPath('three.js/examples/textures/cube/pisa/');
            let textureCube = loader.load([
                'px.png', 'nx.png',
                'py.png', 'ny.png',
                'pz.png', 'nz.png'
            ]);
            let ob_dirLight = this.track[ob_scene_index](new THREE.DirectionalLight(0xffffff));
            ob_dirLight.position.set(10, 10, 10);
            this.ob_scene[ob_scene_index].add(ob_dirLight);
            this.ob_scene[ob_scene_index].add(this.track[ob_scene_index](new THREE.AmbientLight(0x404040)));
            ob_material = this.track[ob_scene_index](new THREE.MeshStandardMaterial({
                envMap: textureCube,
                roughness: 0.5,
                metalness: 1
            }));
            ob_box.computeVertexNormals();
        } else {
            ob_material = this.track[ob_scene_index](new THREE.MeshBasicMaterial({color: color}));
        }

        let ob_zone = this.track[ob_scene_index](new THREE.Mesh(ob_box, ob_material));
        ob_zone.name = "zone_" + zone_name;
        ob_zone.text = text;
        ob_zone.sortBy = "false";
        ob_zone.pos_x = x;
        ob_zone.pos_y = this.get_band(ob_scene_index, band_name).pos_y;
        ob_zone.pos_z = z;
        ob_zone.w = width;
        ob_zone.band_number = band_number;
        ob_zone.zone_number = zone_number;
        ob_zone.position.set(x, y, z);
        const zone = this.ob_scene[ob_scene_index].bands[band_number].zones[zone_number];
        this.add_background_image(ob_scene_index, ob_zone, zone.render?.backgroundImage,
            width, height, depth / 2 + 0.01, zone.render?.opacity ?? 1);

        this.ob_scene[ob_scene_index].objects.push(ob_zone);

        if (!band_name.includes("overview")) {
            this.add_text_sprite(ob_scene_index, ob_zone, text, 50, 0, 10, false,
                24, "normal", "normal", textColor, 'Arial');
        }

        let ob_band = this.ob_scene[ob_scene_index].getObjectByName(band_name);
        if (ob_band !== undefined) {
            ob_band.add(ob_zone);
        }
    };

    OB_TIMELINE.prototype.add_textBox = function (ob_scene_index, band_name, text, textColor, x, y, z, width, height,
                                                  depth, color, texture) {
        let ob_model_name = this.ob_scene[ob_scene_index].getObjectByName(band_name + "_" + text);
        if (ob_model_name !== undefined) return;
        if (isNaN(x)) x = 0;
        if (isNaN(y)) y = 0;
        if (isNaN(z)) z = 0;
        if (isNaN(width)) width = 0;
        if (isNaN(height)) height = 0;
        if (depth === undefined) depth = 1;
        if (color === undefined) {
            color = this.hex_Luminance(color, undefined);
        }

        let ob_box = this.track[ob_scene_index](new THREE.BoxGeometry(width, height, depth));
        let ob_material;
        if (texture !== undefined) {
            let loader = this.track[ob_scene_index](new THREE.CubeTextureLoader());
            loader.setCrossOrigin("");
            loader.setPath('three.js/examples/textures/cube/pisa/');
            let textureCube = loader.load([
                'px.png', 'nx.png',
                'py.png', 'ny.png',
                'pz.png', 'nz.png'
            ]);
            let ob_dirLight = this.track[ob_scene_index](new THREE.DirectionalLight(0xffffff));
            ob_dirLight.position.set(10, 10, 10);
            this.ob_scene[ob_scene_index].add(ob_dirLight);
            this.ob_scene[ob_scene_index].add(this.track[ob_scene_index](new THREE.AmbientLight(0x404040)));
            ob_material = this.track[ob_scene_index](new THREE.MeshStandardMaterial({
                envMap: textureCube,
                roughness: 0.5,
                metalness: 1
            }));
            ob_box.computeVertexNormals();
        } else {
            ob_material = this.track[ob_scene_index](new THREE.MeshBasicMaterial({color: color}));
        }
        ob_model_name = this.track[ob_scene_index](new THREE.Mesh(ob_box, ob_material));
        ob_model_name.name = band_name + "_" + text;
        ob_model_name.sortBy = "true";
        ob_model_name.pos_x = x;
        ob_model_name.pos_y = this.get_band(ob_scene_index, band_name).pos_y;
        ob_model_name.pos_z = z;
        ob_model_name.position.set(x, y, z);

        this.ob_scene[ob_scene_index].add(ob_model_name);
        this.ob_scene[ob_scene_index].objects.push(ob_model_name);
        this.add_text_sprite(ob_scene_index, ob_model_name, text, 0, 0, 10, false,
            24, "normal", "bold", textColor, 'Arial');

    };

    OB_TIMELINE.prototype.hex_Luminance = function (hex, lum) {
        // Validate and clean the hex string
        function validateHex(hex) {
            return String(hex).replace(/[^0-9a-f]/gi, '');
        }

        // Convert shorthand hex to full length
        function extendShortHex(hex) {
            if (hex.length === 3) {
                hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
            }
            return hex;
        }

        // Dynamically adjust luminance for very dark or light colors
        function calculateLuminanceAdjustment(hex) {
            const r = parseInt(hex.substring(0, 2), 16);
            const g = parseInt(hex.substring(2, 4), 16);
            const b = parseInt(hex.substring(4, 6), 16);

            const brightness = (r * 299 + g * 587 + b * 114) / 1000;

            // Set a fixed luminance adjustment for very dark colors
            if (brightness < 20) return 0.2; // Significantly lighten very dark colors
            else if (brightness > 200) return -0.2; // Darken very light colors
            else return 0.15; // No adjustment for mid-range colors
        }

        hex = extendShortHex(validateHex(hex));

        if (lum === undefined) {
            lum = calculateLuminanceAdjustment(hex);
        }

        if (lum === 0) lum = -0.15; // Default adjustment if not very dark or light

        let rgb = "#";
        for (let i = 0; i < 6; i += 2) {
            let colorComponent = parseInt(hex.substring(i, i + 2), 16);
            // Apply a fixed increase for very dark colors, ensuring visibility
            let newComponent = colorComponent + Math.round(255 * lum);
            colorComponent = Math.max(0, Math.min(255, newComponent));
            rgb += colorComponent.toString(16).padStart(2, '0');
        }

        return rgb;
    };


    OB_TIMELINE.prototype.create_zones = function (ob_scene_index) {
        if (this.staticData || this.ob_results?.remoteData) {
            for (const band of this.ob_scene[ob_scene_index].bands.filter(band => !band.name.includes("overview_"))) for (const zone of band.zones) {
                const stage=usesRecordStage(this,ob_scene_index),halfWidth=band.width/2;
                const start = Math.max(stage?-halfWidth:-Infinity,this.dateToBandPixelOffSet(ob_scene_index, band, zone.start));
                const end = Math.min(stage?halfWidth:Infinity,this.dateToBandPixelOffSet(ob_scene_index, band, zone.end));
                const width = end - start;
                if(stage && width<=0)continue;
                const height = zone.render.height || band.height;
                const mesh = this.track[ob_scene_index](new THREE.Mesh(
                    this.track[ob_scene_index](new THREE.BoxGeometry(width, height, 1)),
                    this.track[ob_scene_index](new THREE.MeshBasicMaterial({color: zone.render.color || "#f5c994",
                        transparent: true, opacity: zone.render.opacity ?? 0.25, depthWrite: false}))));
                mesh.position.set(start + width / 2, zone.render.verticalAlign === "top" ? (band.height - height) / 2 : 0, 1);
                this.add_background_image(ob_scene_index, mesh, zone.render.backgroundImage,
                    width, height, 0.51, zone.render.opacity ?? 0.25);
                this.ob_scene[ob_scene_index].getObjectByName(band.name).add(mesh);
                if (!band.name.includes("overview_")) {
                    const fontSize = zone.render.labelFontSize || 12;
                    const labelWidth = this.getTextWidth(zone.data.title, fontSize + 'px ' + this.fontFamily, 0);
                    const topInset = (band.intervalUnitPos === 'TOP' ? dateAxisHeight(band) : 0) +
                        (band.scaleHeader?.height || 0) + (band.secondaryScale?.height || 0) + (band.groupBy ? renderingFor(this).axis.groupHeaderHeight : 0);
                    const labelY = zone.render.labelPosition === 'bottom' ? -height / 2 + 36 :
                        Math.min(height / 2 - 20, band.height / 2 - mesh.position.y - topInset - fontSize / 2 - 5);
                    const labelX=this.recordVisuals?Math.max(start,-this.ob_scene[ob_scene_index].width/2)+labelWidth/2+6-mesh.position.x:
                        -width/2+labelWidth/2+6;
                    this.add_text_sprite(ob_scene_index, mesh, zone.data.title,
                        labelX, labelY, 2, false, fontSize, "normal", "bold", stage?"#193847":"#79552d", this.fontFamily);
                    mesh.children.at(-1).userData.zoneLabel = true;
                    if(stage) {
                        const visuals=renderingFor(this).recordVisuals,label=mesh.children.at(-1);
                        const ribbonZ=visuals.height*visuals.stageScale*.72;
                        const ribbon=this.track[ob_scene_index](new THREE.Mesh(
                            this.track[ob_scene_index](new THREE.BoxGeometry(width,3,34)),
                            this.track[ob_scene_index](new THREE.MeshBasicMaterial({color:zone.render.color || '#94b5a6',transparent:true,opacity:.8}))));
                        ribbon.position.set(0,labelY,ribbonZ);mesh.add(ribbon);
                        label.position.z=ribbonZ+1;label.position.y-=4;label.scale.multiplyScalar(1.4);
                        label.material.depthTest=false;label.material.depthWrite=false;label.renderOrder=40;
                    }
                    if(this.recordVisuals) {
                        const halfWidth=this.ob_scene[ob_scene_index].width/2;
                        const available=Math.min(start+width,halfWidth)-Math.max(start,-halfWidth);
                        mesh.children.find(child=>child.userData.zoneLabel).visible=available>=labelWidth+12;
                    }
                }
                // Normalized zones annotate time ranges. Let the native band
                // own pointer gestures instead of dragging these decorations
                // as if they were activities with saved geometry positions.
                mesh.traverse(decoration=>{decoration.raycast=()=>{};});
            }
            return;
        }
        for (let b = 0; b < this.ob_scene[ob_scene_index].bands.length; b++) {
            if (this.ob_scene[ob_scene_index].bands[b].name.includes("overview_")) continue;
            for (let z = 0; z < this.ob_scene[ob_scene_index].bands[b].zones.length; z++) {
                let x = this.dateToPixelOffSet(ob_scene_index, this.ob_scene[ob_scene_index].bands[b].zones[z].start,
                    this.ob_scene[ob_scene_index].bands[b].gregorianUnitLengths,
                    this.ob_scene[ob_scene_index].bands[b].intervalPixels);
                let y = 0;
                let zz = parseInt(this.ob_scene[ob_scene_index].bands[b].z) + 1;
                let w = x - this.dateToPixelOffSet(ob_scene_index, this.ob_scene[ob_scene_index].bands[b].zones[z].end,
                    this.ob_scene[ob_scene_index].bands[b].gregorianUnitLengths,
                    this.ob_scene[ob_scene_index].bands[b].intervalPixels);
                let h = this.ob_scene[ob_scene_index].bands[b].heightMax;
                let color = this.hex_Luminance(this.ob_scene[ob_scene_index].bands[b].zones[z].render.color);
                this.ob_scene[ob_scene_index].bands[b].zones[z].band_number = b;
                if (color === undefined) color = "#f8feff";
                this.add_zone(ob_scene_index, b, z, this.ob_scene[ob_scene_index].bands[b].name,
                    this.ob_scene[ob_scene_index].bands[b].zones[z].id,
                    this.ob_scene[ob_scene_index].bands[b].zones[z].data.text,
                    this.ob_scene[ob_scene_index].bands[b].textColor,
                    x, y, zz, w, h,
                    parseInt(this.ob_scene[ob_scene_index].bands[b].depth) + 1,
                    this.hex_Luminance(color, undefined),
                    undefined,
                    this.hex_Luminance(color, undefined));
            }
        }
    };

    OB_TIMELINE.prototype.create_bands = function (ob_scene_index, ob_set_bands) {
        if (ob_set_bands) {
            this.set_bands(ob_scene_index);
        }

        const currentScene = this.ob_scene[ob_scene_index];
        const bands = currentScene.bands;
        let coef = 1;

        bands.forEach(band => {
            this.add_band(
                ob_scene_index, band.name, band.x, band.y, band.z,
                band.width, band.heightMax, band.depth, band.color, band.texture
            );

            if (band.layout_name !== "NONE") {
                if (band.groupBy && (this.staticData || this.ob_results?.remoteData)) {
                    // A compact fixed heading leaves the time axis and records
                    // visible; grouping must not cover a column of the plot.
                    const heading = this.track[ob_scene_index](new THREE.Group());
                    heading.position.set(0, band.y + band.height / 2 - 12 -
                        (band.dateAxisMode === 'shared' ? dateAxisHeight(band) : 0), 25);
                    heading.userData.groupLabel = true;
                    const plane = this.track[ob_scene_index](new THREE.Mesh(
                        this.track[ob_scene_index](new THREE.PlaneGeometry(currentScene.width, 24)),
                        this.track[ob_scene_index](new THREE.MeshBasicMaterial({color:'#e0e7ee'}))));
                    heading.add(plane);
                    let label = String(band.layout_name);
                    const maxWidth = Math.max(30, currentScene.width - 28);
                    while (label.length > 1 && this.getTextWidth(label, 'bold 12px ' + band.fontFamily, 0) > maxWidth)
                        label = label.slice(0, -2) + '\u2026';
                    const width = this.getTextWidth(label, 'bold 12px ' + band.fontFamily, 0);
                    this.add_text_sprite(ob_scene_index, heading, label, -currentScene.width / 2 + width / 2 + 12,
                        0, 2, false, 12, 'normal', 'bold', '#233449', band.fontFamily);
                    heading.children.at(-1).fontSize = 48;
                    currentScene.add(heading);
                    return;
                }
                const adjustedZ = parseInt(band.z) + 50;
                const adjustedDepth = parseInt(band.depth) + 1;
                if (parseInt(band.layouts.max_name_length) <= 4) coef = 1.4;
                if (parseInt(band.layouts.max_name_length) >= 12) coef = .8;
                if (parseInt(band.layouts.max_name_length) >= 22) coef = .7;
                let adjustedWidth = parseInt(band.layouts.max_name_length) * 24 * coef;
                const adjustedX = -(currentScene.width / 2) + (adjustedWidth / 2);
                const luminanceColor = this.hex_Luminance(band.color, undefined);

                if (adjustedWidth > 0)
                    this.add_textBox(
                        ob_scene_index, band.name, band.layout_name, band.textColor,
                        adjustedX, band.y, adjustedZ, adjustedWidth,
                        band.heightMax, adjustedDepth, luminanceColor,
                        undefined, undefined
                    );
            }
        });
    };

    OB_TIMELINE.prototype.add_band = function (ob_scene_index, band_name, x, y, z, width, height, depth, color,
                                               texture) {
        let ob_band = this.ob_scene[ob_scene_index].getObjectByName(band_name);
        if (ob_band !== undefined) return;
        if (isNaN(x)) x = 0;
        if (isNaN(y)) y = 0;
        if (isNaN(z)) z = 0;
        if (isNaN(width)) width = 0;
        if (isNaN(height)) height = 0;
        if (depth === undefined) depth = 1;
        if (color === undefined) {
            color = this.track[ob_scene_index](new THREE.Color("rgb(114, 171, 173)"));
        } else {
            color = this.track[ob_scene_index](new THREE.Color(color));
        }

        let ob_box = this.track[ob_scene_index](new THREE.BoxGeometry(width, height, depth));
        let ob_material;
        if (this.ob_scene[ob_scene_index].ob_camera_type==='Perspective' && !band_name.includes('overview_')) {
            ob_material=this.ob_perspective.material(this.track[ob_scene_index],{color});
        } else if (texture !== undefined) {
            let loader = this.track[ob_scene_index](new THREE.CubeTextureLoader());
            loader.setCrossOrigin("");
            loader.setPath('three.js/examples/textures/cube/pisa/');
            let textureCube = loader.load([
                'px.png', 'nx.png',
                'py.png', 'ny.png',
                'pz.png', 'nz.png'
            ]);
            let ob_dirLight = this.track[ob_scene_index](new THREE.DirectionalLight(0xffffff));
            ob_dirLight.position.set(10, 10, 10);
            this.ob_scene[ob_scene_index].add(ob_dirLight);
            this.ob_scene[ob_scene_index].add(this.track[ob_scene_index](new THREE.AmbientLight(0x404040)));
            ob_material = this.track[ob_scene_index](new THREE.MeshStandardMaterial({
                envMap: textureCube,
                roughness: 0.5,
                metalness: 1
            }));
            ob_box.computeVertexNormals();
        } else {
            //this.ob_scene[ob_scene_index].group.add(this.track[ob_scene_index](new THREE.AmbientLight(0x404040)));
            this.ob_scene[ob_scene_index].add(this.track[ob_scene_index](new THREE.AmbientLight(0x404040)));
            ob_material = this.track[ob_scene_index](new THREE.MeshBasicMaterial({color: color}));
        }
        ob_band = this.track[ob_scene_index](new THREE.Mesh(ob_box, ob_material));
        if (this.recordVisuals && !band_name.includes('overview_')) {
            ob_material.transparent=true;ob_material.opacity=renderingFor(this).recordVisuals.bandOpacity;
            ob_material.depthWrite=ob_material.opacity===1;
        }
        ob_band.name = band_name;
        ob_band.pos_x = x;
        ob_band.pos_y = this.get_band(ob_scene_index, band_name).pos_y;
        ob_band.pos_z = z;
        ob_band.position.set(x, y, z);
        this.add_background_image(ob_scene_index, ob_band, this.get_band(ob_scene_index, band_name).backgroundImage,
            width, height, depth / 2 + 0.01);

        //this.ob_scene[ob_scene_index].group.add(ob_band);
        this.ob_scene[ob_scene_index].add(ob_band);
        this.ob_scene[ob_scene_index].objects.push(ob_band);

    };

    OB_TIMELINE.prototype.add_background_image = function (index, parent, image, width, height, z = 0.01, opacity = 1) {
        if (!backgroundImageURL(image) || !Number.isFinite(width) || !Number.isFinite(height) || !width || !height) return;
        const track = this.track[index];
        const material = track(new THREE.MeshBasicMaterial({color: '#ffffff', transparent: true, opacity,
            depthWrite: false}));
        const mesh = track(new THREE.Mesh(track(new THREE.PlaneGeometry(Math.abs(width), Math.abs(height))), material));
        mesh.position.z = z;
        mesh.visible = false;
        mesh.raycast = () => {};
        mesh.userData.backgroundImage = image;
        parent.add(mesh);
        const unsubscribe = this.backgroundTextures.subscribe(image, texture => {
            material.map = texture;
            material.needsUpdate = true;
            mesh.visible = true;
        });
        material.addEventListener('dispose', unsubscribe);
        return mesh;
    };

    OB_TIMELINE.prototype.destroy_scene = function (ob_scene_index, keepRenderer = false) {
        this.recordVisuals?.detach();
        this.ob_perspective?.detach();
        if (this.ob_scene === undefined || this.ob_scene[ob_scene_index] === undefined) return;
        this.ob_scene[ob_scene_index].cancelPan?.();
        this.ob_scene[ob_scene_index].bandSurfaces = [];
        for (let i = 0; i < this.ob_scene[ob_scene_index].children.length; i++) {
            try {
                this.ob_scene[ob_scene_index].remove(this.ob_scene[ob_scene_index].children[i]);
            } catch (e) {
            }
        }
        const renderer = this.ob_scene[ob_scene_index].ob_renderer;
        this.resTracker[ob_scene_index].dispose(keepRenderer ? renderer : undefined);
        if (!keepRenderer) {
            renderer?.domElement?.remove();
            delete this.ob_scene[ob_scene_index].ob_renderer;
        }

        this.ob_scene[ob_scene_index].objects = [];
    };

    OB_TIMELINE.prototype.ob_render = function (ob_scene_index) {
        //console.log("OB_TIMELINE.prototype.ob_render(ob_render_index=" + ob_scene_index + ")");
        this.ob_render_index = ob_scene_index;
        updateOverviewViewport(this, ob_scene_index);
        syncOverviewPanel(this, ob_scene_index);
        syncBandSurfaces(this, ob_scene_index);
        this.recordVisuals?.sync(ob_scene_index);
        this.ob_activity_focus?.sync(ob_scene_index);
        syncCurrentTime(this,ob_scene_index);
        this.ob_scene[ob_scene_index].ob_renderer.render(this.ob_scene[ob_scene_index],
            this.ob_scene[ob_scene_index].ob_camera);
    };

    OB_TIMELINE.prototype.get_backgroundColor = function () {
        if (this.ob_filters !== undefined) {
            for (let i = 0; i < this.ob_filters.length; i++) {
                try {
                    if (this.ob_filters[i].current === "yes")
                        return this.ob_filters[i].backgroundColor;
                } catch (e) {
                    return "";
                }
            }
        }
    };

    OB_TIMELINE.prototype.get_current_filter_value = function () {
        if (this.ob_filters !== undefined) {
            for (let i = 0; i < this.ob_filters.length; i++) {
                try {
                    if (this.ob_filters[i].current === "yes")
                        return this.ob_filters[i].filter_value;
                } catch (e) {
                    return "";
                }
            }
        }
    };

    OB_TIMELINE.prototype.get_current_sortBy = function () {
        if (this.ob_filters !== undefined) {
            for (let i = 0; i < this.ob_filters.length; i++) {
                try {
                    if (this.ob_filters[i].current === "yes")
                        return this.ob_filters[i].sortBy;
                } catch (e) {
                    return "";
                }
            }
        }
    };

    OB_TIMELINE.prototype.set_user_setting_and_filters = function (ob_scene_index, setting_and_filters) {
        if (setting_and_filters.openbexi_timeline !== undefined) {
            this.ob_loader?.cancel();
            this.ob_results?.captureRanges();
            if (this.ob_results) this.ob_results.regroupRange = this.ob_results.ranges.values().next().value;
            const settings = setting_and_filters.openbexi_timeline[0];
            const scene = this.ob_scene[ob_scene_index];
            this.name = settings.name;
            this.user = String(settings.user || this.ob_user_name || 'guest').toLowerCase();
            this.email = String(settings.email || '').toLowerCase();
            // The startup scene is already interactive when filters arrive.
            // Only the viewport can resize its canvas, time scales and docked
            // Overview together. A profile can omit sizes or echo an old window.
            if (!this.ob_viewport) {
                scene.top = settings.top ?? scene.top;
                scene.left = settings.left ?? scene.left;
                for (const dimension of ['width', 'height']) {
                    const size = Number(settings[dimension]);
                    if (Number.isFinite(size) && size > 0) scene[dimension] = size;
                }
            }
            scene.ob_camera_type = this.ob_perspective?.mode || settings.camera || scene.ob_camera_type;
            scene.sources = settings.sources;
            const multiples = parseInt(settings.multiples, 10);
            if (multiples > 0) {
                scene.new_multiples = settings.multiples;
                scene.multiples = multiples;
            }
            this.ob_filters = settings.filters || [];
            this.ob_filter_access = settings.filterAccess;
            const active = this.ob_filters.find(filter => filter.current === 'yes');
            scene.ob_filter_name = active?.name || '';
            scene.ob_filter_value = String(active?.filter_value || '').replaceAll("|", "_PIPE_")
                .replaceAll("+", "_PLUS_").replaceAll("%", "_PERC_")
                .replaceAll("(", "_PARL_").replaceAll(")", "_PARR_");
            this.backgroundColor = active?.backgroundColor || settings.backgroundColor;
            this.ob_sortBy = active?.sortBy || settings.sortBy || 'NONE';
            scene.bands[0].model[0].sortBy = this.ob_sortBy;
            const sorting = document.getElementById("ob_sort_by");
            if (sorting && !sorting.dataset.filterDraft) sorting.value = this.ob_sortBy;
            refreshPendingFilters(this);
            // Progressive rendering can reuse the scene. Refresh acknowledged
            // mutations here instead of waiting for a full scene rebuild.
            if (this.show_filters && this.ob_timeline_right_panel?.querySelector('.ob_filter_panel'))
                this.ob_create_filters(ob_scene_index, undefined, 'select_filter');
        }
    };

    OB_TIMELINE.prototype.update_scene = function (
        ob_scene_index,
        header,
        params,
        bands,
        model,
        sessions,
        camera,
        band,
        load_data
    ) {
        let ob_scene_update_required_with_no_reload = false;

        if (band !== null) {
            let x = band.position.x;
            if (band.name.match(/overview_/) && band.position.x_with_no_scale !== undefined) {
                x = band.position.x_with_no_scale;
            }
            if (band.pos_x > -x - this.ob_scene[ob_scene_index].width || x < band.pos_x + this.ob_scene[ob_scene_index].width) {
                clearInterval(this.ob_scene[ob_scene_index].ob_interval_move);
                this.reset_synced_time("new_view", ob_scene_index);
                this.load_data(ob_scene_index);
            } else {
                this.ob_render(ob_scene_index);
            }
        } else {
            if (this.first_sync === undefined) {
                this.first_sync = true;
                this.reset_synced_time("new_sync", ob_scene_index);
                //this.runEmptyTimeline(ob_scene_index);
                if (this.data && this.data.match(/^(https|http?):\/\//)) {
                    this.ob_read_filter(ob_scene_index, 0);
                } else if (this.data.includes("readDescriptor")) {
                    if (sessions.events.data !== undefined) {
                        this.ob_open_descriptor(ob_scene_index, sessions.events.data);
                    }
                } else {
                    try {
                        let ob_data = this.data.split("?");
                        let fileExtension = this.data && ob_data[0].match(/\.([^.]+)$/);
                        if (fileExtension !== null) {
                            if (fileExtension[1].toLowerCase() === "json") {
                                this.loadJSON(ob_scene_index);
                            }
                        }
                    } catch (e) {
                    }
                }
                return;
            }

            if (load_data === true) {
                this.load_data(ob_scene_index);
                return;
            }
            ob_scene_update_required_with_no_reload = true;
        }

        if (ob_scene_update_required_with_no_reload) {
            let that_scene = this;
            clearTimeout(this.update_this_scene);
            this.update_this_scene = setTimeout(function () {
                that_scene.update_all_timelines(ob_scene_index, header, params, bands, model, sessions, camera);
            }, 0);
        }
    };

    OB_TIMELINE.prototype.update_all_timelines = function (ob_scene_index, header, params, bands, model, sessions, camera) {
        // A queued rebuild can precede a new selection's first frame. Let that
        // selection use the rebuilt scene; interrupt only an active movement.
        if(this.ob_results?.focusAnimation?.started)this.ob_results.cancelFocus(false);
        ob_timelines.forEach(function (ob_timeline) {
                const populationStarted=performance.now();
                if (ob_scene_index === undefined)
                    ob_scene_index = 0;
                if (ob_timeline.name === params[0].name) {
                    ob_timeline.ob_viewport?.measure();
                    const pendingTime = ob_timeline.ob_scene[ob_scene_index].ob_pan_time;
                    if ((ob_timeline.staticData || ob_timeline.ob_results?.remoteData) && Number.isFinite(pendingTime)) {
                        ob_timeline.ob_scene.sync_time = pendingTime;
                        delete ob_timeline.ob_scene[ob_scene_index].ob_pan_time;
                    }
                    // Keep the last painted canvas mounted until the new bands
                    // and activities are ready for the next synchronous render.
                    ob_timeline.destroy_scene(ob_scene_index, true);
                    ob_timeline.header = header;
                    ob_timeline.params = params;
                    ob_timeline.ob_scene[ob_scene_index].bands = bands;
                    ob_timeline.ob_scene[ob_scene_index].model = model;
                    ob_timeline.ob_scene[ob_scene_index].sessions = sessions;
                    ob_timeline.ob_set_scene(ob_scene_index);
                    ob_timeline.ob_scene_init(ob_scene_index);
                    if (ob_timeline.ob_viewport) ob_timeline.ob_scene[ob_scene_index].width=ob_timeline.ob_viewport.plotWidth;
                    ob_timeline.set_bands(ob_scene_index);
                    ob_timeline.ob_scene[ob_scene_index].ob_camera_type = ob_timeline.ob_perspective?.mode || camera;
                    if (ob_timeline.ob_results?.supported) {
                        ob_timeline.ob_results.computeMap();
                        for (const band of ob_timeline.ob_scene[ob_scene_index].bands)
                            ob_timeline.ob_results.applyScale(band, ob_timeline.ob_scene[ob_scene_index].width);
                    }
                    ob_timeline.set_sessions(ob_scene_index);
                    ob_timeline.ob_set_body_menu(ob_scene_index);
                    ob_timeline.ob_set_renderer(ob_scene_index);
                    ob_timeline.create_bands(ob_scene_index, false);
                    ob_timeline.create_zones(ob_scene_index);
                    if (ob_timeline.params[0].showCurrentTime !== false)
                        ob_timeline.add_line_current_time(ob_scene_index,
                            new Date(ob_timeline.get_current_time()), "rgb(243,23,51)");
                    ob_timeline.center_bands(ob_scene_index);
                    ob_timeline.ob_start_clock(ob_scene_index);
                    if (ob_timeline.ob_scene[ob_scene_index].show_calendar)
                        ob_timeline.ob_create_calendar(ob_scene_index,
                            new Date(ob_timeline.ob_scene[ob_scene_index].date_cal));
                    if (ob_timeline.show_filters)
                        ob_timeline.ob_create_filters(ob_scene_index, undefined, "select_filter");
                    // Apply filter if any here:
                    let regex = ob_timeline.build_sessions_filter(ob_scene_index, "");
                    ob_timeline.create_sessions(ob_scene_index, false, regex);
                    ob_timeline.create_segments_and_dates(ob_scene_index);
                    //if (ob_timeline.ob_scene[ob_scene_index].ready=== true)
                    ob_timeline.ob_set_camera(ob_scene_index);
                    ob_timeline.ob_results?.updateUI();
                    ob_timeline.ob_viewport?.layout();
                    ob_timeline.ob_timeline_panel.dispatchEvent(new CustomEvent("timeline-rendered", {bubbles: true}));
                }
                try {
                    const results=ob_timeline.ob_results,meta=results?.remoteMetadata,counts=results?.snapshot?.counts?.eligible;
                    if (counts && ob_timeline.name===params[0].name) {
                        const timing={requestId:meta?.requestId || '',loadId:meta?.loadId || '',
                            requestMs:meta?.clientRequestMs,clientBuildMs:Math.round(performance.now()-populationStarted),
                            responseToBuildMs:meta?.receivedAt===undefined?undefined:Math.round(performance.now()-meta.receivedAt),...counts};
                        const scene=ob_timeline.ob_scene[ob_scene_index],band=scene.bands.find(band=>!band.name.includes('overview_'));
                        const mesh=band && scene.getObjectByName(band.name),frame=ob_timeline.ob_timeline_body_frame;
                        if(mesh) {
                            const left=(frame.scrollLeft || 0)-scene.width/2-mesh.position.x;
                            const width=ob_timeline.ob_viewport?scene.width:frame.clientWidth || scene.width;
                            timing.viewFrom=ob_timeline.pixelOffSetToBandDate(ob_scene_index,band,left).toISOString();
                            timing.viewTo=ob_timeline.pixelOffSetToBandDate(ob_scene_index,band,left+width).toISOString();
                        }
                        ob_timeline.ob_last_population=timing;
                        timelineTrace('INFO', `timeline-client [${timing.requestId || (ob_timeline.staticData?'local':'uncorrelated')}] populated ${counts.sessions} session(s), ${counts.events} event(s); `+
                            `client build=${timing.clientBuildMs} ms; request=${timing.requestMs===undefined?(ob_timeline.staticData?'local':'unknown'):timing.requestMs+' ms'}; scene=${ob_scene_index}; `+
                            `view min=${timing.viewFrom || 'unknown'}; date marker=${ob_timeline.ob_markerDate?.toISOString() || 'unknown'}; view max=${timing.viewTo || 'unknown'}`);
                    }
                } catch (e) {
                }
            }
        );
        return null;
    };

    OB_TIMELINE.prototype.update_time_marker = function (ob_date) {
        if (ob_date !== undefined) {
            this.ob_markerDate = ob_date;
        }

        // Update the main time marker style and position if it exists
        if (this.ob_marker) {
            this.ob_marker.style.visibility = "visible";
            this.ob_marker.style.zIndex = "99999";
            const markerWidth = parseInt(this.ob_marker.style.width, 10);
            const halfHeaderWidth = this.ob_timeline_header.offsetWidth / 2;
            this.ob_marker.style.top = (parseInt(this.ob_timeline_header.style.height, 10) - 14) + "px";
            this.ob_marker.style.left = (halfHeaderWidth - markerWidth / 2) + "px";
        }

        // Update the text time marker if innerText is defined
        if (this.ob_time_marker.innerText !== undefined) {
            this.ob_time_marker.style.visibility = "visible";
            this.ob_time_marker.style.zIndex = "99999";
            this.ob_time_marker.style.top = "0px";
            this.ob_time_marker.style.left = (this.ob_timeline_header.offsetWidth / 2 - 200) + "px";

            // Set the text based on the timeZone
            const dateString = this.staticData ? this.formatEventDate(this.ob_markerDate) :
                this.ob_results?.remoteData && this.timeZone === 'UTC' ? formatTimelineDate(this.ob_markerDate, 'yyyy-MM-dd HH:mm') :
                    this.ob_markerDate.toString().substring(0, 25);
            this.ob_time_marker.innerText = `${this.title} - ${dateString}` + (this.timeZone === "UTC" ? " - " + (this.params[0].timeZoneLabel || "UTC") : "");

            if (this.ob_views !== undefined)
                this.ob_views.layoutToolbar();

            // Calendar updates if available
            if (this.ob_cal) {
                this.ob_cal.goto(this.ob_markerDate);
                this.ob_cal.set(this.ob_markerDate);
            }
        }
    };


    OB_TIMELINE.prototype.sync_bands = function (ob_scene_index, ob_band, x) {
        if (!ob_band) return;

        const currentScene = this.ob_scene[ob_scene_index];
        const bands = currentScene.bands;
        let scale1, scale2, matchingBand;

        // Find the band that matches the given ob_band and update its properties
        for (let i = 0, len = bands.length; i < len; i++) {
            if (bands[i].name === ob_band.name) {
                matchingBand = bands[i];
                break;
            }
        }

        if (matchingBand) {
            if ((this.staticData || this.ob_results?.remoteData) && bands.some(band => band.timeScale)) {
                const anchor = this.dateToBandPixelOffSet(ob_scene_index, matchingBand, this.ob_scene.sync_time);
                this.ob_markerDate = this.pixelOffSetToBandDate(ob_scene_index, matchingBand, anchor - x);
                matchingBand.x = x;
                for (const band of bands) {
                    const mesh = currentScene.getObjectByName(band.name);
                    if (!mesh || mesh === ob_band) continue;
                    if (this.ob_results?.supported && band.name.includes('overview_')) { mesh.position.x = 0; continue; }
                    ob_band.position.x_with_no_scale = mesh.position.x;
                    mesh.position.x = this.dateToBandPixelOffSet(ob_scene_index, band, this.ob_scene.sync_time) -
                        this.dateToBandPixelOffSet(ob_scene_index, band, this.ob_markerDate);
                }
                if (this.ob_results?.supported && matchingBand.name.includes('overview_')) ob_band.position.x = 0;
                this.update_time_marker();
                return;
            }
            this.ob_markerDate = this.pixelOffSetToDate(
                ob_scene_index, -x, matchingBand.gregorianUnitLengths, matchingBand.intervalPixels
            );
            matchingBand.x = x;
            scale1 = matchingBand.gregorianUnitLengths / matchingBand.intervalPixels;
        }

        // Update other bands based on the matching band
        for (let i = 0, len = bands.length; i < len; i++) {
            const band = bands[i];
            if (band.name !== ob_band.name) {
                const markerDate2 = this.pixelOffSetToDate(
                    ob_scene_index, x, band.gregorianUnitLengths, band.intervalPixels
                );
                const incrementPixelOffSet2 = this.dateToPixelOffSet(
                    ob_scene_index, markerDate2, band.gregorianUnitLengths, band.intervalPixels
                );
                scale2 = band.gregorianUnitLengths / band.intervalPixels;

                const ob_band2 = currentScene.getObjectByName(band.name);
                if (ob_band2) {
                    ob_band.position.x_with_no_scale = ob_band2.position.x;
                    ob_band2.position.x = incrementPixelOffSet2 / (scale2 / scale1);
                }
            }
        }

        this.update_time_marker();
    };


    OB_TIMELINE.prototype.move_band = function (ob_scene_index, ob_band_name, x, y, z, ob_sync) {
        if (isNaN(x)) return;

        let ob_band = this.ob_scene[ob_scene_index].getObjectByName(ob_band_name);
        if (ob_band === undefined) return;
        ob_band.position.set(x, y, z);
        if (ob_sync)
            this.sync_bands(ob_scene_index, ob_band, x, y, z);

    };

    OB_TIMELINE.prototype.create_segments_and_dates = function (ob_scene_index) {
        const scene = this.ob_scene[ob_scene_index];
        scene.bandSurfaces = [];
        for (const band of scene.bands) {
            const ob_band = scene.getObjectByName(band.name);
            if (band.timeScale) {
                scene.bandSurfaces.push(prepareBandSurface(this, ob_scene_index, band, ob_band));
                continue;
            }
            let incrementPixelOffSet = this.dateToPixelOffSet(ob_scene_index, band.minDate, band.gregorianUnitLengths, band.intervalPixels);
            let maxPixelOffSet = this.dateToPixelOffSet(ob_scene_index, band.maxDate, band.gregorianUnitLengths, band.intervalPixels);

            let lastLabel = -Infinity;
            while (parseInt(incrementPixelOffSet) < parseInt(maxPixelOffSet) + parseInt(band.intervalPixels)) {
                this.createSegment(ob_scene_index, band, incrementPixelOffSet);
                if (band.showDateAxis !== false) {
                    const label = this.pixelOffSetToDateText(ob_scene_index, incrementPixelOffSet, band.gregorianUnitLengths,
                        band.intervalPixels, band.intervalUnit, band.dateFormat);
                    const halfLabel = this.getTextWidth(label, 'bold ' + Math.max(12, band.fontSizeInt) + 'px ' + band.fontFamily, 10) / 2;
                    if (incrementPixelOffSet - halfLabel >= lastLabel + 10) {
                        this.createDateText(ob_scene_index, ob_band, band, incrementPixelOffSet);
                        lastLabel = incrementPixelOffSet + halfLabel;
                    }
                }
                if (band.subIntervalPixels !== "NONE") {
                    this.createSubSegments(ob_scene_index, band, incrementPixelOffSet);
                }
                incrementPixelOffSet = parseInt(incrementPixelOffSet) + parseInt(band.intervalPixels);
            }
        }
        this.render_band_scale_headers(ob_scene_index);
    };

    // Normalized file/server snapshots share a bounded prepared drawing area.
    // Recenter before the next full-width drag can expose its edges.
    OB_TIMELINE.prototype.finish_static_pan = function (ob_scene_index) {
        const scene = this.ob_scene[ob_scene_index];
        if (this.ob_results?.supported) this.ob_results.endGesture();
        this.ob_loader?.navigationChanged();
        if (!(this.staticData || this.ob_results?.remoteData) || !Number.isFinite(scene.ob_pan_time)) return;
        const needsData = scene.bands.filter(band => !band.name.includes('overview_')).some(band => {
            const mesh = scene.getObjectByName(band.name);
            if (!mesh) return false;
            if (Math.abs(mesh.position.x) > scene.width / 2) return true;
            const left = -scene.width / 2 - mesh.position.x;
            const right = scene.width / 2 - mesh.position.x;
            let preparedLeft = -band.width / 2, preparedRight = band.width / 2;
            if (band.timeScale) {
                preparedLeft = Math.max(preparedLeft, band.timeScale.toPixel(band.timeScale.contextFrom));
                preparedRight = Math.min(preparedRight, band.timeScale.toPixel(band.timeScale.contextTo));
            }
            return left < preparedLeft || right > preparedRight;
        });
        if (needsData) {
            if (this.ob_results?.supported) {
                // Ranges were captured using the pinned projection at gesture
                // end. Do not capture them again after replacing that projection.
                this.ob_results.navigationMap = this.ob_results.map;
                this.ob_results.pending = true;
                if (this.staticData) this.load_data(ob_scene_index);
                else this.ob_results.request();
            } else {
                this.reset_synced_time('new_view', ob_scene_index);
                this.load_data(ob_scene_index);
            }
        }
    };

    OB_TIMELINE.prototype.render_band_scale_headers = function (index) {
        const scene = this.ob_scene[index];
        for (const band of scene.bands) {
            const header = band.scaleHeader;
            const secondary = band.secondaryScale?.step ? band.secondaryScale : null;
            if (band.showDateAxis === false && !header && !secondary) continue;
            const parent = scene.getObjectByName(band.name);
            const surface = scene.bandSurfaces?.find(item => item.mesh === parent);
            const group = new THREE.Group();
            group.name = band.name + '_scale_headers';
            if(usesRecordStage(this,index))group.position.z=renderingFor(this).recordVisuals.height*renderingFor(this).recordVisuals.stageScale;
            parent.add(group);
            const text = (label, x, y, color, tag) => {
                this.add_text_sprite(index, group, label, x, y, 22, false, 11,
                    'normal', 'normal', color, band.fontFamily);
                const sprite = group.children.at(-1);
                sprite.userData[tag] = true;
                if (tag !== 'secondaryScaleLabel') surface?.fixed.push({object: sprite, x});
                return sprite;
            };
            const strip = (height, top, color, tag) => {
                const mesh = this.track[index](new THREE.Mesh(this.track[index](new THREE.PlaneGeometry(band.width, height)),
                    this.track[index](new THREE.MeshBasicMaterial({color, depthWrite: true}))));
                mesh.position.set(0, top - height / 2, 20);
                mesh.userData[tag] = true;
                mesh.raycast = () => {};
                group.add(mesh);
                surface?.fixed.push({object: mesh, x: 0});
            };
            const sharedAxisHeight = band.dateAxisMode === 'shared' ? dateAxisHeight(band) : 0;
            let top = band.height / 2 - (band.groupBy ? renderingFor(this).axis.groupHeaderHeight : 0) - sharedAxisHeight;
            if (header && !usesRecordStage(this,index)) {
                const height = header.height || 38;
                strip(height, top, header.color || renderingFor(this).axis.scaleHeaderColor, 'scaleHeader');
                const labelWidth = this.getTextWidth(header.label || '', '11px ' + band.fontFamily, 0);
                text(header.label || '', -scene.width / 2 + labelWidth / 2 + 18, top - height / 2,
                    header.textColor || renderingFor(this).axis.scaleHeaderText, 'scaleHeaderLabel');
                text(header.unit || '', 0, top - height / 2, header.textColor || renderingFor(this).axis.scaleHeaderText, 'scaleHeaderUnit');
                top -= height;
            }
            if (secondary) {
                const height = secondary.height || 25;
                strip(height, top, secondary.color || renderingFor(this).axis.secondaryColor, 'secondaryScaleStrip');
                const from = this.pixelOffSetToBandDate(index, band, -band.width / 2).getTime();
                const to = this.pixelOffSetToBandDate(index, band, band.width / 2).getTime();
                const row = surface || {band}, y = top - height / 2;
                row.secondary = {labels: [], create: (label, x) =>
                    text(label, x, y, secondary.textColor || renderingFor(this).axis.secondaryText, 'secondaryScaleLabel')};
                drawSecondaryTicks(this, index, row, from, to);
                top -= height;
            }
            const axisHeight = dateAxisHeight(band);
            if (!axisHeight) continue;
            const axisTop = sharedAxisHeight ? band.height / 2 :
                band.intervalUnitPos === 'TOP' ? top : -band.height / 2 + axisHeight;
            strip(axisHeight, axisTop, renderingFor(this).axis.background, 'dateAxis');
            const boundary = band.intervalUnitPos === 'TOP' ? axisTop - axisHeight : axisTop;
            strip(1, boundary, renderingFor(this).axis.separatorColor, 'dateAxisSeparator');
        }
    };

    OB_TIMELINE.prototype.createSegment = function (ob_scene_index, band, incrementPixelOffSet) {
        const heightMaxHalf = band.heightMax / 2;
        if(this.ob_scene[ob_scene_index].ob_camera_type==='Perspective') {
            this.add_segment(ob_scene_index,band.name,incrementPixelOffSet,heightMaxHalf,5,band.heightMax,band.dateColor,true);
            return;
        }
        this.add_segment(ob_scene_index, band.name, incrementPixelOffSet, heightMaxHalf, 5, band.heightMax, band.dateColor, false);
        this.add_segment(ob_scene_index, band.name, incrementPixelOffSet + 0.15, heightMaxHalf, 5, band.heightMax, band.color, false);
    };

    OB_TIMELINE.prototype.createDateText = function (ob_scene_index, ob_band, band, incrementPixelOffSet, format = band.dateFormat, slot = {}) {
        const text = band.timeScale ? formatTimelineValue(this.pixelOffSetToBandDate(ob_scene_index, band, incrementPixelOffSet),
            this.staticTimeAxis, format, this.params[0].displayOffsetMinutes || 0) :
            this.pixelOffSetToDateText(ob_scene_index, incrementPixelOffSet, band.gregorianUnitLengths, band.intervalPixels, band.intervalUnit, band.dateFormat);
        const textX = incrementPixelOffSet - (band.fontSizeInt / 2) + 6;
        if (slot.label) {
            const label = slot.label;
            label.position.x = label.pos_x = textX;
            if (label.text !== text) {
                label.text = text;
                if (usesRecordStage(this, ob_scene_index)) label.scale.multiplyScalar(1.6);
            }
            if (slot.secondary) {
                const time = this.pixelOffSetToBandDate(ob_scene_index, band, incrementPixelOffSet);
                const secondary = formatTimelineDate(time, band.secondaryScale.format, 0, band.secondaryScale.origin);
                slot.secondary.position.x = slot.secondary.pos_x = textX;
                if (slot.secondary.text !== secondary) slot.secondary.text = secondary;
            }
            return;
        }
        const textY = this.calculateTextYPosition(band);
        this.add_text_sprite(ob_scene_index, ob_band, text, textX, textY, 24, false, Math.max(renderingFor(this).axis.minimumFontSize, band.fontSizeInt),
            band.fontStyle, 'bold', renderingFor(this).axis.textColor, band.fontFamily);
        const label = ob_band.children.at(-1);
        slot.label = label;
        label.backgroundColor = renderingFor(this).axis.background;
        label.fontSize = 48;
        label.userData.dateLabel = true;
        if(usesRecordStage(this,ob_scene_index)) {
            label.scale.multiplyScalar(1.6);
            label.position.z+=renderingFor(this).recordVisuals.height*renderingFor(this).recordVisuals.stageScale;
            label.raycast=()=>{};
        }
        if(this.ob_scene[ob_scene_index].ob_camera_type==='Perspective') {
            label.material.depthTest=false;label.material.depthWrite=false;label.renderOrder=40;
        }
        if (this.staticData && band.secondaryScale && !band.secondaryScale.step) {
            const time = this.pixelOffSetToBandDate(ob_scene_index, band, incrementPixelOffSet);
            const secondary = formatTimelineDate(time, band.secondaryScale.format, 0, band.secondaryScale.origin);
            this.add_text_sprite(ob_scene_index, ob_band, secondary, textX, band.height / 2 - band.fontSizeInt, 5,
                false, band.fontSizeInt, band.fontStyle, band.fontWeight, band.dateColor, band.fontFamily);
            slot.secondary = ob_band.children.at(-1);
        }
    };

    OB_TIMELINE.prototype.calculateTextYPosition = function (band) {
        const heightMaxHalf = band.heightMax / 2;
        if (band.dateAxisMode === 'shared') return heightMaxHalf - dateAxisHeight(band) / 2;
        if (band.intervalUnitPos === "TOP") {
            return heightMaxHalf - (band.scaleHeader?.height || 0) - (band.secondaryScale?.height || 0) -
                (band.groupBy ? renderingFor(this).axis.groupHeaderHeight : 0) - dateAxisHeight(band) / 2;
        }
        return -parseInt(band.heightMax) / 2 + dateAxisHeight(band) / 2;
    };

    OB_TIMELINE.prototype.createSubSegments = function (ob_scene_index, band, incrementPixelOffSet) {
        let incrementSubPixelOffSet = parseInt(band.subIntervalPixels);
        const heightMaxHalf = band.heightMax / 2;
        while (parseInt(incrementPixelOffSet) + incrementSubPixelOffSet < parseInt(incrementPixelOffSet) + parseInt(band.intervalPixels)) {
            this.add_segment(ob_scene_index, band.name, incrementPixelOffSet + incrementSubPixelOffSet, heightMaxHalf, 5, band.heightMax, band.dateColor, true);
            this.add_segment(ob_scene_index, band.name, incrementPixelOffSet + incrementSubPixelOffSet + 0.20, heightMaxHalf, 5, band.heightMax, band.color, true);
            incrementSubPixelOffSet += parseInt(band.subIntervalPixels);
        }
    };

    OB_TIMELINE.prototype.get_first_free_tracks = function (ob_scene_index, ob_busy_tracks, session, i) {
        const band = this.ob_scene[ob_scene_index].bands[i];
        const trackIncrement = band.trackIncrement;
        const activitiesLength = session.activities.length;
        let ob_current_track = band.maxY - band.fontSizeInt - trackIncrement;

        if (ob_busy_tracks.length === 0) {
            return ob_current_track;
        }

        for (let t = 0; t < ob_busy_tracks.length; t++) {
            try {
                let ob_count_track;
                const busyTrack = ob_busy_tracks[t];
                if (ob_current_track > busyTrack) {
                    ob_count_track = Math.abs(ob_current_track - busyTrack) / trackIncrement;
                    if (isNaN(ob_count_track)) {
                        return ob_current_track;
                    }
                    if (t !== 0 && ob_count_track > activitiesLength) {
                        return ob_current_track - (activitiesLength * trackIncrement);
                    }
                    if (ob_count_track > activitiesLength) {
                        return ob_current_track;
                    }
                } else {
                    const nextBusyTrack = ob_busy_tracks[t + 1];
                    ob_count_track = Math.abs(busyTrack - nextBusyTrack) / trackIncrement - activitiesLength;
                    if (isNaN(ob_count_track)) {
                        ob_current_track = ob_busy_tracks[ob_busy_tracks.length - 1] - trackIncrement;
                        return ob_current_track;
                    }
                    if (ob_count_track > activitiesLength) {
                        return busyTrack - (activitiesLength * trackIncrement);
                    }
                }
                ob_current_track -= (activitiesLength * trackIncrement);
            } catch (e) {
                ob_current_track = ob_busy_tracks[ob_busy_tracks.length - 1] - trackIncrement;
                return ob_current_track;
            }
        }
        return ob_busy_tracks[ob_busy_tracks.length - 1] - (activitiesLength * trackIncrement);
    };


    OB_TIMELINE.prototype.get_room_for_session = function (ob_scene_index, sessions, session, i, j) {
        let ob_busy_tracks = [];
        const band = this.ob_scene[ob_scene_index].bands[i];

        band.track = band.maxY - band.fontSizeInt;
        band.track -= band.trackIncrement;

        // Check overlapping with the current session
        for (let l = 0; l < j; l++) {
            let currentSession = sessions[l];
            let isOverlapX =
                (session.original_x >= currentSession.original_x &&
                    session.original_x + session.total_width <= currentSession.original_x + currentSession.total_width) ||
                (session.original_x + session.total_width >= currentSession.original_x &&
                    session.original_x + session.total_width <= currentSession.original_x + currentSession.total_width) ||
                (session.original_x >= currentSession.original_x &&
                    session.original_x <= currentSession.original_x + currentSession.total_width) ||
                (session.original_x <= currentSession.original_x &&
                    session.original_x + session.total_width >= currentSession.original_x + currentSession.total_width);

            if (isOverlapX) {
                for (let a = 0; a < currentSession.activities.length; a++) {
                    ob_busy_tracks.push(currentSession.activities[a].y);
                }
            }
        }

        ob_busy_tracks.sort((a, b) => b - a);

        // Adjust minY to make enough room for the current session
        let ob_first_free_track = this.get_first_free_tracks(ob_scene_index, ob_busy_tracks, session, i);
        if (ob_first_free_track <= band.minY +
            band.trackIncrement) {
            this.ob_scene[ob_scene_index].bands.updated = true;
            band.minY = ob_first_free_track -
                (session.activities.length * band.trackIncrement) -
                band.trackIncrement;
        }
        return ob_first_free_track;
    };

    OB_TIMELINE.prototype.getTextWidth = function (text, font, margin, cache = true) {
        const cacheKey = `${text}-${font}`;
        this.measureCache = this.measureCache || {};

        // Check if we have this measurement in the cache
        if (this.measureCache[cacheKey]) {
            return this.measureCache[cacheKey] + margin;
        }

        try {
            let canvas = this.getTextWidth.canvas || (this.getTextWidth.canvas = document.createElement("canvas"));
            let context = canvas.getContext("2d");
            context.font = font;
            let metrics = context.measureText(text);
            const width = metrics.actualBoundingBoxRight - metrics.actualBoundingBoxLeft;

            // Cache this measurement for future use
            if (cache) this.measureCache[cacheKey] = width;

            return width + margin;
        } catch (e) {
            return 0;
        }
    };


    OB_TIMELINE.prototype.getSessionWidth = function (activities) {
        // Early return if the activities array is empty
        if (activities.length === 0) {
            return 0;
        }

        // Initialize min_x and max_x with positive and negative infinity, respectively
        let min_x = Infinity;
        let max_x = -Infinity;

        // Use try-catch for error handling
        try {
            // Use a traditional for loop for better performance
            const len = activities.length;
            for (let i = 0; i < len; i++) {
                const activity = activities[i];
                // Calculate the rightmost x coordinate of the current activity
                const right_x = activity.x + activity.width;

                // Update min_x and max_x
                min_x = Math.min(min_x, activity.x);
                max_x = Math.max(max_x, right_x);
            }
        } catch (e) {
            // Handle exceptions here if needed
            timelineTrace('ERROR', "An error occurred:", e);
            return activities[0].width;
        }

        // Calculate and return the session width
        return max_x - min_x;
    };

    OB_TIMELINE.prototype.getSessionTotalWidth = function (activities) {
        const len = activities.length;
        if (len === 0) {
            return 0;
        }

        let min_x = Infinity;
        let max_x = -Infinity;

        try {
            let activity, right_x;
            for (let i = 0; i < len; ++i) {
                activity = activities[i];
                right_x = activity.x + activity.total_width;

                if (right_x > max_x) max_x = right_x;
                if (activity.x < min_x) min_x = activity.x;
            }
        } catch (e) {
            timelineTrace('ERROR', "An error occurred:", e);
            return activities[0].total_width;
        }

        return max_x - min_x;
    };


    OB_TIMELINE.prototype.getSessionY = function (activities, h) {
        let ob_y = activities[0].y;

        if (activities.length < 2) {
            return ob_y;
        }

        try {
            ob_y = activities[0].y - h / 2 + activities[0].height;
        } catch (e) {
            timelineTrace('ERROR', e);
            return parseInt(ob_y);
        }

        return parseInt(ob_y);
    };

    OB_TIMELINE.prototype.getSessionX = function (activities) {
        let ob_x = activities[0].x;

        if (activities.length < 2) {
            return ob_x;
        }

        try {
            for (let i = 1; i < activities.length; i++) {
                if (activities[i].x < ob_x) {
                    ob_x = activities[i].x;
                }
            }
        } catch (e) {
            timelineTrace('ERROR', e);
            return parseInt(ob_x);
        }

        return parseInt(ob_x);
    };

    OB_TIMELINE.prototype.getSessionX_Relative = function (activities, total_w) {
        let ob_x = activities[0].x;

        if (activities.length < 2) {
            return ob_x;
        }

        try {
            for (let i = 1; i < activities.length; i++) {
                if (activities[i].x < ob_x) {
                    ob_x = activities[i].x;
                }
            }
            ob_x += total_w / 2;
        } catch (e) {
            timelineTrace('ERROR', e);
            return parseInt(ob_x);
        }

        return parseInt(ob_x);
    };


    OB_TIMELINE.prototype.getSession_originalX = function (activities) {
        let ob_x = activities[0].original_x;

        if (activities.length < 2) {
            return ob_x;
        }

        try {
            for (let i = 1; i < activities.length; i++) {
                if (activities[i].original_x > ob_x) {
                    ob_x = activities[i].original_x;
                }
            }
        } catch (e) {
            timelineTrace('ERROR', e);
            return parseInt(ob_x);
        }

        return parseInt(ob_x);
    };

    OB_TIMELINE.prototype.init_activities = function (ob_scene_index, band_index, session_index) {
        let y = 0;
        let z = 5;
        let h = 0;
        let w = 0;
        let textWidth = 0;
        let pixelOffSetStart = 0;
        let pixelOffSetEnd = 0;
        let original_pixelOffSetStart = 0;
        let original_pixelOffSetEnd = 0;
        let ob_band_index = band_index === 0 ? 1 : 0;
        let ob_coef_overview = 1;

        if (this.ob_scene[ob_scene_index].bands[band_index].name.match(/overview_/)) {
            ob_coef_overview = this.ob_scene[ob_scene_index].bands[ob_band_index].gregorianUnitLengths /
                this.ob_scene[ob_scene_index].bands[band_index].gregorianUnitLengths;
        }

        const activities = this.ob_scene[ob_scene_index].bands[band_index].sessions[session_index].activities;

        for (let a = 0; a < activities.length; a++) {
            const activity = activities[a];
            const {data} = activity;

            if (data !== undefined && data !== null) {
                if (data.title === undefined) {
                    data.title = "";
                }
                pixelOffSetStart = this.dateToPixelOffSet(ob_scene_index, activity.start,
                    this.ob_scene[ob_scene_index].bands[band_index].gregorianUnitLengths,
                    this.ob_scene[ob_scene_index].bands[band_index].intervalPixels);

                pixelOffSetEnd = this.dateToPixelOffSet(ob_scene_index, activity.end,
                    this.ob_scene[ob_scene_index].bands[band_index].gregorianUnitLengths,
                    this.ob_scene[ob_scene_index].bands[band_index].intervalPixels);

                if (activity.original_start !== undefined && activity.original_start !== "") {
                    original_pixelOffSetStart = this.dateToPixelOffSet(ob_scene_index, activity.original_start,
                        this.ob_scene[ob_scene_index].bands[band_index].gregorianUnitLengths,
                        this.ob_scene[ob_scene_index].bands[band_index].intervalPixels);

                    activity.original_pixelOffSetStart = original_pixelOffSetStart;
                    activity.original_x = parseInt(original_pixelOffSetStart);
                } else {
                    activity.original_x = parseInt(pixelOffSetStart);
                }

                if (activity.original_end !== undefined && activity.original_end !== "") {
                    original_pixelOffSetEnd = this.dateToPixelOffSet(ob_scene_index, activity.original_end,
                        this.ob_scene[ob_scene_index].bands[band_index].gregorianUnitLengths,
                        this.ob_scene[ob_scene_index].bands[band_index].intervalPixels);

                    activity.original_pixelOffSetEnd = parseInt(original_pixelOffSetEnd);
                }

                let add_tolerance = 0;

                if (activity.data.tolerance !== undefined &&
                    activity.data.tolerance !== "" &&
                    activity.end !== "" &&
                    activity.data.tolerance >= 0) {
                    add_tolerance = parseInt(activity.data.tolerance);
                }
                let add_image = 0;
                if (activity.render !== undefined && activity.render.image !== undefined && activity.render.image !== "") {
                    add_image = 32;
                }

                if (isNaN(parseInt(pixelOffSetEnd))) {
                    h = this.ob_scene[ob_scene_index].bands[band_index].defaultEventSize;
                    w = this.ob_scene[ob_scene_index].bands[band_index].sessionHeight;
                } else {
                    h = this.ob_scene[ob_scene_index].bands[band_index].sessionHeight;
                    w = parseInt(pixelOffSetEnd) - parseInt(pixelOffSetStart);
                }

                if (this.ob_scene[ob_scene_index].bands[band_index].name.match(/overview_/)) {
                    h = this.ob_scene[ob_scene_index].bands[band_index].defaultEventSize /
                        this.ob_scene[ob_scene_index].bands[band_index].trackIncrement;
                    if (isNaN(parseInt(pixelOffSetEnd))) {
                        w = h / 2;
                    }
                }

                activity.x = parseInt(pixelOffSetStart);
                activity.x_relative = parseInt(pixelOffSetStart) + w / 2;
                if (activity.data.tolerance === undefined)
                    activity.original_x = activity.x;
                else
                    activity.original_x = activity.original_x = this.getSession_originalX(activities);
                activity.width = w;
                activity.height = h;
                activity.size = h;
                activity.y = y;
                activity.z = z;
                activity.pixelOffSetStart = parseInt(pixelOffSetStart);
                activity.pixelOffSetEnd = parseInt(pixelOffSetEnd);
                textWidth = this.getTextWidth(data.title,
                    this.ob_scene[ob_scene_index].bands[band_index].fontSize + " " +
                    this.ob_scene[ob_scene_index].bands[band_index].fontFamily, 10);
                activity.textX = (w + textWidth) / 2;
                ;
                activity.total_width = add_image + w + textWidth + add_tolerance;

                if (this.ob_scene[ob_scene_index].bands[band_index].name.match(/overview_/)) {
                    activity.total_width *= ob_coef_overview;
                }
            }
        }
    };

    OB_TIMELINE.prototype.init_sessions = function (ob_scene_index, band_index) {
        let layout;
        const sortByValue = String(this.ob_scene[ob_scene_index].bands[band_index].model[0].sortBy || "NONE");
        let session = {};

        // Assign each event to the right bands and store zones
        for (let k = 0; k < this.ob_scene[ob_scene_index].sessions.events.length; k++) {
            if (this.ob_scene[ob_scene_index].sessions.events[k].activities === undefined) {
                if (this.ob_scene[ob_scene_index].sessions.events[k].id === undefined)
                    this.ob_scene[ob_scene_index].sessions.events[k].id = 0;
                let activity = Object.assign({}, this.ob_scene[ob_scene_index].sessions.events[k]);
                this.ob_scene[ob_scene_index].sessions.events[k].activities = [];
                this.ob_scene[ob_scene_index].sessions.events[k].activities[0] = activity;
            }
            session = JSON.parse(JSON.stringify(this.ob_scene[ob_scene_index].sessions.events[k]));
            if (session.zone !== undefined) {
                this.ob_scene[ob_scene_index].bands[band_index].zones.push(session);
            } else {
                if (sortByValue === "NONE" || sortByValue === "") {
                    this.ob_scene[ob_scene_index].bands[band_index].sessions.push(session);
                } else {
                    // Each normal band can group the same records by a different
                    // field. A shared cached sortByValue would mix those groups.
                    layout = sortByValue.split(".").reduce((data, key) => data?.[key], session.data);
                    if (layout !== undefined && layout !== null && layout !== "" && !isNaN(layout))
                        layout = `${sortByValue} ${layout}`;
                    if (layout !== undefined && this.ob_scene[ob_scene_index].bands[band_index].layout_name === layout) {
                        this.ob_scene[ob_scene_index].bands[band_index].sessions.push(session);
                    }
                }
                this.build_model(ob_scene_index, session.data);
            }
        }
    };

    OB_TIMELINE.prototype.set_sessions = function (ob_scene_index) {
        if (this.staticData || this.ob_results?.remoteData) {
            layoutStaticSessions(this, ob_scene_index);
            if (this.ob_viewport) {
                this.ob_scene[ob_scene_index].bands=this.ob_viewport.paginate(this.ob_scene[ob_scene_index].bands);
                positionPackedBands(this.ob_scene[ob_scene_index]);
            }
            projectOverviewSessions(this, ob_scene_index);
            return;
        }
        let y = this.ob_scene[ob_scene_index].ob_height / 2;
        let z = 5;
        this.ob_scene[ob_scene_index].bands.updated = false;

        for (let p = 0; p < 2; p++) {
            if (p === 1 && !this.ob_scene[ob_scene_index].bands.updated) {
                break;
            }

            for (let i = 0; i < this.ob_scene[ob_scene_index].bands.length; i++) {
                const band = this.ob_scene[ob_scene_index].bands[i];
                if (!this.ob_scene[ob_scene_index].sessions || !this.ob_scene[ob_scene_index].sessions.events) {
                    break;
                }

                band.zones = [];
                band.sessions = [];
                if (band.name.includes("overview_")) continue;
                band.lastGreaterY = -this.ob_scene[ob_scene_index].ob_height / 2;

                this.init_sessions(ob_scene_index, i);

                for (let j = 0; j < band.sessions.length; j++) {
                    this.init_activities(ob_scene_index, i, j);

                    const session = band.sessions[j];
                    session.width = this.getSessionWidth(session.activities);
                    session.total_width = this.getSessionTotalWidth(session.activities);
                    session.x_relative = this.getSessionX_Relative(session.activities, session.width);
                    session.x = this.getSessionX(session.activities);
                    if (session.data !== undefined)
                        if (session.data.tolerance === undefined)
                            session.original_x = session.x;
                        else
                            session.original_x = this.getSession_originalX(session.activities);
                    session.y = y;
                    session.z = z;
                    session.height = (band.trackIncrement * session.activities.length);

                    y = this.get_room_for_session(ob_scene_index, band.sessions, session, i, j);

                    for (let a = 0; a < session.activities.length; a++) {
                        session.activities[a].y = y;
                        y -= band.trackIncrement;
                    }

                    session.y = this.getSessionY(session.activities, session.height);
                    if (y > band.lastGreaterY) {
                        band.lastGreaterY = y;
                    }
                }

                if (band.lastGreaterY !== -this.ob_scene[ob_scene_index].ob_height / 2) {
                    band.lastGreaterY += band.trackIncrement;
                    if (i === 0 && this.ob_scene[ob_scene_index].bands.length === 2 &&
                        this.ob_scene[ob_scene_index].bands[1].name.match(/overview_/) &&
                        band.minY > -this.ob_scene[ob_scene_index].height / 2) {
                        band.maxY = this.ob_scene[ob_scene_index].height / 2;
                        band.minY = -band.maxY;
                        band.lastGreaterY = this.ob_scene[ob_scene_index].height / 2;
                    }
                } else {
                    band.maxY = this.ob_scene[ob_scene_index].height / 2;
                    band.minY = -band.maxY;
                    band.lastGreaterY = this.ob_scene[ob_scene_index].height / 2;
                }
            }

            this.set_bands_height(ob_scene_index);
        }
        if (this.ob_viewport) {
            const scene=this.ob_scene[ob_scene_index];
            // Legacy providers already pack by Y. Translate that layout into
            // row indices so they receive the same bounded presentation even
            // when authoritative match metadata is unavailable.
            for (const band of scene.bands.filter(b=>!b.name.includes('overview_'))) {
                const activities=band.sessions.flatMap(s=>s.activities);
                const rows=[...new Set(activities.map(a=>a.y))].sort((a,b)=>b-a);
                band.occupiedRows=rows.length;
                const rowIndex=new Map(rows.map((y,index)=>[y,index]));
                for (const session of band.sessions) {
                    session.render ||= {};
                    for (const activity of session.activities) activity.row=rowIndex.get(activity.y);
                }
            }
            scene.bands=this.ob_viewport.paginate(scene.bands);
            positionPackedBands(scene);
        }
        projectOverviewSessions(this, ob_scene_index);
    };

    OB_TIMELINE.prototype.build_sessions_filter = function (ob_scene_index, filter) {
        if (filter === null || filter === "") return null;

        this.ob_scene[ob_scene_index].ob_filter_value = filter;
        this.regex = "^(?=.*(?:--|--))(?!.*(?:__|__)).*$";
        if (this.ob_scene[ob_scene_index].ob_filter_value.length === 1)
            this.regex = this.regex.replace("--|--",
                this.ob_scene[ob_scene_index].ob_filter_value[0].replace(" ",
                    "|").replace(",", "|").replace(";", "|"));
        if (this.ob_scene[ob_scene_index].ob_filter_value.length === 2) {
            this.regex = this.regex.replace("--|--",
                this.ob_scene[ob_scene_index].ob_filter_value[0].replace(" ",
                    "|").replace(",", "|").replace(";", "|"));
            this.regex = this.regex.replace("__|__",
                this.ob_scene[ob_scene_index].ob_filter_value[1].replace(" ",
                    "|").replace(",", "|").replace(";", "|"));
        }
        return this.regex;
    };

    OB_TIMELINE.prototype.add_tolerance = function (ob_scene_index, ob_object, band_name, session, color) {
        const width = parseInt(session.width);

        // Validate tolerance
        const toleranceValue = session.data.tolerance;
        if (toleranceValue === undefined || toleranceValue === "") {
            return;
        }
        const tolerance = parseInt(toleranceValue);
        if (tolerance < 1) {
            return;
        }

        // Set color
        color = color || session.render.color || "#040404";

        const ob_material = this.track[ob_scene_index](new THREE.MeshBasicMaterial({color: color}));

        const ob_tolerance =
            this.track[ob_scene_index](new THREE.Mesh(this.track[ob_scene_index](new THREE.BoxGeometry(width +
                tolerance, 1, 10)), ob_material));
        ob_tolerance.position.set(session.original_x + (width + tolerance) / 2,
            session.y - session.height / 2, session.z + 1);
        bindRecordHitTarget(ob_tolerance, ob_object);

        // Function to create circle
        const createCircle = (positionX) => {
            const circle = this.track[ob_scene_index](new THREE.Mesh(
                this.track[ob_scene_index](new THREE.SphereGeometry(2)), ob_material));
            circle.position.set(positionX, 0, session.z);
            bindRecordHitTarget(circle, ob_object);
            ob_tolerance.add(circle);
        };

        // Create circles at the ends of the tolerance band
        createCircle(-(width + tolerance) / 2);
        createCircle((width + tolerance) / 2);

        // Add tolerance to the band if it exists
        const ob_band = this.ob_scene[ob_scene_index].getObjectByName(band_name);
        if (ob_band !== undefined) {
            ob_band.add(ob_tolerance);
        }
    };

    OB_TIMELINE.prototype.create_sessions = function (ob_scene_index, ob_set_sessions, regex) {
        if (ob_scene_index === undefined) ob_scene_index = 0;
        if (ob_set_sessions === true) this.set_sessions(ob_scene_index);
        this.ob_activity_focus ??= new TimelineActivityFocus(this);
        this.ob_activity_focus.begin(ob_scene_index);
        this.recordVisuals?.begin(ob_scene_index);

        for (let i = 0; i < this.ob_scene[ob_scene_index].bands.length; i++) {
            const band = this.ob_scene[ob_scene_index].bands[i];
            if (band.name.includes("overview_")) continue;

            for (let j = 0; j < band.sessions.length; j++) {
                const session = band.sessions[j];

                for (let a = 0; a < session.activities.length; a++) {
                    const activity = session.activities[a];

                    if (regex !== null && activity.id === undefined && !activity.data.title.match(regex)) {
                        continue;
                    }

                    let eventColor = band.eventColor;
                    let sessionColor = band.SessionColor;
                    let textColor = band.textColor;
                    let fontSizeInt = band.fontSizeInt;
                    let fontWeight = band.fontWeight;
                    let fontFamily = band.fontFamily;
                    let fontStyle = band.fontStyle;
                    let image = band.image;
                    let texture = band.texture;
                    let textBackgroundColor = band.textBackgroundColor;
                    let luminance = band.luminance;
                    let opacity = band.opacity;

                    if (activity.render !== undefined) {
                        const render = activity.render;

                        textColor = render.textColor !== undefined ? render.textColor : textColor;
                        fontSizeInt = render.fontSize !== undefined ? render.fontSize : fontSizeInt;
                        fontWeight = render.fontWeight !== undefined ? render.fontWeight : fontWeight;
                        fontFamily = render.fontFamily !== undefined ? render.fontFamily : fontFamily;
                        fontStyle = render.fontStyle !== undefined ? render.fontStyle : fontStyle;
                        textBackgroundColor = render.backgroundColor !== undefined ? render.backgroundColor : false;
                        luminance = render.luminance !== undefined ? render.luminance : luminance;
                        opacity = render.opacity !== undefined ? render.opacity : opacity;
                        texture = render.texture !== undefined ? render.texture : texture;
                        image = render.image !== undefined ? render.image : image;
                        eventColor = render.color !== undefined ? render.color : eventColor;
                        sessionColor = render.color !== undefined ? render.color : sessionColor;
                    }

                    if (activity.searchMatch && this.ob_results?.state.highlight !== false) {
                        textBackgroundColor = '#ffe400';
                        textColor = '#332a00';
                        fontWeight = 'bold';
                        const parent = this.ob_scene[ob_scene_index].getObjectByName(band.name);
                        const track = this.track[ob_scene_index];
                        const outline = track(new THREE.LineSegments(track(new THREE.EdgesGeometry(
                            track(new THREE.PlaneGeometry(Math.max(8, activity.width || 0) + 4, Math.max(8, activity.height || 0) + 4)))),
                            track(new THREE.LineBasicMaterial({color: '#9d7100', depthTest: false}))));
                        outline.position.set(activity.x_relative, activity.y, 12);
                        outline.userData.searchMatch = activity.matchKey;
                        outline.raycast = () => {};
                        parent?.add(outline);
                    }

                    let activityMesh;
                    if (activity.pixelOffSetEnd === undefined || isNaN(parseInt(activity.pixelOffSetEnd))) {
                        activityMesh=this.add_event(ob_scene_index, band.name, activity, eventColor, image, textBackgroundColor,
                            fontSizeInt, fontStyle, fontWeight, textColor, fontFamily, true,
                            this.ob_scene[ob_scene_index].font_align);
                    } else {
                        activityMesh=this.add_session(ob_scene_index, band.name, activity, sessionColor, texture, image,
                            textBackgroundColor, fontSizeInt, fontStyle, fontWeight, textColor, fontFamily,
                            this.ob_scene[ob_scene_index].font_align);
                    }
                    this.recordVisuals?.add(activityMesh,activity,band);
                    this.ob_activity_focus.register(activityMesh,band);
                }

                // Create one container for each session's activities.
                if (session.activities.length > 1) {
                    this.add_sessionsBox(ob_scene_index, band.name, session, undefined, undefined, undefined, undefined);
                }
            }
        }
        renderOverviewSessions(this, ob_scene_index, regex);
    };

    OB_TIMELINE.prototype.add_sessionsBox = function (
        ob_scene_index,
        band_name,
        session,
        color,
        texture,
        luminance,
        opacity = 0.35
    ) {
        const scene = this.ob_scene[ob_scene_index];
        const track = this.track[ob_scene_index];
        const boxName = `${band_name}_sessionBox_${session.id}`;

        if (scene.getObjectByName(boxName)) {
            return;
        }

        color = color || session.render?.color;
        if (color) {
            color = this.hex_Luminance(color, luminance);
        }

        const ob_box = track(new THREE.BoxGeometry(session.width, session.height, 1));
        let ob_material;

        if (scene.ob_camera_type==='Perspective' && !band_name.includes('overview_')) {
            ob_material=this.ob_perspective.material(track,{color,transparent:true,opacity});
        } else if (texture) {
            ob_material = this.createTextureMaterial(track, scene, texture);
        } else {
            ob_material = track(new THREE.MeshBasicMaterial({
                color,
                transparent: true,
                opacity
            }));
        }

        const ob_box_activities = track(new THREE.Mesh(ob_box, ob_material));
        this.setBoxProperties(ob_box_activities, session, band_name, scene);

    };

    OB_TIMELINE.prototype.createTextureMaterial = function (track, scene, texture) {
        const loader = track(new THREE.CubeTextureLoader());
        loader.setCrossOrigin("");
        loader.setPath('three.js/examples/textures/cube/pisa/');
        const textureCube = loader.load([
            'px.png', 'nx.png',
            'py.png', 'ny.png',
            'pz.png', 'nz.png'
        ]);

        const ob_dirLight = track(new THREE.DirectionalLight(0xffffff));
        ob_dirLight.position.set(10, 10, 10);
        scene.add(ob_dirLight);
        scene.add(track(new THREE.AmbientLight(0x404040)));

        return track(new THREE.MeshStandardMaterial({
            envMap: textureCube,
            roughness: 0.5,
            metalness: 1
        }));
    };

    OB_TIMELINE.prototype.setBoxProperties = function (box, session, band_name, scene) {
        box.name = `${band_name}_${session.id}`;
        box.sortBy = "true";
        box.pos_x = session.x_relative;
        box.pos_y = session.y;
        box.pos_z = 1;
        box.position.set(session.x_relative, session.y, 1);

        const ob_band = scene.getObjectByName(band_name);
        if (ob_band) {
            ob_band.add(box);
        }
    };

    OB_TIMELINE.prototype.add_session = function (
        ob_scene_index,
        band_name,
        session,
        color,
        texture,
        image,
        textBackgroundColor,
        fontSizeInt,
        fontStyle,
        fontWeight,
        textColor,
        fontFamily,
        font_align
    ) {
        let ob_height = session.height;


        if (image !== undefined) {
            let copy_session = {...session};
            copy_session.x_relative = copy_session.pixelOffSetStart - 8;
            // Keep the badge just in front of its bar. A large lift projects it
            // under another DOM label when the board is viewed at an angle.
            copy_session.z = Number(session.z) + 8;
            this.add_event(
                ob_scene_index,
                band_name,
                copy_session,
                color,
                image,
                textBackgroundColor,
                fontSizeInt,
                fontStyle,
                fontWeight,
                textColor,
                fontFamily,
                false,
                font_align
            );
        }

        let ob_material;

        if (texture !== undefined && this.ob_scene[ob_scene_index].ob_camera_type!=='Perspective') {
            let loader = this.track[ob_scene_index](new THREE.CubeTextureLoader());
            loader.setCrossOrigin("");
            loader.setPath('three.js/examples/textures/cube/pisa/');
            let textureMetal = loader.load([
                'px.png', 'nx.png',
                'py.png', 'ny.png',
                'pz.png', 'nz.png'
            ]);
            ob_material = this.track[ob_scene_index](new THREE.MeshStandardMaterial({
                color: color,
                envMap: textureMetal,
                roughness: 0.5,
                metalness: 1.0
            }));
        } else {
            const opacity = Math.max(0, Math.min(1, Number(session.render?.opacity ?? 1)));
            ob_material = this.track[ob_scene_index](new THREE.MeshBasicMaterial({color: color,
                transparent: opacity < 1, opacity}));
        }

        let ob_session = this.track[ob_scene_index](
            new THREE.Mesh(
                this.track[ob_scene_index](new THREE.BoxGeometry(session.width, ob_height, 10)),
                ob_material
            )
        );
        ob_session.position.set(session.x_relative, session.y, session.z);
        ob_session.pos_x = session.x_relative;
        ob_session.pos_y = session.y;
        ob_session.pos_z = session.z;
        ob_session.data = session;

        // Add text and tolerance
        if (!band_name.match(/overview_/)) {
            this.add_text_sprite(
                ob_scene_index,
                ob_session,
                session.data.title,
                session.textX,
                session.textY || 0,
                session.z,
                textBackgroundColor,
                fontSizeInt,
                fontStyle,
                fontWeight,
                textColor,
                fontFamily
            );
            this.add_tolerance(ob_scene_index, ob_session, band_name, session, undefined);
        }

        let ob_band = this.ob_scene[ob_scene_index].getObjectByName(band_name);
        if (ob_band !== undefined) {
            ob_band.add(ob_session);
        }

        return ob_session;
    };

    OB_TIMELINE.prototype.load_texture = function (image) {
        return this.iconTextures.get(image);
    };

    OB_TIMELINE.prototype.disposeTextures = function () {
        this.recordVisuals?.dispose();
        cancelPanFrame(this.textureRenderFrame);
        delete this.textureRenderFrame;
        this.iconTextures.dispose();
        this.backgroundTextures.dispose();
    };

    OB_TIMELINE.prototype.add_event = function (
        ob_scene_index,
        band_name,
        session,
        color,  // Ensure color parameter is used
        image,
        textBackgroundColor,
        fontSizeInt,
        fontStyle,
        fontWeight,
        textColor,
        fontFamily,
        display_text,
        font_align
    ) {
        if (!session.data) {
            return null;
        }


        let geometry, material, ob_event, texture;
        const ob_band = this.ob_scene[ob_scene_index].getObjectByName(band_name);
        texture = this.load_texture(image);

        if (texture) {
            // Setting geometry based on band type and overview status
            const size = 16;
            geometry = this.track[ob_scene_index](new THREE.PlaneGeometry(size, size));
            texture.minFilter = THREE.LinearFilter;
            material = this.track[ob_scene_index](new THREE.MeshBasicMaterial({
                map: texture,
                transparent: true,
                opacity: 1,
                side: THREE.DoubleSide,
                toneMapped: this.ob_scene[ob_scene_index].ob_camera_type!=='Perspective',
            }));
        } else {
            // Use sphere geometry if no texture is available
            geometry = this.track[ob_scene_index](new THREE.SphereGeometry(session.size));
            material = this.track[ob_scene_index](new THREE.MeshBasicMaterial({color: color}));  // Applied color parameter
        }

        ob_event = this.track[ob_scene_index](new THREE.Mesh(geometry, material));
        ob_event.position.set(session.x_relative, session.y, session.z);
        ob_event.pos_x = session.x_relative;
        ob_event.pos_y = session.y;
        ob_event.pos_z = session.z;
        ob_event.data = session;

        // Add text and tolerance handling
        if (display_text) {
            this.add_text_sprite(
                ob_scene_index,
                ob_event,
                session.data.title,
                session.textX,
                0,
                5,
                textBackgroundColor,
                fontSizeInt,
                fontStyle,
                fontWeight,
                textColor,
                fontFamily
            );
        }

        this.ob_scene[ob_scene_index].add(ob_event);
        if (ob_band) {
            ob_band.add(ob_event);
        }

        return ob_event;
    };


    OB_TIMELINE.prototype.add_segment = function (ob_scene_index, band_name, x, y, z, size, color, dashed) {
        try {
            const perspectiveGrid=dashed && this.ob_scene[ob_scene_index].ob_camera_type==='Perspective';
            if(perspectiveGrid)z=1.8;
            // Validate inputs to prevent unexpected behavior
            if (isNaN(x) || isNaN(y) || isNaN(z) || isNaN(size)) {
                //console.error("Invalid coordinates or size provided.");
                return;
            }
            color = color || new THREE.Color("rgb(114, 171, 173)");

            const points = [
                new THREE.Vector3(x, y, z),
                new THREE.Vector3(x, y - size, z)
            ];

            const geometry = this.track[ob_scene_index](new THREE.BufferGeometry().setFromPoints(points));

            // Explicitly compute the bounding sphere
            geometry.computeBoundingSphere();

            // Check for invalid geometry
            if (geometry.boundingSphere && isNaN(geometry.boundingSphere.radius)) {
                timelineTrace('ERROR', "Invalid geometry created. Bounding sphere radius is NaN.");
                return;
            }

            const material = this.track[ob_scene_index](perspectiveGrid?new THREE.LineBasicMaterial({
                color,transparent:true,opacity:.16,depthWrite:false
            }):new THREE.LineDashedMaterial({
                color: color,
                dashSize: 2,
                gapSize: 4,
            }));

            const segment = this.track[ob_scene_index](new THREE.LineSegments(geometry, material));
            // Axis and clock guides are visual overlays, not drag targets.
            // Their raycast tolerance otherwise steals clicks from records below.
            segment.raycast = () => {};

            if (dashed) {
                segment.computeLineDistances();
            }

            const ob_band = this.ob_scene[ob_scene_index].getObjectByName(band_name);
            if (ob_band !== undefined) {
                ob_band.add(segment);
            }

        } catch (e) {
            timelineTrace('ERROR', "An error occurred in add_segment:", e);
        }
    };


    OB_TIMELINE.prototype.add_line_current_time = function (ob_scene_index, date, color) {
        color = color || this.track[ob_scene_index](new THREE.Color("rgb(243,23,51)"));
        const scene=this.ob_scene[ob_scene_index];scene.currentTimeMarkers=[];
        if(this.staticTimeAxis?.kind==='numeric')return;
        let ob_x;
        for (let i = 0; i < this.ob_scene[ob_scene_index].bands.length; i++) {
            ob_x = this.dateToBandPixelOffSet(ob_scene_index,scene.bands[i],date);
            if (isNaN(ob_x)) return;

            const band = this.ob_scene[ob_scene_index].bands[i];
            const halfHeight = band.height / 2;
            const heightMax = band.heightMax;
            const bandColor = band.color;
            const mesh=scene.getObjectByName(band.name),start=mesh?.children.length || 0;

            this.add_segment(ob_scene_index, band.name, ob_x, halfHeight, 20, heightMax, color, false);
            this.add_segment(ob_scene_index, band.name, ob_x + 0.45, halfHeight, 20, heightMax, bandColor, false);
            this.add_segment(ob_scene_index, band.name, ob_x + 0.90, halfHeight, 20, heightMax, bandColor, false);
            this.add_segment(ob_scene_index, band.name, ob_x, -halfHeight, 20, heightMax, color, false);
            this.add_segment(ob_scene_index, band.name, ob_x + 0.45, -halfHeight, 20, heightMax, bandColor, false);
            this.add_segment(ob_scene_index, band.name, ob_x + 0.90, -halfHeight, 20, heightMax, bandColor, false);
            if(mesh)scene.currentTimeMarkers.push({band,mesh,x:ob_x,segments:mesh.children.slice(start)});
        }
    };

    OB_TIMELINE.prototype.add_text_sprite = function (ob_scene_index, ob_object, text, x, y, z, textBackgroundColor,
                                                      fontSize, fontStyle, fontWeight, color, fontFamily) {
        color = color || this.track[ob_scene_index](new THREE.Color("rgb(7,7,7)"));
        let ob_sprite = this.track[ob_scene_index](new SpriteText(text));
        ob_sprite.fontFamily = fontFamily;
        ob_sprite.textHeight = parseInt(fontSize);
        ob_sprite.fontSize = parseInt(fontSize);
        ob_sprite.strokeWidth = 0;
        ob_sprite.strokeColor = "#fcdb03";
        ob_sprite.fontStyle = "fontStyle";
        ob_sprite.fontWeight = fontWeight;
        ob_sprite.borderRadius = 0;

        if (textBackgroundColor !== false) {
            ob_sprite.borderColor = "#bd0202";
            ob_sprite.borderWidth = 1;
            ob_sprite.backgroundColor = textBackgroundColor;
            ob_sprite.color = "#030303";
        } else {
            ob_sprite.borderWidth = 0;
            ob_sprite.color = color;
        }

        ob_sprite.position.set(x, y, z);
        ob_sprite.pos_x = x;
        ob_sprite.pos_y = y;
        ob_sprite.pos_z = z;

        if (ob_object !== undefined) {
            ob_object.add(ob_sprite);
            if (ob_object.data) bindRecordHitTarget(ob_sprite, ob_object);
        }
    };

    OB_TIMELINE.prototype.build_model = function (ob_scene_index, sessions) {
        try {
            let ob_obj = Object.entries(sessions);
            if (sessions.title === "no data found")
                this.ob_scene[ob_scene_index].model = undefined;
            if (this.ob_scene[ob_scene_index].model === undefined) {
                this.ob_scene[ob_scene_index].model = new Map(ob_obj);
                this.ob_scene[ob_scene_index].model.delete("title");
                this.ob_scene[ob_scene_index].model.delete("description");
                this.ob_scene[ob_scene_index].model.delete("analyze");
                this.ob_scene[ob_scene_index].model.delete("sortByValue");
            } else {

                for (let i = 0; i < ob_obj.length; i++) {
                    try {
                        if (ob_obj[i][0] !== "title" && ob_obj[i][0] !== "description" && ob_obj[i][0] !== "analyze" &&
                            ob_obj[i][0] !== "sortByValue") {
                            if (ob_obj[i][1] !== null) {
                                let v = this.ob_scene[ob_scene_index].model.get(ob_obj[i][0]);
                                try {
                                    if (!v.toString().includes(ob_obj[i][1]))
                                        this.ob_scene[ob_scene_index].model.set(ob_obj[i][0], v + "," + ob_obj[i][1]);
                                } catch (err1) {
                                    //console.log(err1.toString());
                                }
                            }
                        }
                    } catch (err) {
                        timelineTrace('ERROR', err.toString());
                    }
                }
            }
        } catch (err) {
            this.ob_scene[ob_scene_index].model = undefined;
        }
    };

    OB_TIMELINE.prototype.loadJSON = function (ob_scene_index) {
        if (this.data === undefined) return;
        let that = this;
        that.request = new XMLHttpRequest();
        that.request.open('GET', that.data);
        that.request.responseType = 'text'; // now we're getting a string!
        that.request.send();

        that.request.onload = function () {
            let sessions = that.request.response; // get the string from the response
            try {
                that.ob_scene[ob_scene_index].sessions = eval('(' + (sessions) + ')');
                clearTimeout(this.update_this_scene);
                this.update_this_scene = setTimeout(function () {
                    that.update_scene(ob_scene_index, that.header, that.params, that.ob_scene[ob_scene_index].bands,
                        that.ob_scene[ob_scene_index].model, that.ob_scene[ob_scene_index].sessions,
                        that.ob_scene[ob_scene_index].ob_camera_type, null, false);
                }, 10);
            } catch (err) {
                timelineTrace('INFO', "loadJSON - no file to load");
            }
        };
    };

    OB_TIMELINE.prototype.ob_setListeners = function (ob_scene_index) {
        let that = this;
        let ob_scene = this.ob_scene[ob_scene_index];
        let dragged = false;
        let pressPosition;
        let pendingDrag, lastPointer, velocity = 0;
        const normalized = () => Boolean(that.staticData || that.ob_results?.remoteData);
        const isBand = object => normalized() ? ob_scene.bands.some(band => band.name === object.name) :
            object.name.includes('_band_');
        ob_scene.cancelPan = () => {
            cancelPanFrame(ob_scene.ob_drag_frame);
            cancelPanFrame(ob_scene.ob_pan_frame);
            ob_scene.ob_drag_frame = ob_scene.ob_pan_frame = undefined;
            pendingDrag = undefined;
            velocity = 0;
            if (that.ob_results) that.ob_results.gesture = false;
        };

        function flushDrag() {
            cancelPanFrame(ob_scene.ob_drag_frame);
            ob_scene.ob_drag_frame = undefined;
            const object = pendingDrag;
            pendingDrag = undefined;
            if (object) applyDrag(object);
        }

        function rememberPan() {
            const time = that.ob_markerDate?.getTime();
            if (Number.isFinite(time)) {
                ob_scene.ob_pan_time = time;
                ob_scene.date = new Date(time).toISOString();
                ob_scene.date_cal = new Date(time);
                that.ob_loader?.navigationChanged();
            }
        }

        function coast(band) {
            if (!band || !dragged) return;
            const now = window.performance.now();
            const releasedAt = ob_scene.panReleaseTime ?? now;
            if (!lastPointer || releasedAt - lastPointer.time > 250 ||
                window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) velocity = 0;
            if (Math.abs(velocity) < 0.02) {
                that.finish_static_pan(ob_scene_index);
                return;
            }
            let previous = now;
            const step = timestamp => {
                ob_scene.ob_pan_frame = undefined;
                // Brief GPU/layout stalls must not discard a recent flick.
                // Bound catch-up motion and stop after a long background pause.
                if (timestamp - previous > 750) { that.finish_static_pan(ob_scene_index); return; }
                const dt = Math.max(0, Math.min(64, timestamp - previous));
                previous = timestamp;
                const decay = Math.exp(-dt / 360);
                const distance = velocity * 360 * (1 - decay);
                velocity *= decay;
                that.move_band(ob_scene_index, band.name, band.position.x + distance, band.pos_y, band.pos_z, true);
                rememberPan();
                that.ob_render(ob_scene_index);
                if (Math.abs(velocity) >= 0.02 && timestamp - now < 1800) ob_scene.ob_pan_frame = requestPanFrame(step);
                else that.finish_static_pan(ob_scene_index);
            };
            ob_scene.ob_pan_frame = requestPanFrame(step);
        }

        ob_scene.dragControls = this.track[ob_scene_index](
            new DragControls(
                ob_scene.objects,
                ob_scene.ob_camera,
                ob_scene.ob_renderer.domElement
            )
        );

        ob_scene.dragControls.addEventListener('dragstart', onDragStart);
        ob_scene.dragControls.addEventListener('dragend', onDragEnd);
        ob_scene.dragControls.addEventListener('drag', onDrag);
        ob_scene.eventInteraction = this.track[ob_scene_index](new TimelineEventInteraction(this, ob_scene_index, ob_scene.dragControls));

        function onDragStart(e) {
            if (that.ob_results?.loading) return;
            ob_scene.cancelPan();
            that.ob_results?.beginGesture();
            dragged = false;
            clearInterval(that.ob_interval_clock);
            clearInterval(ob_scene.ob_interval_move);

            let ob_obj = ob_scene.getObjectById(e.object.id);
            if (ob_obj === undefined) return;

            pressPosition = ob_obj.position.clone();

            ob_obj.dragstart_source = ob_obj.position.x || 0;
            lastPointer = {x: ob_scene.panPointerX ?? ob_obj.position.x, time: ob_scene.panPointerTime ?? window.performance.now()};

            if (ob_obj.sortBy !== undefined && ob_obj.sortBy === "true") {
                ob_obj.position.set(ob_obj.pos_x, ob_obj.pos_y, ob_obj.pos_z);
                return;
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name.match(/zone_/)) {
                let parent = ob_obj.parent;
                parent.dragstart_source = parent.position.x || 0;
                that.move_band(ob_scene_index, parent.name, parent.position.x, parent.pos_y, parent.pos_z, true);
            } else if (ob_obj.type.match(/Mesh/) && isBand(ob_obj)) {
                that.move_band(ob_scene_index, ob_obj.name, ob_obj.position.x, ob_obj.pos_y, ob_obj.pos_z, false);
                that.ob_marker.style.visibility = "visible";
                that.ob_time_marker.style.visibility = "visible";
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name === "") {
                let parent = ob_obj.parent;
                parent.dragstart_source = parent.position.x || 0;
            } else {
                ob_obj.position.set(ob_obj.pos_x, ob_obj.pos_y, ob_obj.pos_z);
            }

            that.ob_render(ob_scene_index);
        }

        function onDragEnd(e) {
            flushDrag();
            let ob_obj = ob_scene.getObjectById(e.object.id);
            if (ob_obj === undefined) { that.ob_results?.endGesture(); return; }
            const gesture = ob_scene.eventInteraction?.gesture;
            if (!dragged && pressPosition) ob_obj.position.copy(pressPosition);
            if (!dragged && gesture && !gesture.clicked) {
                that.ob_results?.endGesture();
                that.ob_render(ob_scene_index);
                return;
            }

            // Marker names are presentation metadata. Icons, duration bars and
            // text targets all resolve through their attached source record.
            if (!dragged && ob_obj.sortBy !== 'true' && ob_obj.data &&
                (ob_obj.data.start !== undefined || ob_obj.data.cluster) && !isBand(ob_obj) &&
                !/zone_|_overview_/.test(ob_obj.name) && !/_overview_/.test(ob_obj.parent?.name || '')) {
                if ([ob_obj.pos_x,ob_obj.pos_y,ob_obj.pos_z].every(Number.isFinite))
                    ob_obj.position.set(ob_obj.pos_x,ob_obj.pos_y,ob_obj.pos_z);
                that.ob_open_descriptor(ob_scene_index, ob_obj.data);
                that.ob_results?.endGesture();
                that.ob_render(ob_scene_index);
                return;
            }

            if (ob_obj.sortBy !== undefined && ob_obj.sortBy === "true") {
                ob_obj.position.set(ob_obj.pos_x, ob_obj.pos_y, ob_obj.pos_z);
                that.ob_results?.endGesture();
                return;
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name.match(/zone_/)) {
                that.move_band(ob_scene_index, ob_obj.parent.name, ob_obj.parent.position.x, ob_obj.parent.pos_y, ob_obj.parent.pos_z, true);
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name.match(/_overview_/)) {
                that.move_band(ob_scene_index, ob_obj.name, ob_obj.position.x, ob_obj.pos_y, ob_obj.pos_z, true);
                that.ob_marker.style.visibility = "visible";
                that.ob_time_marker.style.visibility = "visible";
            } else if (ob_obj.type.match(/Mesh/) && isBand(ob_obj)) {
                that.move_band(ob_scene_index, ob_obj.name, ob_obj.position.x, ob_obj.pos_y, ob_obj.pos_z, true);
                that.ob_marker.style.visibility = "visible";
                that.ob_time_marker.style.visibility = "visible";
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name === "" && ob_obj.parent.name.match(/_overview_/) &&
                (!normalized() || !dragged)) {
                that.move_band(ob_scene_index, ob_obj.parent.name, -ob_obj.position.x, ob_obj.parent.pos_y, ob_obj.parent.pos_z, true);
                that.ob_marker.style.visibility = "visible";
                that.ob_time_marker.style.visibility = "visible";
                if (normalized()) {
                    rememberPan();
                    that.finish_static_pan(ob_scene_index);
                }
                that.ob_render(ob_scene_index);
                return;
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name === "") {
                that.move_band(ob_scene_index, ob_obj.parent.name, ob_obj.parent.position.x, ob_obj.parent.pos_y, ob_obj.parent.pos_z, true);
            } else {
                ob_obj.position.set(ob_obj.pos_x, ob_obj.pos_y, ob_obj.pos_z);
            }

            that.ob_render(ob_scene_index);

            if (normalized()) {
                if (dragged) {
                    rememberPan();
                    const band = ob_obj.name.match(/zone_/) || ob_obj.name === '' ? ob_obj.parent : ob_obj;
                    coast(band);
                } else that.ob_results?.endGesture();
                return;
            }
            that.ob_results?.endGesture();

            ob_scene.date = that.ob_markerDate.toString().substring(0, 24) + " UTC";
            ob_scene.date_cal = that.ob_markerDate;

            if (ob_obj.name.match(/zone_/) || ((ob_obj.type.match(/Mesh/) && ob_obj.name === ""))) {
                ob_obj.parent.ob_source = ob_obj.parent.position.x;
                ob_obj.parent.ob_drag_end_source = ob_obj.parent.position.x;
                ob_obj.parent.ob_speed = (ob_obj.parent.dragstart_source - ob_obj.parent.ob_source) / 60;
            } else {
                ob_obj.ob_source = ob_obj.position.x;
                ob_obj.ob_drag_end_source = ob_obj.position.x;
                ob_obj.ob_speed = (ob_obj.dragstart_source - ob_obj.ob_source) / 60;
            }

            if (that.data && (that.data.match(/^(http?):\/\//) || that.data.match(/^(https?):\/\//))) {
                that.data_head = that.ob_get_url_head(ob_scene);
                clearInterval(ob_scene.ob_interval_move);
                ob_scene.ob_interval_move = setInterval(ob_move, 5);
            } else {
                clearInterval(ob_scene.ob_interval_move);
                ob_scene.ob_interval_move = setInterval(ob_move2, 5);
            }

            function ob_move() {
                if (ob_scene.ob_interval_move === undefined) return;

                if (ob_obj.name.match(/zone_/) || ((ob_obj.type.match(/Mesh/) && ob_obj.name === ""))) {
                    if (ob_obj.dragstart_source >= ob_obj.parent.ob_source - 5 && ob_obj.dragstart_source <= ob_obj.parent.ob_source + 1) {
                        clearInterval(ob_scene.ob_interval_move);
                    } else {
                        if (ob_obj.parent.ob_speed > 0)
                            ob_obj.parent.ob_speed = ob_obj.parent.ob_speed - 0.0025;
                        else
                            ob_obj.parent.ob_speed = ob_obj.parent.ob_speed + 0.0025;
                        if (Math.round(ob_obj.ob_speed) === 0)
                            clearInterval(ob_scene.ob_interval_move);

                        if (ob_obj.dragstart_source <= ob_obj.parent.ob_source)
                            ob_obj.parent.ob_drag_end_source = ob_obj.parent.ob_drag_end_source - ob_obj.parent.ob_speed;
                        else
                            ob_obj.parent.ob_drag_end_source = ob_obj.parent.ob_drag_end_source - ob_obj.parent.ob_speed;

                        that.move_band(
                            ob_scene_index,
                            ob_obj.parent.name,
                            ob_obj.parent.ob_drag_end_source,
                            ob_obj.parent.pos_y,
                            ob_obj.parent.pos_z,
                            true
                        );
                        that.update_scene(
                            ob_scene_index,
                            that.header,
                            that.params,
                            ob_scene.bands,
                            ob_scene.model,
                            ob_scene.sessions,
                            ob_scene.ob_camera_type,
                            ob_obj.parent,
                            true
                        );
                    }
                } else {
                    if (ob_obj.dragstart_source >= ob_obj.ob_source - 5 && ob_obj.dragstart_source <= ob_obj.ob_source + 1) {
                        clearInterval(ob_scene.ob_interval_move);
                    } else {
                        if (ob_obj.ob_speed > 0)
                            ob_obj.ob_speed = ob_obj.ob_speed - 0.0025;
                        else
                            ob_obj.ob_speed = ob_obj.ob_speed + 0.0025;
                        if (Math.round(ob_obj.ob_speed) === 0)
                            clearInterval(ob_scene.ob_interval_move);

                        if (ob_obj.dragstart_source <= ob_obj.ob_source)
                            ob_obj.ob_drag_end_source = ob_obj.ob_drag_end_source - ob_obj.ob_speed;
                        else
                            ob_obj.ob_drag_end_source = ob_obj.ob_drag_end_source - ob_obj.ob_speed;

                        that.move_band(
                            ob_scene_index,
                            ob_obj.name,
                            ob_obj.ob_drag_end_source,
                            ob_obj.pos_y,
                            ob_obj.pos_z,
                            true
                        );
                        that.update_scene(
                            ob_scene_index,
                            that.header,
                            that.params,
                            ob_scene.bands,
                            ob_scene.model,
                            ob_scene.sessions,
                            ob_scene.ob_camera_type,
                            ob_obj,
                            true
                        );
                    }
                }
            }

            function ob_move2() {
                if (ob_scene.ob_interval_move === undefined) return;

                if (ob_obj.dragstart_source >= ob_obj.ob_source - 5 && ob_obj.dragstart_source <= ob_obj.ob_source + 1) {
                    clearInterval(ob_scene.ob_interval_move);
                } else {
                    if (ob_obj.ob_speed > 0)
                        ob_obj.ob_speed = ob_obj.ob_speed - 0.0025;
                    else
                        ob_obj.ob_speed = ob_obj.ob_speed + 0.0025;
                    if (Math.round(ob_obj.ob_speed) === 0)
                        clearInterval(ob_scene.ob_interval_move);

                    if (ob_obj.dragstart_source <= ob_obj.ob_source)
                        ob_obj.ob_drag_end_source = ob_obj.ob_drag_end_source - ob_obj.ob_speed;
                    else
                        ob_obj.ob_drag_end_source = ob_obj.ob_drag_end_source - ob_obj.ob_speed;

                    if (ob_obj.name.match(/zone_/)) {
                        that.move_band(ob_scene_index, ob_obj.parent.name, ob_obj.parent.position.x, ob_obj.parent.pos_y, ob_obj.parent.pos_z, true);
                    } else {
                        that.move_band(ob_scene_index, ob_obj.name, ob_obj.ob_drag_end_source, ob_obj.pos_y, ob_obj.pos_z, true);
                        that.update_scene(
                            ob_scene_index,
                            that.header,
                            that.params,
                            ob_scene.bands,
                            ob_scene.model,
                            ob_scene.sessions,
                            ob_scene.ob_camera_type,
                            ob_obj,
                            null,
                            false
                        );
                    }
                }
            }

            if (ob_obj.name.match(/zone_/) || ob_obj.type.match(/Mesh/) && ob_obj.name === "") {
                clearInterval(ob_scene.ob_interval_move);
                ob_scene.ob_interval_move = setInterval(ob_move, 5);
            } else {
                clearInterval(ob_scene.ob_interval_move);
                ob_scene.ob_interval_move = setInterval(ob_move2, 5);
            }
        }

        function onDrag(e) {
            if (that.ob_results?.loading) return;
            let ob_obj = ob_scene.getObjectById(e.object.id);
            if (ob_obj === undefined) return;
            // DragControls emits drag for every pointermove, even at the same
            // pixel. Do not move geometry or suppress clicks until intent is clear.
            const gesture = ob_scene.eventInteraction?.gesture;
            if (!dragged && gesture && !gesture.moved) {
                if (pressPosition) ob_obj.position.copy(pressPosition);
                return;
            }
            dragged = true;
            if (normalized()) {
                const now = ob_scene.panPointerTime ?? window.performance.now();
                const dt = Math.max(1, now - lastPointer.time);
                // Smooth recent samples, with a longer coast bounded by the
                // prepared drawing area even on a narrow viewport.
                const limit = Math.min(4, ob_scene.width * 1.4 / 360);
                const pointerX = ob_scene.panPointerX ?? ob_obj.position.x;
                const measured = (pointerX - lastPointer.x) / dt;
                velocity = Math.max(-limit, Math.min(limit, velocity ? velocity * 0.35 + measured * 0.65 : measured));
                lastPointer = {x: pointerX, time: now};
                pendingDrag = ob_obj;
                if (ob_scene.ob_drag_frame === undefined) ob_scene.ob_drag_frame = requestPanFrame(flushDrag);
                return;
            }
            applyDrag(ob_obj);
        }

        function applyDrag(ob_obj) {
            if (!ob_scene.getObjectById(ob_obj.id)) return;
            if (ob_obj.sortBy !== undefined && ob_obj.sortBy === "true") {
                ob_obj.position.set(ob_obj.pos_x, ob_obj.pos_y, ob_obj.pos_z);
                return;
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name.match(/zone_/)) {
                moveZone(ob_obj);
            } else if (ob_obj.type.match(/Mesh/) && isBand(ob_obj)) {
                moveBand(ob_obj);
            } else if (ob_obj.type.match(/Mesh/) && ob_obj.name === "") {
                moveSession(ob_obj);
            } else {
                ob_obj.position.set(ob_obj.pos_x, ob_obj.pos_y, ob_obj.pos_z);
            }
            if (normalized()) rememberPan();
            that.ob_render(ob_scene_index);
        }


        function moveZone(ob_obj) {
            let ob_step = ob_obj.dragstart_source - ob_obj.position.x;
            ob_obj.dragstart_source = ob_obj.position.x;
            ob_obj.position.set(ob_obj.pos_x, 0, ob_obj.pos_z);
            ob_obj.parent.position.x = ob_obj.parent.position.x - ob_step;
            that.move_band(
                ob_scene_index,
                ob_obj.parent.name,
                ob_obj.parent.position.x,
                ob_obj.parent.pos_y,
                ob_obj.parent.pos_z,
                true
            );
            that.ob_marker.style.visibility = "visible";
            that.ob_time_marker.style.visibility = "visible";
        }

        function moveBand(ob_obj) {
            that.move_band(
                ob_scene_index,
                ob_obj.name,
                ob_obj.position.x,
                ob_obj.pos_y,
                ob_obj.pos_z,
                true
            );
            that.ob_marker.style.visibility = "visible";
            that.ob_time_marker.style.visibility = "visible";
        }

        function moveSession(ob_obj) {
            let ob_step = ob_obj.dragstart_source - ob_obj.position.x;
            ob_obj.dragstart_source = ob_obj.position.x;
            ob_obj.position.set(ob_obj.pos_x, ob_obj.pos_y, ob_obj.pos_z);
            ob_obj.parent.position.x = ob_obj.parent.position.x - ob_step;
            that.move_band(
                ob_scene_index,
                ob_obj.parent.name,
                ob_obj.parent.position.x,
                ob_obj.parent.pos_y,
                ob_obj.parent.pos_z,
                true
            );
        }
    };

    OB_TIMELINE.prototype.ob_set_scene = function () {
        if (this.ob_scene === undefined) {
            this.ob_scene = new Array(ob_MAX_SCENES);
            this.ob_scene.sync_time = 0;
            this.resTracker = new Array(ob_MAX_SCENES);
            this.track = new Array(ob_MAX_SCENES);
            this.original_bands = new Array(ob_MAX_SCENES);
        }

        let ob_sort_by = "NONE";
        for (let s = 0; s < this.ob_scene.length; s++) {
            if (this.ob_scene[s] === undefined) {
                // Tracking all objects which will be created in order to do full cleanup when needed.
                this.resTracker[s] = new ResourceTracker();
                this.track[s] = this.resTracker[s].track.bind(this.resTracker[s]);
                this.ob_scene[s] = this.track[s](new THREE.Scene());
                this.ob_scene[s].background = new THREE.Color(renderingFor(this).theme.sceneBackground);
                this.ob_scene[s].objects = [];
                this.ob_scene[s].ready = true;
                //this.ob_scene[s].group = new THREE.Group();
            }

            // Save original bands setting
            if (this.original_bands[s] === undefined) {
                this.original_bands[s] = Object.assign([], this.bands);
                ob_sort_by = this.bands[0].model[0].sortBy;
            }
            if (this.ob_scene[s].bands !== undefined)
                ob_sort_by = this.ob_scene[s].bands[0].model[0].sortBy;
            this.ob_scene[s].bands = Object.assign([], this.original_bands[s]);
            this.ob_scene[s].bands[0].model[0].sortBy = ob_sort_by;

            //this.bands[0].model[0].sortBy = ob_sort_by;
            this.ob_scene[s].model = undefined;
        }
    };

    OB_TIMELINE.prototype.ob_set_renderer = function (ob_scene_index) {
        const scene = this.ob_scene[ob_scene_index], theme = renderingFor(this).theme;
        const background = {color: new THREE.Color(theme.sceneBackground), texture: null};
        scene.userData.timelineBackground = background;
        const unsubscribe = this.backgroundTextures.subscribe(theme.sceneBackgroundImage, texture => {
            background.texture = texture;
            if (scene.userData.timelineBackground === background) applyRenderingTheme(this);
        });
        this.track[ob_scene_index]({dispose: unsubscribe});
        if (this.ob_scene[ob_scene_index].ob_renderer === undefined) {
            this.ob_scene[ob_scene_index].ob_renderer = this.track[ob_scene_index](new THREE.WebGLRenderer({antialias: true}));
            this.ob_scene[ob_scene_index].ob_renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
            this.ob_scene[ob_scene_index].ob_renderer.shadowMap.enabled = true;
        }

        const rendererElement = this.ob_scene[ob_scene_index].ob_renderer.domElement;
        scene.ob_renderer.setClearColor?.(background.color, 1);
        this.ob_timeline_body.style.backgroundColor = theme.sceneBackground;
        rendererElement.style.width = this.ob_scene[ob_scene_index].width + "px";
        rendererElement.style.height = this.ob_scene[ob_scene_index].ob_height + "px";
        if (rendererElement.parentNode !== this.ob_timeline_body) this.ob_timeline_body.appendChild(rendererElement);
        // Writing canvas dimensions clears its pixels, even at the same size.
        const ratio = scene.ob_renderer.getPixelRatio?.() ?? 1;
        if (rendererElement.width !== Math.floor(scene.width * ratio) ||
            rendererElement.height !== Math.floor(scene.ob_height * ratio))
            scene.ob_renderer.setSize(scene.width, scene.ob_height);
        // Restore the split viewport after a scene rebuild.
        this.ob_views.applyLayout();
        applyRenderingTheme(this);
    };

    OB_TIMELINE.prototype.ob_set_camera = function (ob_scene_index) {
        const scene = this.ob_scene[ob_scene_index];

        if (scene.ob_camera_type === undefined) {
            scene.ob_camera_type = "Orthographic";
        }

        if (scene.ob_camera_type === "Orthographic") {
            const ob_pos_orthographic_camera_x = 0;
            const ob_pos_orthographic_camera_y = 0;
            const ob_pos_orthographic_camera_z = scene.ob_height;

            scene.ob_camera = this.track[ob_scene_index](
                new THREE.OrthographicCamera(
                    -scene.width / 2,
                    scene.width / 2,
                    scene.ob_height,
                    0,
                    -scene.width,
                    scene.ob_far
                )
            );
            scene.ob_camera.position.set(
                ob_pos_orthographic_camera_x,
                ob_pos_orthographic_camera_y,
                ob_pos_orthographic_camera_z
            );
            scene.add(scene.ob_camera);
        } else {
            // An oblique board with shaded bars; selection never changes depth.
            const fieldOfView = renderingFor(this).camera.fieldOfView;
            const distance = Math.max(1, scene.ob_height) / (2 * Math.tan(THREE.MathUtils.degToRad(fieldOfView / 2)));
            scene.ob_camera = this.track[ob_scene_index](
                new THREE.PerspectiveCamera(
                    fieldOfView,
                    scene.width / scene.ob_height,
                    1,
                    Math.max(scene.ob_far || 50000, distance * 4)
                )
            );
            scene.add(scene.ob_camera);
            positionActivityCamera(this,ob_scene_index);
            scene.add(this.track[ob_scene_index](new THREE.AmbientLight(renderingFor(this).camera.ambientColor,renderingFor(this).camera.ambientIntensity)));
            const light=this.track[ob_scene_index](new THREE.DirectionalLight(renderingFor(this).camera.directionalColor,renderingFor(this).camera.directionalIntensity));
            light.position.set(-scene.width/2,scene.ob_height,scene.ob_height);
            scene.add(light);
        }

        // Set all listeners
        this.ob_setListeners(ob_scene_index);
        this.ob_perspective?.attach(ob_scene_index);

        // requestAnimationFrame(this.animate);
        this.ob_render(ob_scene_index);

        // console.log("ob_set_camera() - camera:" + scene.ob_camera_type);
    };

    OB_TIMELINE.prototype.runEmptyTimeline = function (ob_scene_index) {
        let sessions = "{'dateTimeFormat': 'iso8601','scene': '0','events' : [{}]}";
        this.ob_scene[ob_scene_index].sessions = eval('(' + (sessions) + ')');
        let that_scene = this;
        clearTimeout(this.update_this_scene);
        this.update_this_scene = setTimeout(function () {
            that_scene.update_all_timelines(ob_scene_index, that_scene.header, that_scene.params, that_scene.ob_scene[ob_scene_index].bands,
                that_scene.ob_scene[ob_scene_index].model, that_scene.ob_scene[ob_scene_index].sessions,
                that_scene.ob_scene[ob_scene_index].ob_camera_type);
        }, 0);
        this.update_this_scene = setTimeout(function () {
            that_scene.update_all_timelines(ob_scene_index, that_scene.header, that_scene.params, that_scene.ob_scene[ob_scene_index].bands,
                that_scene.ob_scene[ob_scene_index].model, that_scene.ob_scene[ob_scene_index].sessions,
                that_scene.ob_scene[ob_scene_index].ob_camera_type);
        }, 0);
    };

    OB_TIMELINE.prototype.ob_getDataType = function (ob_scene_index, json) {
        if (json.openbexi_timeline?.[0]?.filters) {
            return "filters";
        }
        if (json.event_descriptor) {
            return "event_descriptor";
        }
        return "events";
    };

    OB_TIMELINE.prototype.load_data = function (ob_scene_index) {
        const ob_scene = this.ob_scene[ob_scene_index];

        if (this.staticData) {
            if (this.localSource && (this.ob_results?.cancelled || this.ob_results?.error)) return this.loadLocalData();
            if (this.ob_results) {
                this.ob_results.state.query = ob_scene.ob_search_value || '';
                this.ob_results.request();
                return;
            }
            ob_scene.sessions = searchTimelineData(this.staticData, ob_scene.ob_search_value);
            this.update_scene(ob_scene_index, this.header, this.params, ob_scene.bands,
                ob_scene.model, ob_scene.sessions, ob_scene.ob_camera_type, null, false);
            return;
        }

        if (this.ob_scene !== undefined && ob_scene.ob_interval_move !== undefined) {
            clearInterval(ob_scene.ob_interval_move);
        }

        if (!this.data) {
            this.update_scene(ob_scene_index, this.header, this.params, ob_scene.bands,
                ob_scene.model, ob_scene.sessions,
                ob_scene.ob_camera_type, null, false);
            return;
        }

        if (this.data.includes("startDate=test")) {
            this.method = "POST";
        } else if (this.data.includes("readDescriptor") || this.data.includes("updateFilter") ||
            this.data.includes("addFilter") || this.data.includes("saveFilter") ||
            this.data.includes("deleteFilter") || this.data.includes("readFilters")) {
            this.method = "POST";
        } else if (this.data.includes("updateEvent") || this.data.includes("addEvent") ||
            this.data.includes("deleteEvent")) {
            this.method = "POST";
        } else if (!this.data.includes(".json") && !this.data.includes("UTC")) {
            this.data = this.ob_get_url_head(ob_scene_index) +
                "?startDate=" + ob_scene.minDate +
                "&endDate=" + ob_scene.maxDate +
                "&scene=" + ob_scene_index +
                "&namespace=" + namespace +
                "&filterName=" + encodeURIComponent(ob_scene.ob_filter_name || '') +
                "&filter=" + encodeURIComponent(ob_scene.ob_filter_value) +
                "&search=" + encodeURIComponent(ob_scene.ob_search_value || '') +
                "&timelineName=" + this.name +
                "&userName=" + this.ob_user_name;
            this.method = "GET";
        } else {
            this.data = this.ob_get_url_head(ob_scene_index) +
                "?startDate=" + ob_scene.minDate +
                "&endDate=" + ob_scene.maxDate +
                "&scene=" + ob_scene_index +
                "&namespace=" + namespace +
                "&filterName=" + encodeURIComponent(ob_scene.ob_filter_name || '') +
                "&filter=" + encodeURIComponent(ob_scene.ob_filter_value) +
                "&search=" + encodeURIComponent(ob_scene.ob_search_value || '') +
                "&timelineName=" + this.name +
                "&userName=" + this.ob_user_name;
            this.method = "GET";
        }

        this.data = cleanTimelineURL(this.data).href;
        if(this.visibleNamespaces){const scoped=new URL(this.data);scoped.searchParams.set('namespaces',JSON.stringify([...this.visibleNamespaces].sort()));this.data=scoped.href;}

        const results = this.ob_results;
        if (results && this.method === 'GET' && this.progressiveLoading !== false) {
            this.dataAbort?.abort(); this.eventSource?.close(); results.requestRevision++;
            clearTimeout(this.requestTimeout);
            this.ob_loader ??= new TimelineLoader(this);
            this.ob_loader.load(this.data, {refresh:Boolean(results.error || results.cancelled)});
            return;
        }
        results?.beginLoad();
        this.ob_loader?.cancel();
        const requestRevision = results ? ++results.requestRevision : 0;
        this.dataAbort?.abort();
        this.dataAbort = new AbortController();
        const requestSignal = this.dataAbort.signal;
        const currentRequest = () => !results || results.requestRevision === requestRevision;
        clearTimeout(this.requestTimeout);
        this.requestTimeout=setTimeout(()=>{
            if (!currentRequest()) return;
            this.dataAbort?.abort(); this.eventSource?.close();
            if (results) { results.fetching=false; results.fail(new Error('Connection timed out. Use Retry or reconnect when the server is available.')); }
            this.ob_not_connected(ob_scene_index);
        },15000);
        if (results && this.data.includes('readFilters') && this.progressiveLoading !== false) {
            results.loading=false; results.fetching=true; results.updateUI();
        }
        if (results && !new URL(this.data, window.location.href).searchParams.has('ob_request') && !this.data.includes('startDate=test')) this.method = 'GET';
        if (results && this.method === 'GET') {
            const requestURL = new URL(this.data, window.location.href);
            requestURL.searchParams.set('matchProtocol', '1');
            requestURL.searchParams.set('search', results.state.query);
            requestURL.searchParams.set('searchMode', results.state.searchMode);
            if (results.domain) {
                requestURL.searchParams.set('startDate', new Date(results.domain.from).toUTCString());
                requestURL.searchParams.set('endDate', new Date(results.domain.to).toUTCString());
            }
            this.data = requestURL.href;
        }

        let ob_url_secure = this.data && this.data.match(/^(https|http?):\/\//);
        if (ob_url_secure !== null && ob_url_secure.length === 2) {
            if (!!window.EventSource && this.data.includes("sse") && this.method === "GET") {
                let that = this;
                this.ob_not_connected(ob_scene_index);

                if (this.eventSource !== undefined) {
                    this.eventSource.close();
                }

                let eventSource = new EventSource(traceURL(this.data), {
                    // If clients have set Access-Control-Allow-Credentials to true, the openbexi.timeline.server
                    // will not permit the use of credentials and access to resource by the client will be blocked
                    // by CORS policy withCredentials: true
                });

                this.eventSource = eventSource;

                eventSource.onmessage = function (e) {
                    if (!currentRequest()) return;
                    clearTimeout(that.requestTimeout);
                    if (results) results.fetching=false;
                    that.ob_connected(ob_scene_index);
                    let json;
                    try { json = JSON.parse(e.data); } catch { results?.fail(new Error('Invalid server response.')); return; }
                    let dataType = that.ob_getDataType(ob_scene_index, json);

                    if (dataType === "filters") {
                        try {
                            that.set_user_setting_and_filters(ob_scene_index, json);
                            that.data = that.ob_get_url_head(ob_scene_index) +
                                "?startDate=" + that.ob_scene[ob_scene_index].minDate +
                                "&endDate=" + that.ob_scene[ob_scene_index].maxDate +
                                "&scene=" + ob_scene_index +
                                "&namespace=" + namespace +
                                "&filterName=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_name || '') +
                                "&filter=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_value) +
                                "&search=" + that.ob_scene[ob_scene_index].ob_search_value +
                                "&timelineName=" + that.name +
                                "&userName=" + that.ob_user_name;
                            that.update_scene(ob_scene_index, that.header, that.params,
                                that.ob_scene[ob_scene_index].bands, that.ob_scene[ob_scene_index].model,
                                that.ob_scene[ob_scene_index].sessions, that.ob_scene[ob_scene_index].ob_camera_type,
                                null, true);
                        } catch (err) {
                            timelineTrace('ERROR', 'POST - cannot save setting_and_filters ...');
                            results?.fail(err);
                        }
                    } else if (dataType === "event_descriptor") {
                        if (results) { results.loading = false; results.pending = false; results.updateUI(); }
                        try {
                            let data = json;
                            if (data !== undefined && data.event_descriptor[0] !== undefined) {
                                that.ob_open_descriptor(ob_scene_index, data.event_descriptor[0]);
                            }
                        } catch (err) {
                            timelineTrace('ERROR', 'POST - cannot read event_descriptor ...');
                        }
                    } else {
                        if (results && json.timelineMatch) {
                            try {
                                const data = parseTimelineData(JSON.stringify(json));
                                results.acceptRemote(data, json.timelineMatch);
                            } catch (error) { results.fail(error); }
                            return;
                        }
                        results?.acceptRemote(json, null);
                        that.ob_scene[ob_scene_index].sessions = json;
                        if (that.ob_scene[ob_scene_index].sessions.scene !== undefined) {
                            ob_scene_index = that.ob_scene[ob_scene_index].sessions.scene;
                        }
                        //if (that.ob_scene[ob_scene_index].sessions.events.length > 0)
                        that.update_scene(ob_scene_index, that.header, that.params,
                            that.ob_scene[ob_scene_index].bands, that.ob_scene[ob_scene_index].model,
                            that.ob_scene[ob_scene_index].sessions, that.ob_scene[ob_scene_index].ob_camera_type,
                            null, false);
                    }
                };

                eventSource.onopen = function () {
                    if (!currentRequest()) return;
                    that.ob_connected(ob_scene_index);
                };

                eventSource.onerror = function () {
                    if (!currentRequest()) return;
                    eventSource.close();
                    results?.fail(new Error('Connection interrupted; retaining the last complete view.'));
                    that.ob_not_connected(ob_scene_index);
                    // A failed stream stays actionable through Retry instead of
                    // continuously replacing requests and locking the controls.
                    if (results) return;
                    if (!that.data.includes("updateFilter") && !that.data.includes("addFilter")
                        && !that.data.includes("saveFilter") && !that.data.includes("deleteFilter")
                        && !that.data.includes("readFilters") && !that.data.includes("event_descriptor")
                        && !that.data.includes("readDescriptor")) {
                        timelineTrace('WARNING', 'SSE - onerror');
                        that.data = that.ob_get_url_head(ob_scene_index) +
                            "?startDate=" + that.ob_scene[ob_scene_index].minDate +
                            "&endDate=" + that.ob_scene[ob_scene_index].maxDate +
                            "&scene=" + ob_scene_index +
                            "&namespace=" + namespace +
                            "&filterName=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_name || '') +
                            "&filter=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_value) +
                            "&search=" + that.ob_scene[ob_scene_index].ob_search_value +
                            "&timelineName=" + that.name +
                            "&userName=" + that.ob_user_name;
                        that.load_data(ob_scene_index);
                    } else {
                        that.data = that.ob_get_url_head(ob_scene_index) +
                            "?startDate=" + that.ob_scene[ob_scene_index].minDate +
                            "&endDate=" + that.ob_scene[ob_scene_index].maxDate +
                            "&scene=" + ob_scene_index +
                            "&namespace=" + namespace +
                            "&filterName=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_name || '') +
                            "&filter=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_value) +
                            "&search=" + that.ob_scene[ob_scene_index].ob_search_value +
                            "&timelineName=" + that.name +
                            "&userName=" + that.ob_user_name;
                        that.ob_connected(ob_scene_index);
                        return;
                    }
                    timelineTrace('WARNING', 'SSE - reconnecting ...');
                }
            } else {
                let that = this;
                const savingFilter=['saveFilter','addFilter'].includes(new URL(this.data,window.location.href).searchParams.get('ob_request'));
                this.ob_not_connected(ob_scene_index);
                fetchTimeline(this.data, {
                    method: this.method,
                    signal: requestSignal,
                    dataType: 'json',
                    mode: 'cors',
                    headers: {
                        "Accept": "application/json",
                        'Content-Type': 'application/json',
                    }
                }).then(response => {
                    if (!currentRequest()) return;
                    clearTimeout(this.requestTimeout);
                    if (results) results.fetching=false;
                    if (response.ok) {
                        timelineTrace('INFO', "Response OK!");
                        this.ob_connected(ob_scene_index);
                        return readTimelineResponse(response, 'Timeline request');
                    } else if ([404,405].includes(response.status) && this.autoEndpoint && this.data.includes('/openbexi_timeline/sessions')) {
                        this.autoEndpoint=false;
                        this.data=this.data.replace('/openbexi_timeline/sessions','/openbexi_timeline_sse/sessions');
                        this.load_data(ob_scene_index);
                        return;
                    } else {
                        throw new Error('Server request failed: HTTP ' + response.status);
                    }
                }).then((json) => {
                    if (!currentRequest() || !json) return;
                    let dataType = that.ob_getDataType(ob_scene_index, json);

                    if (dataType === "filters") {
                        try {
                            that.set_user_setting_and_filters(ob_scene_index, json);
                            that.data = that.ob_get_url_head(ob_scene_index) +
                                "?startDate=" + that.ob_scene[ob_scene_index].minDate +
                                "&endDate=" + that.ob_scene[ob_scene_index].maxDate +
                                "&scene=" + ob_scene_index +
                                "&namespace=" + namespace +
                                "&filterName=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_name || '') +
                                "&filter=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_value) +
                                "&search=" + that.ob_scene[ob_scene_index].ob_search_value +
                                "&timelineName=" + that.name +
                                "&userName=" + that.ob_user_name;
                            that.method = "GET";
                            that.update_scene(ob_scene_index, that.header, that.params,
                                that.ob_scene[ob_scene_index].bands, that.ob_scene[ob_scene_index].model,
                                that.ob_scene[ob_scene_index].sessions, that.ob_scene[ob_scene_index].ob_camera_type,
                                null, true);
                        } catch (err) {
                            timelineTrace('ERROR', 'POST - cannot save setting_and_filters ...' + err);
                            results?.fail(err);
                        }
                    } else if (dataType === "event_descriptor") {
                        if (results) { results.loading = false; results.pending = false; results.updateUI(); }
                        try {
                            if (json !== undefined && json.event_descriptor[0] !== undefined) {
                                that.ob_open_descriptor(ob_scene_index, json.event_descriptor[0]);
                            }
                            that.data = that.ob_get_url_head(ob_scene_index) +
                                "?startDate=" + that.ob_scene[ob_scene_index].minDate +
                                "&endDate=" + that.ob_scene[ob_scene_index].maxDate +
                                "&scene=" + ob_scene_index +
                                "&namespace=" + namespace +
                                "&filterName=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_name || '') +
                                "&filter=" + encodeURIComponent(that.ob_scene[ob_scene_index].ob_filter_value) +
                                "&search=" + that.ob_scene[ob_scene_index].ob_search_value +
                                "&timelineName=" + that.name +
                                "&userName=" + that.ob_user_name;
                        } catch (err) {
                            timelineTrace('ERROR', 'POST - cannot read event_descriptor ...');
                        }
                    } else {
                        if (results && json.timelineMatch) {
                            const data = parseTimelineData(JSON.stringify(json));
                            results.acceptRemote(data, json.timelineMatch);
                            return;
                        }
                        results?.acceptRemote(json, null);
                        that.ob_scene[ob_scene_index].sessions = json;
                        if (that.ob_scene[ob_scene_index].sessions.scene !== undefined) {
                            ob_scene_index = that.ob_scene[ob_scene_index].sessions.scene;
                        }
                        //if (that.ob_scene[ob_scene_index].sessions.events.length > 0)
                        that.update_scene(ob_scene_index, that.header, that.params,
                            that.ob_scene[ob_scene_index].bands, that.ob_scene[ob_scene_index].model,
                            that.ob_scene[ob_scene_index].sessions, that.ob_scene[ob_scene_index].ob_camera_type,
                            null, false);
                    }
                }).catch(err => {
                    if (!currentRequest() || err.name === 'AbortError') return;
                    clearTimeout(this.requestTimeout);
                    if (results) results.fetching=false;
                    if(savingFilter)showFilterError(this,err);
                    results?.fail(err);
                    timelineTrace('ERROR', 'Error message:', err.statusText);
                    this.ob_not_connected(ob_scene_index);
                });
            }
        }
    };

    window.onscroll = function () {
        ob_timelines.forEach(function (ob_timeline) {
            //ob_timeline.ob_timeline_header.style.top = "0px";
        });
    };

    window.addEventListener('resize', function () {
        ob_timelines.forEach(function (ob_timeline) {
            if (ob_timeline.ob_viewport) ob_timeline.ob_viewport.schedule();
            else ob_timeline.ob_scene_init(ob_timeline.ob_render_index);
        });
    }, false);

    OB_TIMELINE.prototype.getLocalStorage = function () {
        this.ob_user_name = "guest";
        this.ob_email_name = "";

        try {
            if (localStorage.user !== undefined) {
                this.ob_user = JSON.parse(localStorage.user.toLowerCase());
                this.ob_email = JSON.parse(localStorage.email.toLowerCase());
                this.ob_user_name = this.ob_user.name;
                this.ob_email_name = this.ob_email.name;
            } else {
                localStorage.user = JSON.stringify({name: "guest"});
                localStorage.email = JSON.stringify({name: ""});
            }
        } catch (e) {
        }

        if (this.ob_user_name === "guest") {
            localStorage.user = JSON.stringify({name: "guest"});
            localStorage.email = JSON.stringify({name: ""});
        }
    };

    OB_TIMELINE.prototype.loadLocalData = async function () {
        this.localDataAbort?.abort();
        const controller=this.localDataAbort=new AbortController();
        const results=this.ob_results;
        results.fetching=true; results.complete=false; results.cancelled=false; results.error='';
        results.localProgress=describeLocalProgress({stage:'download'}); results.updateUI();
        try {
            const response=await fetch(this.localSource.url,{signal:controller.signal});
            if (!response.ok) throw new Error(`Dataset HTTP error: ${response.status}`);
            const dataset=await readLocalTimelineData(response,this.localSource.config,{
                signal:controller.signal,
                onProgress:progress=>{
                    if (controller.signal.aborted || this.localDataAbort!==controller) return;
                    results.localProgress=describeLocalProgress(progress); results.updateUI();
                }
            });
            if (controller.signal.aborted || this.localDataAbort!==controller) return this;
            this.staticData=applyLocalNamespace(dataset,this.hbdsNamespace);
            if (!this.localLoaded) {
                results.domain=undefined; results.map=null; results.ranges.clear(); results.visibleRanges.clear();
            }
            this.localLoaded=true; results.fetching=false; results.localProgress=''; results.commit();
        } catch(error) {
            if (controller.signal.aborted || this.localDataAbort!==controller) return this;
            results.fetching=false; results.localProgress=''; results.fail(error);
        }
        return this;
    };

    OB_TIMELINE.prototype.loadModel = function (model, options = {}) {
        return this.modelStartup.load(model,options);
    };

    OB_TIMELINE.prototype.validateModel = function (data, model) {
        validateRendering(data.rendering);
        if (data.dataSource) validateDemoModel(data, {label: String(model)});
        else validateLegacyModel(data, {label: String(model)});
        if (!data.params?.[0] || !data.bands?.length) throw new Error('Invalid timeline model');
    };

    OB_TIMELINE.prototype.applyModel = async function (data, options = {}) {
        const application=this.modelApplication=(this.modelApplication || 0)+1;
        this.modelDocument = structuredClone(data);
        this.rendering = resolveRendering(data.rendering);
        this.recordVisuals?.dispose();
        this.recordVisuals=this.rendering.recordVisuals.enabled?new TimelineRecordVisuals(this):null;
        const visuals=this.recordVisuals;
        if(visuals) {
            await visuals.ready();
            if(application!==this.modelApplication || visuals.disposed)return this;
        }
        this.params = structuredClone(data.params);
        this.bands = structuredClone(data.bands);
        this.params[0].camera ??= this.rendering.camera.mode;
        const useLocalData=()=>{
            this.staticData={dateTimeFormat:'iso8601',events:[]};
            if(['current_time','Date.now()'].includes(this.params[0].date))this.params[0].date=new Date().toISOString();
        };
        // Hosts may supply an existing JSON payload without a URL, credentials,
        // or a provider request. Normalization stays inside the renderer.
        if (Object.hasOwn(options,'inlineData')) {
            const source=data.dataSource || {};
            this.staticData=applyLocalNamespace(parseTimelineData(JSON.stringify(options.inlineData),source),this.hbdsNamespace);
            this.staticTimeAxis=source.time;
            if(this.staticTimeAxis?.kind==='numeric')this.params[0].date=new Date(timelineValueToTime(this.params[0].date,this.staticTimeAxis)).toISOString();
            else if(['current_time','Date.now()'].includes(this.params[0].date))this.params[0].date=new Date().toISOString();
            this.formatEventDate=value=>formatTimelineValue(value,this.staticTimeAxis,'yyyy-MM-dd HH:mm',this.params[0].displayOffsetMinutes || 0);
            this.params[0].data='';
            this.initializeTimeline();
            return this;
        }
        if(options.offline) {
            useLocalData();
            this.formatEventDate=value=>formatTimelineValue(value,null,'yyyy-MM-dd HH:mm');
            this.initializeTimeline();
            return this;
        }
        if (data.dataSource) {
            const dataset = options.dataset || data.dataSource.url;
            if (!dataset) throw new Error('The model needs a dataset URL');
            useLocalData();
            this.staticTimeAxis = data.dataSource.time;
            if (this.staticTimeAxis?.kind === "numeric") this.params[0].date = new Date(timelineValueToTime(this.params[0].date, this.staticTimeAxis)).toISOString();
            this.formatEventDate = value => formatTimelineValue(value, this.staticTimeAxis, "yyyy-MM-dd HH:mm", this.params[0].displayOffsetMinutes || 0);
            this.params[0].data = "";
            this.ob_visible_view = this.params[0].overview !== false;
            for (const key of ["width", "height", "top", "left"]) {
                if (Number.isFinite(options[key])) this.params[0][key] = options[key];
            }
            this.initializeTimeline();
            this.localSource={url:dataset,config:data.dataSource};
            return this.loadLocalData();
        } else {
            this.params[0].title ||= "Timeline report";
            const configured = options.providerUrl || this.params[0].data || options.defaultProviderUrl;
            if (configured && /\.json(?:[?#]|$)/i.test(configured)) {
                useLocalData();
                this.formatEventDate = value => formatTimelineValue(value, null, 'yyyy-MM-dd HH:mm');
                this.params[0].data = '';
                this.initializeTimeline(); this.localSource={url:configured,config:{}};
                return this.loadLocalData();
            } else this.params[0].data = configured;
        }
        this.initializeTimeline();
        return this;
    };

    OB_TIMELINE.prototype.updateURL = async function () {
        const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),750);
        try {
            const response=await fetch(new URL('../openbexi_timeline/config',import.meta.url),
                {signal:controller.signal,headers:{Accept:'application/json'}});
            if(response.ok) {
                const config=await response.json();
                if(typeof config.data==='string' && config.data) {
                    this.autoEndpoint=false;return new URL(config.data,window.location.href).href;
                }
            }
        } catch { /* Static hosts use the established fallback. */ }
        finally {clearTimeout(timeout);}
        this.autoEndpoint=true;
        return new URL('openbexi_timeline/sessions', window.location.href).href;
    };

    OB_TIMELINE.prototype.initializeTimeline = function () {
        if(this.modelStartup?.initializedModel)return;
        this.modelStartup?.initialized();
        // Initialization logic here
        this.ob_init();
        this.ob_perspective = new TimelinePerspective(this);
        this.ob_results = new TimelineResults(this);
        this.ob_visible_view ??= this.params[0].overview !== false;
        if (!this.staticData && /^https?:\/\//.test(this.data) && !this.data.includes('startDate=test')) {
            // The connected shell and protocol use real instants from the first
            // frame. Applying the legacy display offset here shifted the first
            // request by the browser's UTC offset before any records arrived.
            this.ob_results.remoteData = {dateTimeFormat:'iso8601', events:[]};
            const center = this.get_synced_time();
            this.ob_results.prepare(this.ob_results.remoteData, {version:1, revision:'shell',query:'', complete:false,hasCondition:false,
                domain:{from:new Date(center-43200000).toISOString(),to:new Date(center+43200000).toISOString()}});
        }
        this.ob_viewport = new TimelineViewport(this);
        this.ob_scene_index = 0;
        this.first_sync = undefined;
        if (this.staticData) {
            this.reset_synced_time("new_sync", 0);
            restoreLocalFilter(this);
            this.ob_results.prepare(this.staticData);
            this.first_sync = true;
            this.ob_scene[0].sessions = this.ob_results.projection;
            ob_timelines.push(this);
            this.update_all_timelines(0, this.header, this.params, this.ob_scene[0].bands,
                this.ob_scene[0].model, this.ob_scene[0].sessions, this.camera || "Orthographic");
            this.ob_results.remember();
            this.modelStartup?.complete();
            return;
        }
        this.update_scene(this.ob_scene_index, null, this.params,
            this.bands, this.model, this.sessions, null, null,
            false);
        ob_timelines.push(this);
        // Render the initial shell while filters/data load, so a first-response
        // failure remains visible even when there is no previous snapshot.
        if (/^https?:\/\//.test(this.data)) {
            this.ob_results.pending = true;
            this.ob_scene[0].sessions = {dateTimeFormat: 'iso8601', events: []};
            this.update_all_timelines(0, this.header, this.params, this.ob_scene[0].bands,
                this.ob_scene[0].model, this.ob_scene[0].sessions, this.camera || 'Orthographic');
        }
        this.modelStartup?.complete();
    };
    this.modelStartup=new TimelineModelStartup(this,options);
}

// Export the OB_TIMELINE constructor function
export {OB_TIMELINE};
