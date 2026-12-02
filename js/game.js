// game.js — Game view inside Room.html: UC5 Hit Golf Ball, UC6 Next Hole,
// UC7 Finish Course, UC9 Leave Game.
// Loaded after api.js, courses.js, physics.js and room.js, and uses:
//   socket, room, username, roomView, leaveRoom()  (room.js)
//   holesFor(), SHOW_FAIRWAY, MASK_*                (courses.js, holeData.js)
//   launchVelocity(), simulateShot(), BALL_RADIUS   (physics.js)
//
// Sprint III changes:
//   - ASYNC play: no turns. Anyone whose ball isn't in the hole can shoot at
//     any time, so every "turn" reference is gone.
//   - Drag to shoot: pull back from anywhere on the board and let go. The
//     arrow shows the direction, and its length shows the power.
//   - The shot animation is rebuilt from the server's data (the old code
//     waited for `data.path`, which the server never sends).
//   - UC6 (use case doc v1.3): when every ball is in, the board stops and
//     the HOST clicks "Next Hole" to move everyone on. The last hole goes
//     straight to the results instead (UC7: the System is the actor there).
//   - A top-3 results list (UC7).

const gameView     = document.getElementById("game-view");
const holeLabel    = document.getElementById("hole-label");
const holedLabel   = document.getElementById("holed-label");
const scoreHead    = document.getElementById("score-head");
const scoreBody    = document.getElementById("score-body");
const gameStatusEl = document.getElementById("game-status");
const gameLeaveBtn = document.getElementById("game-leave-button");
const board        = document.getElementById("course-board");
const ctx          = board.getContext("2d");
const shotHint     = document.getElementById("shot-hint");
const results      = document.getElementById("game-results");
const winnerLabel  = document.getElementById("winner-label");
const podiumEl     = document.getElementById("podium");
const nextHoleBtn  = document.getElementById("next-hole-button");

const MAX_DRAG_PX   = 150;   // dragging this far (canvas px) = 100% power
const MIN_POWER     = 3;     // a shorter drag counts as a click, not a shot
const FINISH_PAUSE_MS = 2500; // UC7: show the last hole complete, then results
const FRAME_MS      = 1000 / 60;

let inGame = false;
let courseFinished = false;
let holes = [];              // this course's holes (courses.js)
let currentHole = 1;         // 1-based, for display
const holeScores = {};       // username -> strokes for each FINISHED hole

let moving = {};             // username -> { path, startTime } while animating
let animationFrame;          // id of the running animation loop
let myShotPending = false;   // sent a shot, waiting for the server's reply
let holePaused = false;      // UC6: everyone is in, showing "Hole complete"
let frozenRoom = null;       // the board as it was when the hole ended
let nextHoleRequested = false; // UC6: host clicked Next Hole, waiting for the server
let aim = null;              // { start, current } in canvas px while dragging

const holeImages = {};       // image path -> Image (loaded once)

// Called by room.js when the server sends "game.started" (UC2 step 2.3).
function showGameView() {
    inGame = true;
    courseFinished = false;
    holePaused = false;
    frozenRoom = null;
    nextHoleRequested = false;
    myShotPending = false;
    moving = {};
    aim = null;

    holes = holesFor(room.course.id);   // UC2: the chosen course's holes
    holes.forEach(h => loadImage(h.image));
    currentHole = 1;
    Object.keys(room.users).forEach(name => (holeScores[name] = []));

    roomView.hidden = true;
    gameView.hidden = false;
    board.hidden = false;
    shotHint.hidden = false;
    results.hidden = true;
    gameLeaveBtn.textContent = "Leave";
    renderGame();
    draw();
}

// ---------- server -> page ----------

// UC5: someone hit their ball. Work out who from the stroke counts, then
// replay their shot from where their ball was.
socket.on(RECEIVE.BALL_MOVED, data => {
    if (!inGame || courseFinished) return;
    const before = room;
    room = data;
    shooters(before, data).forEach(name =>
        startAnimation(name, replayShot(before.users[name], data.users[name]))
    );
    renderGame();
});

