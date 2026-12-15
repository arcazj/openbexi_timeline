import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {projectRoot} from './serve-demos.mjs';
import {readDemoCatalog} from './update-demo-readme.mjs';
import {verifyPublicHbds} from './verify-hbds-public.mjs';
import {feature, gallery} from './demo-gallery.mjs';
import {chapterURL, stories} from '../src/openbexi_demo_stories.js';

const root=await fs.realpath(projectRoot);
await verifyPublicHbds(root);
const output=path.join(root,'dist','pages');
await fs.mkdir(output,{recursive:true});
if(await fs.realpath(output)!==output) throw new Error('Pages output must stay in dist/pages without symlinks.');
// Rebuild only this verified output directory; never copy the working tree wholesale.
await fs.rm(output,{recursive:true});
await fs.mkdir(output,{recursive:true});
const manifest=JSON.parse(await fs.readFile(path.join(root,'release/public-files.json'),'utf8'));
const publicAssets=manifest.filter(file=>/^(?:css|icon|help|docs|schemas|swagger|json\/test-data|models\/demos|demos)\//.test(file)
    || /^(?:HBDS\/schema\/|HBDS\/templates\/models\/)/.test(file) || file === 'HBDS/templates/default.hbds.json'
    || /^src\/[^/]+\.js$/.test(file) || /^src\/vendor\/yaml\//.test(file)
    || ['demos.html','openbexi_timeline_model.html','openbexi_timeline_model_preview.html','openbexi_timeline_embed.html',
        'HBDS/templates/models/regular_timeline.json','HBDS/templates/models/regular_timeline_earthquake.json','README.md','LICENSE'].includes(file));
const dependencies=[
    'node_modules/three/build/three.module.min.js','node_modules/three/examples/jsm/controls/DragControls.js',
    'node_modules/three/examples/jsm/controls/OrbitControls.js',
    'node_modules/three/examples/jsm/loaders/GLTFLoader.js',
    'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js',
    'node_modules/three/examples/jsm/utils/SkeletonUtils.js',
    'node_modules/three/LICENSE','node_modules/three-spritetext/dist/three-spritetext.mjs',
    'node_modules/three-spritetext/LICENSE','node_modules/simple-jscalendar/source/jsCalendar.min.js',
    'node_modules/simple-jscalendar/LICENSE'
];
for(const file of [...publicAssets,...dependencies]) {
    if(path.isAbsolute(file) || file.includes('\\') || file.split('/').some(part=>!part || part==='..' || part==='.'))
        throw new Error('Invalid Pages asset: '+file);
    const source=path.join(root,file),destination=path.join(output,file);
    if(await fs.realpath(source)!==source || !(await fs.lstat(source)).isFile()) throw new Error('Invalid Pages source: '+file);
    await fs.mkdir(path.dirname(destination),{recursive:true});
    await fs.copyFile(source,destination);
}
// Pages has no backend API. Keep its documented disabled actions without probing a nonexistent service.
const helpFile=path.join(output,'help/resources.json');
const help=JSON.parse(await fs.readFile(helpFile,'utf8'));
for(const section of help.sections) for(const link of section.links) delete link.probe;
await fs.writeFile(helpFile,JSON.stringify(help,null,2)+'\n');
const catalog=await readDemoCatalog();
const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const links=catalog.demos.map(demo=>{
    const chapter=stories[demo.id]?.[0];
    const tour=chapter ? `<a href="${escape(chapterURL(demo.id,chapter))}">Start tour</a>` : '';
    return `<li><a href="${escape(chapterURL(demo.id))}">${escape(demo.title)}</a> ${tour}<p>${escape(demo.description)}</p></li>`;
}).join('\n');
const pictures=[feature,...gallery].map(card=>{
    if (!publicAssets.includes(card.image)) throw new Error('Missing public screenshot: '+card.image);
    return `<a href="${escape(card.href)}"><img width="1440" height="840" alt="${escape(card.alt)}" src="${card.image}"><strong>${escape(card.title)}</strong><span>${escape(card.prompt)}</span></a>`;
}).join('\n');
await fs.writeFile(path.join(output,'index.html'),`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenBEXI Timeline live demos</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:1120px;margin:3rem auto;padding:0 1.2rem;color:#103c39;background:#f5f8f6}
a{color:#105c55;text-underline-offset:3px}li{margin:1rem 0}li a+a{margin-left:1rem}p{margin:.3rem 0}footer{margin:2rem 0}
.gallery{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));margin:2rem 0}
.gallery a{background:white;overflow:hidden;border-radius:12px;border:1px solid #d6e3dd;text-decoration:none;padding-bottom:1rem}
.gallery a:is(:hover,:focus-visible){outline:3px solid #167668}
img{display:block;width:100%;height:auto;border-bottom:1px solid #d6e3dd}
strong,span{display:block;margin:.75rem 1rem 0;font-size:1.2rem}span{color:#354a45;font-size:.94rem;margin-top:.25rem}
</style></head>
<body><main><h1>OpenBEXI Timeline live demos</h1><p>Choose a screenshot for a guided example or <a href="#datasets">browse the full datasets</a>.</p>
<div class="gallery">${pictures}</div><h2 id="datasets">Full datasets</h2><ul>${links}</ul></main>
<footer><a href="docs/help-guide.html">User guide</a> · <a href="https://github.com/arcazj/openbexi_timeline">Source and documentation</a></footer></body></html>\n`);
await fs.writeFile(path.join(output,'.nojekyll'),'');
const {version}=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
const commit=process.env.GITHUB_SHA || execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
await fs.writeFile(path.join(output,'version.json'),JSON.stringify({version,commit})+'\n');
console.log(`Built ${catalog.demos.length} demos and ${publicAssets.length+dependencies.length} public assets in dist/pages (${version}).`);
