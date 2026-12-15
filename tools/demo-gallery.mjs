import {chapterURL, stories} from '../src/openbexi_demo_stories.js';

// Shared by the README generator and the offline browser capture.
function tour(demo, story, title, alt, prompt) {
    const chapter = stories[demo].find(entry => entry.id === story);
    if (!chapter) throw new Error('Unknown gallery chapter: ' + story);
    return {demo, title, alt, prompt, image:'docs/ui/gallery/' + story + '.jpg', href:chapterURL(demo,chapter)};
}

export const feature = tour('dinausaurs', 'museum', 'A walk through time',
    'Four dinosaur models arranged by age in the 3D museum', 'Compare dinosaur ranges across the Jurassic and Cretaceous.');
export const gallery = [
    tour('dinausaurs', 'extinction', 'The last dinosaurs', 'Fossil ranges at the end of the Cretaceous',
        'Which ranges reach the end of the Cretaceous?'),
    tour('space_exploration', 'apollo', 'Missions to the Moon', 'Apollo records in the timeline and table',
        'Compare key moments from Apollo 8, 11 and 13.'),
    tour('monet', 'garden', 'Monet at Giverny', 'Monet’s paintings and life events on two time scales',
        'Compare the years of his paintings with his age.'),
    tour('religions', 'parallel', 'Parallel histories', 'Periods and events across religious traditions',
        'Compare three centuries across multiple traditions.'),
    tour('jfk', 'arrival', 'Dallas, 1963', 'Minute-by-minute chronology of the Dallas visit',
        'Explore the morning of November 22 in local accounts.'),
    tour('default-dataset', 'overlap', 'A busy day', 'Overlapping activities in a fictional schedule',
        'Find concurrent tasks in a day of sample data.'),
    tour('ephemeris', 'passes', 'Satellite visibility', 'Satellite visibility windows grouped by satellite',
        'Spot overlapping windows for two satellites.'),
    {title:'Embedded timeline', image:'docs/ui/gallery/embedded.jpg', href:'demos/embedded-earth-orbit.html',
        alt:'An interactive timeline of fictional satellite launches and re-entries inside a host page',
        prompt:'Select a launch and watch the host page respond.'}
];