// UC6: the last ball went in. The server has ALREADY reset everyone to the
// next hole, so animate that last shot on the old board, pause, then move on.
socket.on(RECEIVE.NEXT_MAP, data => {
    // Ignore a repeat while already paused: two last putts landing at the
    // same moment can make the server send "map.next" twice, which would
    // save the hole's score twice.
    if (!inGame || courseFinished || holePaused) return;
    const before = room;
    room = data;

    // The finished hole's score = total strokes minus earlier holes, because
    // the server has already set current_map_strokes back to 0.
    Object.entries(data.users).forEach(([name, user]) => {
        const scores = (holeScores[name] ||= []);
        const earlier = scores.reduce((sum, s) => sum + s, 0);
        scores.push(user.total_strokes - earlier);
    });

    holePaused = true;
    frozenRoom = structuredClone(before);
    shooters(before, data).forEach(name => {
        // The server also cleared this shot's velocity, so the exact path
        // can't be replayed. Roll the ball straight into the cup instead.
        const start = ballPosition(before.users[name]);
        startAnimation(name, straightPath(start, hole().cup), () => {
            frozenRoom.users[name].in_hole = true;
        });
    });
    showGameStatus(`Hole ${currentHole} complete!`);
    renderGame();
    if (currentHole >= holes.length) {
        // UC7: the final hole is done, so the System shows the results.
        whenStill(() => setTimeout(finishCourse, FINISH_PAUSE_MS));
    } else {
        // UC6 step 1: wait for the host's Next Hole click.
        whenStill(renderGame);
    }
});

// UC6 step 1: the host clicks Next Hole.
//
// The backend has no "next hole" event yet (map.next is commented out in
// galaxygolf-be internal/ws/router.go), so the click has to reach the other
// players another way. The host re-sends the course the room already has:
// the server accepts it from the host only, changes nothing, and broadcasts
// "course.changed" to everyone, which is the signal to move on. Once Gino
// adds a real event, only requestNextHole() and the listener below change.
nextHoleBtn.addEventListener("click", () => {
    if (!isHost || !holePaused || courseFinished) return;
    nextHoleRequested = true; // one click = one hole
    renderGame();
    requestNextHole();
});

function requestNextHole() {
    socket.send(SEND.COURSE_CHANGE, { course: room.course.id });
}

// UC6 step 2: every player (host included) moves to the next hole.
socket.on(RECEIVE.COURSE_CHANGED, data => {
    if (!inGame || courseFinished || !holePaused) return;
    room = data;
    whenStill(nextHoleOrFinish);
});

// UC9: another player left the game. Drop them from the board and scorecard.
socket.on(RECEIVE.USER_LEFT, data => {
    if (!inGame) return; // room.js handles this before the game starts
    room = data;
    Object.keys(moving).forEach(name => {
        if (!(name in room.users)) delete moving[name];
    });
    renderGame();
    draw();
});

// While in the game, errors go to the game's status line (the room's
// status line is hidden).
socket.on(RECEIVE.ERROR, text => {
    if (!inGame) return;
    myShotPending = false;
    showGameStatus(text, true);
});
socket.on(RECEIVE.CLOSED, () =>
    inGame && !courseFinished && !leaving &&
    showGameStatus("Lost connection to the server.", true)
);

// ---------- page -> server ----------

gameLeaveBtn.addEventListener("click", leaveRoom); // UC9 Leave Game

// UC5 Hit Golf Ball, by dragging. Pointer events cover mouse, touch and pen.
board.addEventListener("pointerdown", e => {
    if (!canShoot()) return;
    board.setPointerCapture(e.pointerId); // keep tracking outside the canvas
    const p = toCanvas(e);
    aim = { start: p, current: p };
});

board.addEventListener("pointermove", e => {
    if (!aim) return;
    aim.current = toCanvas(e);
    draw();
});

board.addEventListener("pointerup", () => {
    if (!aim) return;
    const shot = aimToShot(aim);
    aim = null;
    if (shot.power < MIN_POWER || !canShoot()) { draw(); return; }
    shoot(shot.angle, shot.power);
});

board.addEventListener("pointercancel", () => { aim = null; draw(); });

function shoot(angleDeg, power) {
    const start = ballPosition(room.users[username]);
    const launch = launchVelocity(angleDeg, power);
    const result = simulateShot(start, launch, hole());

    myShotPending = true;
    // velocity_x / velocity_y carry the START velocity, so every browser can
    // replay the same path. The position is where the ball stops.
    socket.send(SEND.BALL_UPDATE, {
        position_x: result.final.x,
        position_y: result.final.y,
        velocity_x: launch.vx,
        velocity_y: launch.vy,
        in_hole:    result.inHole,
    });
    draw();
}

