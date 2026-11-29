// physics.js — golf ball movement (UC5 Hit Golf Ball).
//
// WHY every browser runs the same simulation:
//   The shooter sends their ball's START velocity to the server, and the
//   server sends it to everyone in "ball.moved". Every browser then replays
//   the shot with this same code, from the same start point, so every player
//   watches the same path, and the ball ends where the shooter's browser said.
//
// Deterministic on purpose: the loop only uses + - * /, Math.floor and
// comparisons (no Math.hypot, sqrt or sin/cos), which give the exact same
// result in every browser.
//
// Angles use the normal math convention (Sprint III bug report):
//   0° = right, 90° = up, 180° = left, 270° = down.
// The canvas's y axis points DOWN, so "up" means a NEGATIVE y velocity.

const BOARD_W = 450;            // same 3:4 shape as Connor's hole images
const BOARD_H = 600;
const BALL_RADIUS = 5;
const FRICTION = 0.97;          // speed kept each frame
const STOP_SPEED = 0.05;        // slower than this = stopped
const SPEED_PER_POWER = 0.2;    // power 100 -> 20 pixels per frame
const MAX_FRAMES = 600;         // safety limit (~10 s at 60 fps)
// Each frame is split into small moves so a fast ball can't jump past the
// cup or through a wall: 20 px per frame / 8 = 2.5 px per move, which is
// smaller than the cup's radius (9 px) and the fairway map's cells (3 px).
const SUBSTEPS = 8;

// Angle in degrees (math convention) and power 0-100 -> start velocity.
function launchVelocity(angleDeg, power) {
    const a = angleDeg * Math.PI / 180;
    const speed = power * SPEED_PER_POWER;
    return {
        vx: Math.cos(a) * speed,
        vy: -Math.sin(a) * speed,   // minus: canvas y grows downward
    };
}

// Simulate one shot on `hole` (from courses.js).
// Returns the point for every frame (for the animation), where the ball
// stops, and whether it dropped into the cup.
function simulateShot(start, velocity, hole) {
    let x = start.x, y = start.y;
    let vx = velocity.vx, vy = velocity.vy;
    const cup = hole.cup;
    const path = [{ x, y }];

    for (let frame = 0; frame < MAX_FRAMES; frame++) {
        if (vx * vx + vy * vy < STOP_SPEED * STOP_SPEED) break;

        for (let s = 0; s < SUBSTEPS; s++) {
            const nextX = x + vx / SUBSTEPS;
            const nextY = y + vy / SUBSTEPS;
            const wall = wallDirection(nextX, nextY, hole);
            // Bounce if this move runs into a wall; otherwise make the move
            // (including when touching a wall but already moving away).
            if (!(wall && bounce(wall))) {
                x = nextX;
                y = nextY;
            }

            // In the cup at ANY speed. (Sprint III bug: a hard shot used to
            // skip over the hole.)
            const dx = x - cup.x, dy = y - cup.y;
            if (dx * dx + dy * dy <= cup.radius * cup.radius) {
                path.push({ x: cup.x, y: cup.y });
                return { path, final: { x: cup.x, y: cup.y }, inHole: true };
            }
        }

        vx *= FRICTION;
        vy *= FRICTION;
        path.push({ x, y });
    }
    return { path, final: { x, y }, inHole: false };

    // Reflect the velocity off the wall, like a mirror: the part of the
    // velocity going INTO the wall is reversed, the part along it is kept.
    // That works for walls at any angle, so diagonal walls give real bank
    // shots instead of sending the ball straight back.
    //   v' = v - 2 (v · n) / (n · n) * n      (no square root needed)
    // Reference: https://en.wikipedia.org/wiki/Specular_reflection#Vector_formulation
    // Returns true if the ball bounced, false if it was moving away anyway.
    function bounce(n) {
        const into = vx * n.x + vy * n.y;
        const size = n.x * n.x + n.y * n.y;
        if (size === 0) {          // squeezed from both sides: just go back
            vx = -vx;
            vy = -vy;
            return true;
        }
        if (into >= 0) return false;
        vx -= 2 * into / size * n.x;
        vy -= 2 * into / size * n.y;
        return true;
    }
}

// Points around the edge of the ball. If any of them is off the fairway,
// the ball is touching a wall. (0.7071 = the diagonal directions.)
const EDGE_DIAGONAL = BALL_RADIUS * 0.7071;
const BALL_EDGE = [
    [BALL_RADIUS, 0], [-BALL_RADIUS, 0], [0, BALL_RADIUS], [0, -BALL_RADIUS],
    [EDGE_DIAGONAL, EDGE_DIAGONAL], [EDGE_DIAGONAL, -EDGE_DIAGONAL],
    [-EDGE_DIAGONAL, EDGE_DIAGONAL], [-EDGE_DIAGONAL, -EDGE_DIAGONAL],
];

// Is a ball centred at (x, y) touching the edge of the fairway?
// The fairway map comes from Connor's picture (see courses.js), so the
// walls follow its real shape: diagonals, curves and the ring in hole 9.
function hitsWall(x, y, hole) {
    return wallDirection(x, y, hole) !== null;
}

// If the ball touches a wall, return the direction pointing AWAY from the
// wall (back onto the fairway); otherwise null. It's found by adding up the
// edge points that are off the fairway and pointing the other way, so a
// 45-degree wall gives a 45-degree direction.
function wallDirection(x, y, hole) {
    let nx = 0, ny = 0, touching = false;
    for (const [dx, dy] of BALL_EDGE) {
        if (!onFairway(x + dx, y + dy, hole)) {
            nx -= dx;
            ny -= dy;
            touching = true;
        }
    }
    return touching ? { x: nx, y: ny } : null;
}

// Is the point (x, y) on the fairway? Anything off the board is not.
function onFairway(x, y, hole) {
    const col = Math.floor(x / MASK_CELL);
    const row = Math.floor(y / MASK_CELL);
    if (col < 0 || row < 0 || col >= MASK_COLS || row >= MASK_ROWS) return false;
    return hole.fairway[row * MASK_COLS + col] === 1;
}