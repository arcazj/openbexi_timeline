// Public, authored chapters. Dates on numeric axes use the model's units.
// Dinosaur highlights stay visible in clusters without filtering the dataset.
const fossils = 'https://www.nps.gov/subjects/fossils/';
function namedRecords(names) {
    return {names, filter: 'expr: title IN (' + names.map(name => JSON.stringify(name)).join(', ') + ')'};
}

function exhibit(id, title, range, names, text, source, museum = true) {
    return {id, title, range, text, source: fossils + source + '.htm', museum, names};
}

export const stories = {
    dinausaurs: [
        exhibit('museum', 'A walk through time', [212, 47],
            ['Dilophosaurus', 'Stegosaurus', 'Giganotosaurus', 'Tyrannosaurus'],
            'Select a dinosaur to inspect it. Choose Orbit to rotate and zoom, or switch to Scientific to compare fossil ranges. Sizes are illustrative.', 'dinosaurs'),
        exhibit('origins', 'One supercontinent', [237, 198],
            ['Eoraptor', 'Herrerasaurus', 'Coelophysis', 'Plateosaurus', 'Riojasaurus'],
            'The earliest dinosaurs lived on Pangaea. Read from older to younger. Which of these Triassic fossils appear as points, and which span a range?', 'triassic-dinosaurs'),
        exhibit('continents', 'A world pulling apart', [235, 135],
            ['Coelophysis', 'Plateosaurus', 'Dilophosaurus', 'Brachiosaurus', 'Diplodocus'],
            'As Pangaea split, the land available to dinosaurs changed. Follow the succession from Coelophysis to Diplodocus across the Triassic and Jurassic.', 'dinosaurs'),
        exhibit('giants', 'The age of giants', [161, 135],
            ['Apatosaurus', 'Brachiosaurus', 'Diplodocus', 'Stegosaurus', 'Allosaurus'],
            'Which dinosaurs shared the Jurassic? Compare the long necks of three sauropods with the plates of Stegosaurus. Model sizes are illustrative.', 'jurassic-dinosaurs'),
        exhibit('predators', 'Could they have met?', [162, 60],
            ['Allosaurus', 'Stegosaurus', 'Triceratops', 'Tyrannosaurus'],
            'Stegosaurus and Tyrannosaurus lived millions of years apart. Which predator overlaps Stegosaurus? Overlap in time alone cannot prove an encounter.', 'jurassic-dinosaurs'),
        exhibit('flight', 'The origins of flight', [165, 75],
            ['Archaeopteryx', 'Compsognathus', 'Deinonychus', 'Velociraptor', 'Oviraptor'],
            'Birds evolved among theropod dinosaurs. Find Archaeopteryx in the Jurassic, then compare its age with Velociraptor. Each range shows when a genus lived.', 'major-groups-of-dinosaurs'),
        exhibit('extinction', 'The last days', [88, 60],
            ['Velociraptor', 'Parasaurolophus', 'Ankylosaurus', 'Triceratops', 'Tyrannosaurus'],
            'An asteroid struck about 66 million years ago. Which ranges reach the end of the Cretaceous? This historical atlas rounds some endpoints to 65 Ma.', 'extinction-events', false),
        exhibit('survivors', 'Which dinosaurs survived?', [165, 60],
            ['Archaeopteryx', 'Deinonychus', 'Velociraptor', 'Tyrannosaurus'],
            'Some birds survived the extinction. Trace back to the early bird Archaeopteryx. A fossil range ending here does not mean every related lineage disappeared.', 'extinction-events'),
        exhibit('discovery', 'From quarry to museum', [163, 135],
            ['Diplodocus', 'Stegosaurus', 'Allosaurus', 'Apatosaurus'],
            'In 1899 an expedition found a Diplodocus skeleton in Wyoming. Select Diplodocus and read its fossil age on the axis. Which other genera lived at the same time?', 'famous-dinosaurs')
    ],
    space_exploration: [
        {id:'orbit', title:'The race to orbit', range:['1957-01-01','1962-01-01'], search:'Sputnik',
            text:'Follow the Sputnik entries across the first years of the space race. Open a record to see what flew and what happened after launch.'},
        {id:'apollo', title:'Three journeys to the Moon', range:['1968-10-01','1970-10-01'], view:'split',
            filter:'expr: title CONTAINS "Apollo 8" OR title CONTAINS "Apollo 11" OR title CONTAINS "Apollo 13"',
            text:'Compare Apollo 8, 11 and 13. How many days passed between the Apollo 13 tank rupture and splashdown? Select a row to locate it on the timeline.'},
        {id:'voyager', title:'Beyond the Moon', range:['1977-01-01','2014-01-01'], search:'Voyager',
            text:'Find the Voyager encounters and compare the gaps between them. Zoom out in the overview to see how long a single mission can last.'}
    ],
    monet: [
        {id:'coast', title:'From Le Havre to the Salon', range:['1838-01-01','1874-12-31'],
            text:'Open Camille, then look at the terrace at Sainte-Adresse. How does Monet lead your eye through a portrait and out to sea?'},
        {id:'river', title:'Along the Seine', range:['1869-01-01','1884-01-01'],
            text:'Follow Camille and Jean to Argenteuil. Compare the breeze in Woman with a Parasol with the steam at Gare Saint-Lazare.'},
        {id:'garden', title:'The garden at Giverny', range:['1878-01-01','1928-01-01'],
            text:'Open a painting to see it in detail. Follow the gardens from Vétheuil to Giverny, then watch the bridge disappear from the Water Lilies.'},
        {id:'light', title:'One subject, changing light', range:['1889-01-01','1910-01-01'],
            text:'Look for the edges of a wheat stack, a cathedral and a palace. Where does reflected light start to dissolve a solid shape?'},
        {id:'lilies', title:'A pond without a horizon', range:['1896-01-01','1928-01-01'],
            text:'Compare the arch of the Japanese footbridge with the late Water Lilies. Where would you stand to see only water and reflected sky?'}
    ],
    ephemeris: [
        {id:'passes',title:'When is a satellite visible?',range:['2020-04-21','2020-04-25'],group:'satellite',
            text:'Read across a satellite row to find successive visibility windows. Compare adjacent rows to spot times when two windows overlap.'},
        {id:'repeat',title:'A single satellite',range:['2020-04-21','2020-05-06'],filter:'expr: satellite = "IS-21"',view:'split',
            text:'Compare the start times for IS-21 across several days. Select a row to check its duration on the timeline.'}
    ],
    religions: [
        {id:'centuries',title:'Across the calendar boundary',range:['-000250-01-01','0300-01-01'],
            text:'Follow the bands from BCE to CE. Compare a long period with a single dated entry and notice which other periods overlap it.'},
        {id:'parallel',title:'Parallel histories',range:['1240-01-01','1560-01-01'],view:'split',
            ...namedRecords(['Period of the Rishonim', 'Moses de Leon of Spain',
                "Rabbi Jacob ben Asher writes Arba'ah Turim", 'Summa Theologiae', 'Divine Comedy',
                'Western Schism', 'Council of Siena', 'Gutenberg Bible', 'Sistine Chapel']),
            text:'Compare the two bands of Jewish and Christian history. Find the Gutenberg Bible in the table. Where does it fall within the period of the Rishonim?'}
    ],
    'default-dataset': [
        {id:'overlap',title:'Find the overlap',range:['2026-09-12T08:00:00Z','2026-09-12T17:00:00Z'],
            text:'Compare the ground station and telemetry sessions in this fictional schedule. Zoom in to see which individual activities run at the same time.'},
        {id:'verify',title:'Follow a recurring task',range:['2026-09-09','2026-09-16'],search:'verification',view:'split',
            text:'Compare verification times across a week. Use the table to select an entry and the overview to return to the full schedule.'}
    ]
};

export function chapterURL(demo, chapter) {
    const query = new URLSearchParams({demo});
    if (chapter) query.set('story', chapter.id);
    return 'demos.html?' + query;
}
