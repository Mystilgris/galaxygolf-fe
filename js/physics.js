const BOARD_W = 450;            // same 3:4 shape as Connor's hole images
const BOARD_H = 600;
const BALL_RADIUS = 5;

// Is the point (x, y) on the fairway? Anything off the board is not.
function onFairway(x, y, hole) {
    const col = Math.floor(x / MASK_CELL);
    const row = Math.floor(y / MASK_CELL);
    if (col < 0 || row < 0 || col >= MASK_COLS || row >= MASK_ROWS) return false;
    return hole.fairway[row * MASK_COLS + col] === 1;
}
//the ball is a circle, check 8 points around the edge
const EDGE_DIAGONAL = BALL_RADIUS * 0.7071;
const BALL_EDGE = [
    [BALL_RADIUS, 0], [-BALL_RADIUS, 0], [0, BALL_RADIUS], [0, -BALL_RADIUS],
    [EDGE_DIAGONAL, EDGE_DIAGONAL], [EDGE_DIAGONAL, -EDGE_DIAGONAL],
    [-EDGE_DIAGONAL, EDGE_DIAGONAL], [-EDGE_DIAGONAL, -EDGE_DIAGONAL],
];

//function to check if the ball is on the fairway, using the edge points 
//reference: https://en.wikipedia.org/wiki/Specular_reflection#Vector_formulation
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