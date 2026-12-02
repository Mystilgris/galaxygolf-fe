// courses.js — which of Connor's holes make up each course (UC2).
//
// Each course is a list of hole images. Everything else about a hole (its
// tee, its cup, and the fairway the ball may roll on) is measured from the
// image by tools/make_hole_data.py and stored in holeData.js.
//
// To change a hole: replace its image, then run
//     python tools/make_hole_data.py
// To add or reorder holes: edit the lists below.
//
// The course ids match the buttons in Room.html (data-course="course1").

// Set to true to tint everything outside the fairway, to check that the
// fairway map lines up with the picture.
const SHOW_FAIRWAY = false;

const COURSES = {
    course1: ["images/1.png", "images/2.png", "images/3.png"],
    course2: ["images/4.png", "images/5.png", "images/6.png"],
    course3: ["images/7.png", "images/8.png", "images/9.png"],
};

// The holes for a course: [{ image, tee, cup, fairway }, ...]
function holesFor(courseId) {
    const images = COURSES[courseId] || COURSES.course1;
    return images.map(loadHole);
}

// Decode each hole once and reuse it.
const loadedHoles = {};
function loadHole(image) {
    if (!loadedHoles[image]) {
        const data = HOLE_DATA[image];
        loadedHoles[image] = {
            image,
            tee: data.tee,
            cup: data.cup,
            fairway: decodeMask(data.mask),
        };
    }
    return loadedHoles[image];
}

// The fairway map is stored as run lengths: how many cells are off the
// fairway, then how many are on it, then off, on... (numbers in base 36).
// This turns it back into one entry per cell: 1 = fairway, 0 = out.
function decodeMask(text) {
    const cells = new Uint8Array(MASK_COLS * MASK_ROWS);
    let index = 0;
    let onFairway = false;
    text.split(",").forEach(run => {
        const length = parseInt(run, 36);
        if (onFairway) cells.fill(1, index, index + length);
        index += length;
        onFairway = !onFairway;
    });
    return cells;
}