function canShoot() {
    const me = room && room.users[username];
    return inGame && !courseFinished && !holePaused && !myShotPending &&
        me && !me.in_hole && !moving[username];
}

// Drag vector -> angle (math convention) and power (0-100).
// Pull back like a slingshot: the ball goes the OPPOSITE way to the drag.
function aimToShot({ start, current }) {
    const dx = start.x - current.x;
    const dy = start.y - current.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    const power = Math.min(length / MAX_DRAG_PX, 1) * 100;
    // atan2 with -dy because the canvas y axis points down: 90° = up.
    let angle = Math.atan2(-dy, dx) * 180 / Math.PI;
    if (angle < 0) angle += 360;
    return { angle, power };
}

// Mouse position (CSS pixels) -> canvas pixels; the canvas may be scaled.
function toCanvas(e) {
    const r = board.getBoundingClientRect();
    return {
        x: (e.clientX - r.left) * (board.width / r.width),
        y: (e.clientY - r.top) * (board.height / r.height),
    };
}

// ---------- replaying shots ----------

function hole() {
    return holes[currentHole - 1];
}

// Where a player's ball sits. The server starts every ball at (0, 0), so a
// ball that hasn't been hit on this hole yet is on the tee.
function ballPosition(user) {
    if (!user || user.current_map_strokes === 0) return { ...hole().tee };
    return { x: user.next_position_x, y: user.next_position_y };
}

// Players whose total strokes went up between two room snapshots.
function shooters(before, after) {
    return Object.keys(after.users).filter(name =>
        before.users[name] &&
        after.users[name].total_strokes > before.users[name].total_strokes
    );
}

// Rebuild a shot's path from where the ball was and its start velocity.
function replayShot(userBefore, userAfter) {
    const start = ballPosition(userBefore);
    const sim = simulateShot(
        start, { vx: userAfter.velocity_x, vy: userAfter.velocity_y }, hole());
    // The server's position is the official one: always end the path there.
    sim.path.push({ x: userAfter.next_position_x, y: userAfter.next_position_y });
    return sim.path;
}

// Fallback path for the final shot of a hole: ease into the cup.
function straightPath(from, to) {
    const frames = 40, path = [];
    for (let i = 0; i <= frames; i++) {
        const t = 1 - (1 - i / frames) ** 2;  // fast, then slowing down
        path.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    }
    return path;
}

// ---------- animation ----------

// Several balls can move at once now that play is async, so one loop
// animates every moving ball, one path point per frame.
//
// The animation is only for looks: the game must never WAIT on it. Each ball
// also has a timer that marks it finished when its path should be over,
// because browsers pause requestAnimationFrame in a tab that isn't showing
// (two players in two tabs of one window!). Without the timer, the hidden
// tab's balls stayed "moving" forever: that player couldn't shoot, and
// Next Hole never moved them on.
function startAnimation(name, path, onDone) {
    if (name === username) myShotPending = false;
    if (moving[name]) clearTimeout(moving[name].timer);   // a newer shot replaces it
    const m = { path, startTime: performance.now(), onDone };
    m.timer = setTimeout(() => finishMove(name, m), (path.length - 1) * FRAME_MS + 50);
    moving[name] = m;
    if (animationFrame === undefined) animationFrame = requestAnimationFrame(tick);
}

// A ball has stopped. Once NO ball is moving, run whatever was waiting
// (UC6 Next Hole, UC7 results) and let the player shoot again.
function finishMove(name, m) {
    if (moving[name] !== m) return;      // already finished, or replaced
    clearTimeout(m.timer);
    delete moving[name];
    if (m.onDone) m.onDone();
    if (Object.keys(moving).length === 0) {
        stillCallbacks.splice(0).forEach(cb => cb());
        renderGame();   // re-enable shooting, update the hint
        draw();
    }
}

function tick(time) {
    Object.entries(moving).forEach(([name, m]) => {
        if (frameIndex(m, time) >= m.path.length - 1) finishMove(name, m);
    });
    try {
        draw(time);
    } catch (err) {
        // A drawing error must never stop the loop (that froze the game).
        console.error(err);
    }
    animationFrame = Object.keys(moving).length > 0
        ? requestAnimationFrame(tick)
        : undefined;
}

