/**
 * test-go.js
 * Automated test runner for ZenGo.
 * Validates Go game state mechanics, captures, suicide rules, superko, and MCTS brain logic.
 */

const fs = require('fs');
const path = require('path');

// 1. Mock global browser context for Node execution of go-worker.js
global.importScripts = function(scriptName) {
    // Simply require the file locally
    const filePath = path.join(__dirname, scriptName);
    const content = fs.readFileSync(filePath, 'utf8');
    eval(content); // Evaluates code in global scope
};

// Load go-engine.js and go-worker.js
const { GoGame, EMPTY, BLACK, WHITE } = require('./go-engine.js');
global.GoGame = GoGame;
global.EMPTY = EMPTY;
global.BLACK = BLACK;
global.WHITE = WHITE;

// Load the worker logic by evaluating it with global.self mocked
global.self = {
    postMessage: () => {},
    onmessage: null
};
global.importScripts('go-worker.js');

// Helper to assert conditions
function assert(condition, message) {
    if (!condition) {
        throw new Error("Assertion Failed: " + message);
    }
}

// Helper to print a sub-grid of the board for debugging
function printMiniBoard(game, xMin, xMax, yMin, yMax) {
    for (let y = yMin; y <= yMax; y++) {
        let row = "";
        for (let x = xMin; x <= xMax; x++) {
            const cell = game.board[game.getIndex(x, y)];
            if (cell === EMPTY) row += ". ";
            else if (cell === BLACK) row += "B ";
            else if (cell === WHITE) row += "W ";
        }
        console.log(`${y}: ${row}`);
    }
}

console.log("=========================================");
console.log("RUNNING ZENGO LOGIC TEST SUITE...");
console.log("=========================================");

