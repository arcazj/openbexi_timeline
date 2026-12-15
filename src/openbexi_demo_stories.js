// Public, authored chapters. Dates on numeric axes use the model's units.
// A chapter selects existing records without changing the source or its count.
const fossils = 'https://www.nps.gov/subjects/fossils/';
function namedRecords(names) {
    return {names, filter: 'expr: title IN (' + names.map(name => JSON.stringify(name)).join(', ') + ')'};
}

function exhibit(id, title, range, names, text, source, museum = false) {
    return {id, title, range, text, source: fossils + source + '.htm', museum, ...namedRecords(names)};
}

export const stories = {
    dinausaurs: [
        exhibit('museum', 'A walk through time', [212, 47],
            ['Dilophosaurus', 'Stegosaurus', 'Giganotosaurus', 'Tyrannosaurus'],
            'Travel from Dilophosaurus to Tyrannosaurus. Select a model to inspect it, or switch to Scientific to read the fossil ranges. Model sizes are illustrative.', 'dinosaurs', true),
        exhibit('origins', 'One supercontinent', [237, 198],
            ['Eoraptor', 'Herrerasaurus', 'Coelophysis', 'Plateosaurus', 'Riojasaurus'],
            'The earliest dinosaurs lived on Pangaea. Read from older to younger. Which of these Triassic fossils appear as points, and which span a range?', 'triassic-dinosaurs'),
        exhibit('continents', 'A world pulling apart', [235, 135],
            ['Coelophysis', 'Plateosaurus', 'Dilophosaurus', 'Brachiosaurus', 'Diplodocus'],
            'As Pangaea split, the land available to dinosaurs changed. Follow the succession from Coelophysis to Diplodocus across the Triassic and Jurassic.', 'dinosaurs'),
        exhibit('giants', 'The age of giants', [161, 135],
            ['Apatosaurus', 'Brachiosaurus', 'Diplodocus', 'Stegosaurus', 'Allosaurus'],
            'Which dinosaurs shared the Jurassic? Compare the long necks of three sauropods with the plates of Stegosaurus. Model sizes are illustrative.', 'jurassic-dinosaurs', true),
        exhibit('predators', 'Could they have met?', [162, 60],
            ['Allosaurus', 'Stegosaurus', 'Triceratops', 'Tyrannosaurus'],
            'Stegosaurus and Tyrannosaurus lived millions of years apart. Which predator overlaps Stegosaurus? Overlap in time alone cannot prove an encounter.', 'jurassic-dinosaurs', true),
        exhibit('flight', 'The origins of flight', [165, 75],
            ['Archaeopteryx', 'Compsognathus', 'Deinonychus', 'Velociraptor', 'Oviraptor'],
            'Birds evolved among theropod dinosaurs. Find Archaeopteryx in the Jurassic, then compare its age with Velociraptor. Each range shows when a genus lived.', 'major-groups-of-dinosaurs'),
        exhibit('extinction', 'The last days', [88, 60],
            ['Velociraptor', 'Parasaurolophus', 'Ankylosaurus', 'Triceratops', 'Tyrannosaurus'],
            'An asteroid struck about 66 million years ago. Which ranges reach the end of the Cretaceous? This historical atlas rounds some endpoints to 65 Ma.', 'extinction-events'),
        exhibit('survivors', 'Which dinosaurs survived?', [165, 60],
            ['Archaeopteryx', 'Deinonychus', 'Velociraptor', 'Tyrannosaurus'],
            'Some birds survived the extinction. Trace back to the early bird Archaeopteryx. A fossil range ending here does not mean every related lineage disappeared.', 'extinction-events'),
        exhibit('discovery', 'From quarry to museum', [163, 135],
            ['Diplodocus', 'Stegosaurus', 'Allosaurus', 'Apatosaurus'],
            'In 1899 an expedition found a Diplodocus skeleton in Wyoming. Select Diplodocus and read its fossil age on the axis. Which other genera lived at the same time?', 'famous-dinosaurs', true)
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
        {id:'river',title:'Along the Seine',range:['1865-01-01','1882-01-01'],
            text:'Find Argenteuil and follow the paintings made during Monet’s time there. Compare the calendar with the age scale above the records.'},
        {id:'garden',title:'The garden at Giverny',range:['1878-01-01','1928-01-01'],
            text:'Start with the move to Giverny. Trace the garden and water lily entries across the later decades of Monet’s life.'}
    ],
    ephemeris: [
        {id:'passes',title:'When is a satellite visible?',range:['2020-04-21','2020-04-25'],group:'satellite',
            text:'Read across a satellite row to find successive visibility windows. Compare adjacent rows to spot times when two windows overlap.'},
        {id:'repeat',title:'A single satellite',range:['2020-04-21','2020-05-06'],filter:'expr: satellite = "IS-21"',view:'split',
            text:'Compare the start times for IS-21 across several days. Select a row to check its duration on the timeline.'}
    ],
    jfk: [
        {id:'arrival',title:'Arrival in Dallas',range:['1963-11-22T16:45:00Z','1963-11-22T18:30:00Z'],
            text:'Follow the arrival and motorcade entries minute by minute. The archive mixes reported observations and later accounts. Check the description before drawing conclusions.'},
        {id:'afternoon',title:'One afternoon',range:['1963-11-22T18:00:00Z','1963-11-23T01:00:00Z'],view:'split',
            ...namedRecords(['JFK arrives at Parkland Hospital', 'Johnson sworn in aboard Air Force One',
                'Air Force One airborne', 'Air Force One arrives at Washington DC']),
            text:'The timeline uses Dallas time (UTC−6). Compare the two entries for the departure and arrival of Air Force One. How long did the flight take?'}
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