// Which point of a moving ball's path to show at `time`.
// Clamped to the path on BOTH ends. requestAnimationFrame passes the time the
// frame STARTED, which can be a little earlier than the performance.now()
// recorded when the shot arrived. Unclamped, that gave index -1, path[-1] is
// undefined, drawing it threw an error, and the animation loop died: the ball
// vanished and its player could never shoot again (Sprint III test bug).
function frameIndex(m, time) {
    const i = Math.floor((time - m.startTime) / FRAME_MS);
    return Math.max(0, Math.min(i, m.path.length - 1));
}

// Run `cb` once no ball is moving.
const stillCallbacks = [];
function whenStill(cb) {
    if (Object.keys(moving).length === 0) cb();
    else stillCallbacks.push(cb);
}

// ---------- UC6 / UC7 ----------

function nextHoleOrFinish() {
    if (courseFinished) return;
    holePaused = false;
    frozenRoom = null;
    nextHoleRequested = false;
    if (currentHole >= holes.length) {
        finishCourse();
        return;
    }
    currentHole += 1;
    showGameStatus("");
    renderGame();
    draw();
}

// UC7: rank everyone by total strokes (fewest wins). Players who tie share a
// place (1, 1, 3), and the list shows everyone in the top 3 places.
function finishCourse() {
    courseFinished = true;
    const ranked = Object.entries(room.users)
        .map(([name, user]) => ({ name, total: user.total_strokes }))
        .sort((a, b) => a.total - b.total || a.name.localeCompare(b.name));
    ranked.forEach(p => {
        p.place = 1 + ranked.filter(o => o.total < p.total).length;
    });

    const winners = ranked.filter(p => p.place === 1).map(p => p.name);
    const names = new Intl.ListFormat("en").format(winners);
    winnerLabel.textContent = winners.length === 1 ? `Winner: ${names}` : `Tie: ${names}`;

    podiumEl.innerHTML = "";
    ranked.filter(p => p.place <= 3).forEach(p => {
        const li = document.createElement("li");
        const you = p.name === username ? " (you)" : "";
        li.textContent = `${ordinal(p.place)}: ${p.name}${you}, ${p.total} strokes`;
        podiumEl.appendChild(li);
    });

    board.hidden = true;
    shotHint.hidden = true;
    results.hidden = false;
    gameLeaveBtn.textContent = "Main Menu";
    showGameStatus("");
    renderGame();
}

function ordinal(n) {
    return n + ({ 1: "st", 2: "nd", 3: "rd" }[n] || "th");
}

// ---------- drawing ----------

function renderGame() {
    const shownHoles = courseFinished ? holes.length : currentHole;
    holeLabel.textContent = `${shownHoles} of ${holes.length}`;

    const users = Object.values(room.users);
    const holed = users.filter(u => u.in_hole).length;
    holedLabel.textContent = holePaused ? `${users.length} / ${users.length}` : `${holed} / ${users.length}`;

    // Header: Player | Hole 1 ... | Total
    scoreHead.innerHTML = "";
    const headers = ["Player"];
    for (let h = 1; h <= shownHoles; h++) headers.push(`Hole ${h}`);
    headers.push("Total");
    headers.forEach(text => {
        const th = document.createElement("th");
        th.textContent = text;
        scoreHead.appendChild(th);
    });

    // Finished holes come from holeScores; during play, add the live count.
    scoreBody.innerHTML = "";
    Object.keys(room.users).sort().forEach(name => {
        const user = room.users[name];
        const cells = [name === username ? `${name} (you)` : name, ...(holeScores[name] || [])];
        if (!courseFinished && !holePaused) cells.push(user.current_map_strokes);

        const tr = document.createElement("tr");
        cells.forEach(value => {
            const td = document.createElement("td");
            td.textContent = value;
            tr.appendChild(td);
        });
        const total = document.createElement("td");
        total.className = "total-score";
        total.textContent = user.total_strokes;
        tr.appendChild(total);
        scoreBody.appendChild(tr);
    });

    // Tell the player what they can do right now.
    const me = room.users[username];

    // UC6: the host gets the Next Hole button once the hole is done and the
    // last shot has stopped rolling. The final hole has no button (UC7).
    const lastHole = currentHole >= holes.length;
    const holeDone = holePaused && !courseFinished && !lastHole;
    const stopped = Object.keys(moving).length === 0;
    nextHoleBtn.hidden = !(isHost && holeDone);
    nextHoleBtn.disabled = !stopped || nextHoleRequested;

    if (holeDone && stopped) {
        shotHint.textContent = isHost
            ? "Everyone is in. Click Next Hole when you're ready."
            : "Everyone is in. Waiting for the host to start the next hole.";
    } else if (courseFinished || holePaused) shotHint.textContent = "";
    else if (me && me.in_hole) shotHint.textContent = "Your ball is in! Waiting for the other players.";
    else if (myShotPending || moving[username]) shotHint.textContent = "";
    else shotHint.textContent = "Drag back anywhere on the course and let go to shoot.";
}