(async () => {
try {
    // ----------------------------------------------------
    // Test 1: Basic Go board initialization & structure
    // ----------------------------------------------------
    console.log("Test 1: Initializing game state...");
    const game = new GoGame(9, 6.5);
    assert(game.size === 9, "Board size should be 9");
    assert(game.komi === 6.5, "Komi should be 6.5");
    assert(game.board.length === 81, "Board grid should be 81 cells");
    assert(game.turn === BLACK, "Black should start first");
    console.log("✔ Test 1 Passed!");

    // ----------------------------------------------------
    // Test 2: Single stone capture
    // ----------------------------------------------------
    console.log("\nTest 2: Testing single stone capture...");
    // Put a Black stone at (1, 1)
    game.playMove(1, 1); // Black
    
    // Surround (1, 1) with White stones:
    // Left: (0, 1), Right: (2, 1), Top: (1, 0), Bottom: (1, 2)
    game.playMove(0, 1); // White
    game.playMove(8, 8); // Black pass equivalent (dummy move)
    game.playMove(2, 1); // White
    game.playMove(8, 7); // Black dummy
    game.playMove(1, 0); // White
    
    // Check liberties of Black stone: should be exactly 1 liberty left at (1, 2)
    const blackIdx = game.getIndex(1, 1);
    const grpBefore = game.findGroup(blackIdx);
    assert(grpBefore.liberties.size === 1, "Black stone should have exactly 1 liberty before capture");
    assert(grpBefore.liberties.has(game.getIndex(1, 2)), "The remaining liberty must be at (1, 2)");
    
    // Play the final capture stone at (1, 2)
    game.playMove(8, 6); // Black dummy
    const captureResult = game.playMove(1, 2); // White plays to capture
    
    assert(captureResult.success === true, "Capture move should be successful");
    assert(captureResult.captures === 1, "Should have captured 1 stone");
    assert(game.board[blackIdx] === EMPTY, "Captured Black stone should be removed from board");
    assert(game.captures[WHITE] === 1, "White capture tally should be 1");
    console.log("✔ Test 2 Passed!");

    // ----------------------------------------------------
    // Test 3: Large group capture
    // ----------------------------------------------------
    console.log("\nTest 3: Testing large group capture...");
    const game3 = new GoGame(9, 6.5);
    // Create Black group: (2,2), (2,3), (2,4)
    game3.playMove(2, 2); // B
    game3.playMove(8, 8); // W
    game3.playMove(2, 3); // B
    game3.playMove(8, 7); // W
    game3.playMove(2, 4); // B
    
    // Surround Black group with White:
    // Top of chain: (2, 1)
    game3.playMove(2, 1); // W
    game3.playMove(8, 6); // B
    // Bottom of chain: (2, 5)
    game3.playMove(2, 5); // W
    game3.playMove(8, 5); // B
    // Left of chain: (1, 2), (1, 3), (1, 4)
    game3.playMove(1, 2); // W
    game3.playMove(8, 4); // B
    game3.playMove(1, 3); // W
    game3.playMove(8, 3); // B
    game3.playMove(1, 4); // W
    game3.playMove(8, 2); // B
    // Right of chain: (3, 2), (3, 3), (3, 4)
    game3.playMove(3, 2); // W
    game3.playMove(8, 1); // B
    game3.playMove(3, 3); // W
    game3.playMove(8, 0); // B
    
    // Group should have exactly 1 liberty left at (3, 4)
    const grp3 = game3.findGroup(game3.getIndex(2, 2));
    assert(grp3.stones.size === 3, "Black group should have 3 stones");
    assert(grp3.liberties.size === 1, "Black group should have exactly 1 liberty left");
    assert(grp3.liberties.has(game3.getIndex(3, 4)), "Remaining liberty must be (3, 4)");
    
    // Play final White stone to capture the group
    const capRes3 = game3.playMove(3, 4);
    assert(capRes3.success === true, "Capture move must succeed");
    assert(capRes3.captures === 3, "Should have captured exactly 3 stones");
    assert(game3.board[game3.getIndex(2, 2)] === EMPTY, "Stones should be removed");
    assert(game3.board[game3.getIndex(2, 3)] === EMPTY, "Stones should be removed");
    assert(game3.board[game3.getIndex(2, 4)] === EMPTY, "Stones should be removed");
    console.log("✔ Test 3 Passed!");

    // ----------------------------------------------------
    // Test 4: Suicide move detection
    // ----------------------------------------------------
    console.log("\nTest 4: Testing suicide move blocking...");
    const game4 = new GoGame(9, 6.5);
    // Surround intersection (1, 1) with White stones
    game4.playMove(1, 0); // B -> we make these white later or play white
    game4.playMove(0, 1); // W
    game4.playMove(8, 8); // B dummy
    game4.playMove(2, 1); // W
    game4.playMove(8, 7); // B dummy
    game4.playMove(1, 2); // W
    game4.playMove(8, 6); // B dummy
    game4.playMove(1, 0); // W (overwrite or play again, wait let's just make it a clean turn for White)
    
    const game4Clean = new GoGame(9, 6.5);
    // Play surrounding stones for White
    // To make them White, Black passes, White plays
    game4Clean.playMove(-1, -1); // Black passes
    game4Clean.playMove(1, 0); // White
    game4Clean.playMove(-1, -1); // Black passes
    game4Clean.playMove(0, 1); // White
    game4Clean.playMove(-1, -1); // Black passes
    game4Clean.playMove(2, 1); // White
    game4Clean.playMove(-1, -1); // Black passes
    game4Clean.playMove(1, 2); // White
    
    // Now it is Black's turn. Playing at (1, 1) would be suicide
    const suicideRes = game4Clean.playMove(1, 1);
    assert(suicideRes.success === false, "Playing in a fully enclosed empty area with 0 liberties should fail as suicide");
    assert(suicideRes.reason.includes("Suicide"), "Reason should specify suicide");
    console.log("✔ Test 4 Passed!");

    // ----------------------------------------------------
    // Test 5: Ko & Positional Superko rule
    // ----------------------------------------------------
    console.log("\nTest 5: Testing Ko & Positional Superko blocking...");
    const game5 = new GoGame(9, 6.5);
    
    // Set up standard Ko:
    // Black stones: (2,1), (1,2), (3,2), (2,3) -> surrounds (2,2)
    // White stones: (2,2), (1,3), (3,3), (2,4) -> surrounds (2,3)
    
    // Play Black and White in alternation to build the Ko shape:
    // Black stones: (2,1), (1,2), (3,2) -> mouths (2,2)
    // White stones: (2,2) -> inside mouth, and (1,3), (3,3), (2,4) -> mouths (2,3)
    game5.playMove(2, 1); // B
    game5.playMove(7, 7); // W (dummy elsewhere)
    game5.playMove(1, 2); // B
    game5.playMove(7, 8); // W (dummy elsewhere)
    game5.playMove(3, 2); // B
    game5.playMove(2, 2); // W (inside the mouth!)
    game5.playMove(8, 0); // B (dummy elsewhere)
    game5.playMove(1, 3); // W
    game5.playMove(8, 1); // B (dummy elsewhere)
    game5.playMove(3, 3); // W
    game5.playMove(8, 2); // B (dummy elsewhere)
    game5.playMove(2, 4); // W
    
    // Close the shapes
    console.log("Board state before playing at (2,3):");
    printMiniBoard(game5, 0, 4, 0, 4);
    
    const capMoveRes = game5.playMove(2, 3); // B - captures White stone at (2,2)!
    console.log("Move result for (2,3):", capMoveRes);
    console.log("Board state after playing at (2,3):");
    printMiniBoard(game5, 0, 4, 0, 4);
    
    assert(game5.board[game5.getIndex(2, 2)] === EMPTY, "Black must capture White stone at (2,2)");

    // Close White's wrap
    game5.playMove(2, 4); // W
    
    // Now White is in Atari at (2,3). Can White recapture at (2,2) immediately?
    // Doing so would repeat the board state, which violates Ko.
    const koRecaptureRes = game5.playMove(2, 2);
    assert(koRecaptureRes.success === false, "White should NOT be allowed to immediately recapture due to Ko / Superko");
    assert(koRecaptureRes.reason.includes("Superko"), "Reason should mention Superko position repetition");
    console.log("✔ Test 5 Passed!");

    // ----------------------------------------------------
    // Test 6: MCTS Brain selection & Heuristics
    // ----------------------------------------------------
    console.log("\nTest 6: Testing AlphaZero MCTS Engine logic...");
    const mcts = new MCTSEngine(9);
    
    // Set up a game where Black has a winning immediate capture move.
    // Ensure the MCTS search recommends the capture move as the top candidate.
    const game6 = new GoGame(9, 6.5);
    // Put White stone at (1, 1)
    game6.playMove(-1, -1); // B pass
    game6.playMove(1, 1); // W
    // Surround White on 3 sides with Black
    game6.playMove(0, 1); // B
    game6.playMove(-1, -1); // W pass
    game6.playMove(2, 1); // B
    game6.playMove(-1, -1); // W pass
    game6.playMove(1, 0); // B
    
    // White is at (1,1) with only 1 liberty left at (1,2).
    // Black can capture by playing at (1,2). Let's see if MCTS recommends it.
    console.log("Running MCTS with 50 playouts...");
    const mctsResult = mcts.search(game6, 50, (sims, rootNode) => {
        // Telemetry callback
    });
    
    const bestMoveCoords = game6.getCoords(mctsResult.bestMove);
    console.log(`MCTS recommended move coordinate: (${bestMoveCoords.x}, ${bestMoveCoords.y})`);
    
    assert(bestMoveCoords.x === 1 && bestMoveCoords.y === 2, "MCTS must select the capture move at (1, 2) as the best move");
    console.log("✔ Test 6 Passed!");

    // ----------------------------------------------------
    // Test 7: MCTS searchAsync Brain selection (Asynchronous)
    // ----------------------------------------------------
    console.log("\nTest 7: Testing AlphaZero MCTS searchAsync Engine logic...");
    
    const mctsResultAsync = await new Promise((resolve, reject) => {
        try {
            mcts.searchAsync(game6, 50, (sims, rootNode) => {
                // Telemetry callback
            }, (result) => {
                resolve(result);
            });
        } catch (err) {
            reject(err);
        }
    });
    
    const bestMoveCoordsAsync = game6.getCoords(mctsResultAsync.bestMove);
    console.log(`MCTS Async recommended move coordinate: (${bestMoveCoordsAsync.x}, ${bestMoveCoordsAsync.y})`);
    
    assert(bestMoveCoordsAsync.x === 1 && bestMoveCoordsAsync.y === 2, "MCTS Async must select the capture move at (1, 2) as the best move");
    console.log("✔ Test 7 Passed!");
    
    // ----------------------------------------------------
    // Test 8: Atari Escape Tactical Reading
    // ----------------------------------------------------
    console.log("\nTest 8: Testing Atari Escape Tactical Reading...");
    const game8 = new GoGame(9, 6.5);
    
    // Play 2 Black stones: (1, 1) and (1, 2)
    game8.playMove(1, 1); // B
    game8.playMove(-1, -1); // W pass
    game8.playMove(1, 2); // B
    
    // Play White stones to put them in Atari (leaving only (1, 3) as liberty):
    // Surround: (0, 1), (0, 2), (2, 1), (2, 2), (1, 0)
    game8.playMove(0, 1); // W
    game8.playMove(-1, -1); // B pass
    game8.playMove(0, 2); // W
    game8.playMove(-1, -1); // B pass
    game8.playMove(2, 1); // W
    game8.playMove(-1, -1); // B pass
    game8.playMove(2, 2); // W
    game8.playMove(-1, -1); // B pass
    game8.playMove(1, 0); // W
    
    // It is Black's turn. The Black group at (1,1)-(1,2) has exactly 1 liberty at (1,3).
    // Let's see if MCTS recommends playing at (1, 3) to escape Atari.
    console.log("Running MCTS Atari Escape search with 80 playouts...");
    const mctsResult8 = mcts.search(game8, 80);
    const bestMove8 = game8.getCoords(mctsResult8.bestMove);
    console.log(`MCTS Atari Escape recommended move coordinate: (${bestMove8.x}, ${bestMove8.y})`);
    assert(bestMove8.x === 1 && bestMove8.y === 3, "MCTS must select the escape move at (1, 3) to rescue own stones");
    console.log("✔ Test 8 Passed!");

    // ----------------------------------------------------
    // Test 9: Eye Preservation
    // ----------------------------------------------------
    console.log("\nTest 9: Testing Eye Preservation (prevent self-filling)...");
    const game9 = new GoGame(9, 6.5);
    
    // Build a secure eye for Black at (1, 1).
    // Surround (1, 1) with Black stones: (0, 1), (2, 1), (1, 0), (1, 2).
    game9.playMove(0, 1); // B
    game9.playMove(-1, -1); // W pass
    game9.playMove(2, 1); // B
    game9.playMove(-1, -1); // W pass
    game9.playMove(1, 0); // B
    game9.playMove(-1, -1); // W pass
    game9.playMove(1, 2); // B
    game9.playMove(-1, -1); // W pass
    
    // Ensure there's another legal move, say (4, 4) or similar.
    // Let's see if MCTS recommends playing elsewhere (like (4, 4)) instead of filling its own eye (1, 1).
    console.log("Running MCTS Eye Preservation search with 80 playouts...");
    const mctsResult9 = mcts.search(game9, 80);
    const bestMove9 = game9.getCoords(mctsResult9.bestMove);
    console.log(`MCTS Eye Preservation recommended move coordinate: (${bestMove9.x}, ${bestMove9.y})`);
    
    assert(!(bestMove9.x === 1 && bestMove9.y === 1), "MCTS must NOT select the eye-filling move at (1, 1)");
    console.log("✔ Test 9 Passed!");

    // ----------------------------------------------------
    // Test 10: Futile Atari Escape Prevention (Anti-Ladder)
    // ----------------------------------------------------
    console.log("\nTest 10: Testing Futile Atari Escape Prevention...");
    const game10 = new GoGame(9, 6.5);
    
    // Friendly Black stone at (1, 1) in Atari
    game10.playMove(1, 1); // B
    game10.playMove(0, 1); // W
    game10.playMove(-1, -1); // B pass
    game10.playMove(2, 1); // W
    game10.playMove(-1, -1); // B pass
    game10.playMove(1, 0); // W
    
    // Now block the escape route! Surround the escape intersection (1, 2) on its other sides
    // so that if Black plays at (1, 2), the resulting group still has only 1 liberty (at 1, 3).
    // Specifically: surround (1, 2) with White at (0, 2), (2, 2)
    game10.playMove(-1, -1); // B pass
    game10.playMove(0, 2); // W
    game10.playMove(-1, -1); // B pass
    game10.playMove(2, 2); // W
    
    // If Black plays (1, 2), the Black group {(1,1), (1,2)} will only have 1 liberty left at (1,3).
    // This is a futile escape (ladder stub).
    console.log("Running MCTS Futile Atari Escape check...");
    const mctsResult10 = mcts.search(game10, 80);
    const bestMove10 = game10.getCoords(mctsResult10.bestMove);
    console.log(`MCTS recommended move for futile escape scenario: (${bestMove10.x}, ${bestMove10.y})`);
    
    // Verify the AI DOES NOT run into the futile escape route (1, 2)
    assert(!(bestMove10.x === 1 && bestMove10.y === 2), "MCTS must NOT select the futile escape move at (1, 2)");
    console.log("✔ Test 10 Passed!");

    // ----------------------------------------------------
    // Test 11: End-Game Self-Filling & Futile Invasion Prevention
    // ----------------------------------------------------
    console.log("\nTest 11: Testing End-Game Protections...");
    const game11 = new GoGame(9, 6.5);
    
    // Set up a strong territory for Black on the left, and White on the right
    // Black stones: (0, 0), (0, 1), (0, 2), (1, 0), (1, 2) bordering (1, 1) as a secure friendly territory
    // Also set up a solid White territory around (7, 7)
    game11.playMove(0, 0); // B
    game11.playMove(7, 6); // W
    game11.playMove(0, 1); // B
    game11.playMove(6, 7); // W
    game11.playMove(0, 2); // B
    game11.playMove(8, 7); // W
    game11.playMove(1, 0); // B
    game11.playMove(7, 8); // W
    game11.playMove(1, 2); // B
    game11.playMove(7, 7); // W (solid center of White territory)
    
    console.log("Running MCTS End-Game Protections check...");
    const mctsResult11 = mcts.search(game11, 80);
    const bestMove11 = game11.getCoords(mctsResult11.bestMove);
    console.log(`MCTS recommended move: (${bestMove11.x}, ${bestMove11.y})`);
    
    // Verify AI does not self-fill its secure eye (1, 1)
    assert(!(bestMove11.x === 1 && bestMove11.y === 1), "AI must not self-fill its secure eye at (1, 1)");
    
    // Verify AI does not invade deep inside White's secure territory (e.g. adjacent to 7, 7)
    assert(!(bestMove11.x === 7 && bestMove11.y === 6), "AI must not invade deeply into opponent secure territory with a single dead stone");
    assert(!(bestMove11.x === 6 && bestMove11.y === 7), "AI must not invade deeply into opponent secure territory with a single dead stone");
    console.log("✔ Test 11 Passed!");

    // ----------------------------------------------------
    // Test 12: Opening Grand Points Bias
    // ----------------------------------------------------
    console.log("\nTest 12: Testing Opening Grand Points Bias...");
    const game12 = new GoGame(9, 6.5); // Empty board
    
    console.log("Running MCTS Opening Fuseki check...");
    const mctsResult12 = mcts.search(game12, 80);
    const bestMove12 = game12.getCoords(mctsResult12.bestMove);
    console.log(`MCTS recommended opening move: (${bestMove12.x}, ${bestMove12.y})`);
    
    // In a 9x9 board, star point is (4, 4), and good 3rd/4th line points are (2, 2) to (6, 6)
    // Verify it plays a high-value opening move, not on the 1st line (outer boundary)
    assert(bestMove12.x >= 2 && bestMove12.x <= 6, "Opening move X must be on the 3rd, 4th, 5th, or 6th line (not outer 1st/2nd line)");
    assert(bestMove12.y >= 2 && bestMove12.y <= 6, "Opening move Y must be on the 3rd, 4th, 5th, or 6th line (not outer 1st/2nd line)");
    console.log("✔ Test 12 Passed!");

    console.log("\n=========================================");
    console.log("ALL ZENGO TESTS PASSED SUCCESSFULLY! 🎉");
    console.log("=========================================");

} catch (error) {
    console.error("\n❌ TESTS FAILED!");
    console.error(error);
    process.exit(1);
}
})();