function draw(time = performance.now()) {
    const h = hole();
    if (!h) return;
    const shown = holePaused && frozenRoom ? frozenRoom : room;

    // 1. The hole: Connor's picture, which already shows the fairway, walls
    //    and cup. If it can't load, draw a plain board with the cup instead.
    const img = holeImages[h.image];
    const pictureReady = img && img.complete && img.naturalWidth > 0;
    if (pictureReady) {
        ctx.drawImage(img, 0, 0, board.width, board.height);
    } else {
        ctx.fillStyle = "#245c37";
        ctx.fillRect(0, 0, board.width, board.height);
        drawCircle(h.cup.x, h.cup.y, h.cup.radius, "#102418");
    }
    if (SHOW_FAIRWAY || !pictureReady) drawOffFairway(h);

    // 2. Balls that are standing still.
    Object.entries(shown.users).forEach(([name, user]) => {
        if (moving[name] || user.in_hole) return;
        drawBall(name, ballPosition(user));
    });

    // 3. Balls that are moving: the point for this frame of their path.
    Object.entries(moving).forEach(([name, m]) => {
        drawBall(name, m.path[frameIndex(m, time)]);
    });

    // 4. The aiming arrow while dragging.
    if (aim) drawAim(ballPosition(room.users[username]), aimToShot(aim));
}

function drawBall(name, p) {
    const mine = name === username;
    drawCircle(p.x, p.y, BALL_RADIUS, mine ? "#ffffff" : "#ffd166");
    if (mine) {
        ctx.strokeStyle = "#000";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, BALL_RADIUS, 0, Math.PI * 2);
        ctx.stroke();
    }
    ctx.fillStyle = "#fff";
    ctx.font = "11px Arial";
    ctx.textAlign = "center";
    ctx.fillText(mine ? "you" : name, p.x, p.y - BALL_RADIUS - 4);
}

// Arrow from the ball in the shot direction; longer = more power.
function drawAim(from, { angle, power }) {
    const a = angle * Math.PI / 180;
    const length = 20 + power * 1.2;
    const to = { x: from.x + Math.cos(a) * length, y: from.y - Math.sin(a) * length };
    const color = power < MIN_POWER ? "#bbbbbb" : "#ffeb3b";

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();

    // Arrowhead
    const head = 10;
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(a - 0.4), to.y + head * Math.sin(a - 0.4));
    ctx.lineTo(to.x - head * Math.cos(a + 0.4), to.y + head * Math.sin(a + 0.4));
    ctx.closePath();
    ctx.fill();

    // Angle and power as numbers, next to the arrow
    ctx.font = "bold 13px Arial";
    ctx.textAlign = "left";
    ctx.fillText(`${Math.round(angle) % 360}°  ${Math.round(power)}%`, to.x + 8, to.y - 8);
}

// Tint every cell of the board that is off the fairway (for checking the
// fairway map against the picture, or as the walls when there's no picture).
function drawOffFairway(h) {
    ctx.fillStyle = "rgba(255, 0, 255, 0.35)";
    for (let row = 0; row < MASK_ROWS; row++) {
        for (let col = 0; col < MASK_COLS; col++) {
            if (h.fairway[row * MASK_COLS + col] === 0) {
                ctx.fillRect(col * MASK_CELL, row * MASK_CELL, MASK_CELL, MASK_CELL);
            }
        }
    }
}

function drawCircle(x, y, radius, color) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
}

function loadImage(src) {
    if (!src || holeImages[src]) return;
    const img = new Image();
    img.onload = () => inGame && draw();
    img.src = src;
    holeImages[src] = img;
}

function showGameStatus(text, isError = false) {
    gameStatusEl.textContent = text;
    gameStatusEl.classList.toggle("error", isError);
}