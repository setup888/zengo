/**
 * go-engine.js
 * Comprehensive, robust Go game engine.
 * Supports arbitrary board sizes (typically 9, 13, 19), liberty calculations,
 * group captures, suicide prevention, positional superko, and area scoring.
 */

// Cell states
const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

class GoGame {
    constructor(boardSize = 9, komi = 6.5) {
        this.size = boardSize;
        this.komi = komi;
        this.board = new Uint8Array(boardSize * boardSize); // 0 = empty, 1 = black, 2 = white
        this.turn = BLACK; // BLACK plays first
        this.history = []; // Array of board state hashes for superko and undo
        this.moveHistory = []; // Array of {x, y, color, pass, captures} for SGF / game log
        this.captures = { [BLACK]: 0, [WHITE]: 0 }; // Captured stones count
        this.passes = 0; // Sequential passes
        this.gameOver = false;

        // Save initial state to history
        this.history.push(this.getBoardHash());
    }

    /**
     * Create a deep clone of the game state (for MCTS expansions)
     */
    clone() {
        const copy = new GoGame(this.size, this.komi);
        copy.board.set(this.board);
        copy.turn = this.turn;
        copy.history = [...this.history];
        copy.moveHistory = [...this.moveHistory];
        copy.captures[BLACK] = this.captures[BLACK];
        copy.captures[WHITE] = this.captures[WHITE];
        copy.passes = this.passes;
        copy.gameOver = this.gameOver;
        return copy;
    }

    /**
     * Get 1D index from 2D coordinates
     */
    getIndex(x, y) {
        if (x < 0 || x >= this.size || y < 0 || y >= this.size) return -1;
        return y * this.size + x;
    }

    /**
     * Get 2D coordinates from 1D index
     */
    getCoords(idx) {
        return {
            x: idx % this.size,
            y: Math.floor(idx / this.size)
        };
    }

    /**
     * Generate a string representation (hash) of the board for Ko/Superko checks
     */
    getBoardHash() {
        // Simple and robust: join numbers
        return this.board.join('');
    }

    /**
     * Returns the opponent color
     */
    opponent(color) {
        return color === BLACK ? WHITE : BLACK;
    }

    /**
     * Get orthogonal neighbors of a coordinate
     */
    getNeighbors(idx) {
        const { x, y } = this.getCoords(idx);
        const neighbors = [];
        if (x > 0) neighbors.push(idx - 1);
        if (x < this.size - 1) neighbors.push(idx + 1);
        if (y > 0) neighbors.push(idx - this.size);
        if (y < this.size - 1) neighbors.push(idx + this.size);
        return neighbors;
    }

    /**
     * Find a group (chain) of connected stones starting from index
     * Returns { stones: Set, liberties: Set }
     */
    findGroup(startIdx) {
        const color = this.board[startIdx];
        if (color === EMPTY) return { stones: new Set(), liberties: new Set() };

        const stones = new Set([startIdx]);
        const liberties = new Set();
        const queue = [startIdx];
        let head = 0;

        while (head < queue.length) {
            const curr = queue[head++];
            const neighbors = this.getNeighbors(curr);

            for (const n of neighbors) {
                const neighborColor = this.board[n];
                if (neighborColor === EMPTY) {
                    liberties.add(n);
                } else if (neighborColor === color && !stones.has(n)) {
                    stones.add(n);
                    queue.push(n);
                }
            }
        }

        return { stones, liberties };
    }

    /**
     * Check if a move is valid and execute it if requested
     * Returns { success: boolean, reason: string, captures: number }
     */
    playMove(x, y, simulate = false) {
        if (this.gameOver) {
            return { success: false, reason: "Game is already over.", captures: 0 };
        }

        // Pass move
        if (x === -1 && y === -1) {
            if (!simulate) {
                this.passes++;
                this.moveHistory.push({ x: -1, y: -1, color: this.turn, pass: true, captures: 0 });
                this.turn = this.opponent(this.turn);
                if (this.passes >= 2) {
                    this.gameOver = true;
                }
            }
            return { success: true, reason: "Pass executed.", captures: 0 };
        }

        const idx = this.getIndex(x, y);
        if (idx === -1) {
            return { success: false, reason: "Coordinates out of bounds.", captures: 0 };
        }

        if (this.board[idx] !== EMPTY) {
            return { success: false, reason: "Intersection is occupied.", captures: 0 };
        }

        const color = this.turn;
        const oppColor = this.opponent(color);

        // 1. Temporary placement
        this.board[idx] = color;

        // 2. Identify opponent groups next to this stone and check for captures
        const neighbors = this.getNeighbors(idx);
        const oppStonesToCapture = new Set();

        for (const n of neighbors) {
            if (this.board[n] === oppColor) {
                const group = this.findGroup(n);
                if (group.liberties.size === 0) {
                    for (const s of group.stones) {
                        oppStonesToCapture.add(s);
                    }
                }
            }
        }

        // 3. Remove captured opponent stones (temporarily)
        for (const s of oppStonesToCapture) {
            this.board[s] = EMPTY;
        }

        // 4. Check if own placed stone group now has liberties (suicide check)
        const friendlyGroup = this.findGroup(idx);
        if (friendlyGroup.liberties.size === 0) {
            // Suicide! Undo placement and captures
            for (const s of oppStonesToCapture) {
                this.board[s] = oppColor;
            }
            this.board[idx] = EMPTY;
            return { success: false, reason: "Suicide moves are not allowed.", captures: 0 };
        }

        // 5. Check positional superko: has this board state occurred before?
        const newHash = this.getBoardHash();
        if (this.history.includes(newHash)) {
            // Positional Superko violation! Undo
            for (const s of oppStonesToCapture) {
                this.board[s] = oppColor;
            }
            this.board[idx] = EMPTY;
            return { success: false, reason: "Move violates the positional Superko rule (position repetition).", captures: 0 };
        }

        // Move is perfectly valid!
        const captureCount = oppStonesToCapture.size;

        if (simulate) {
            // Revert changes since we only simulated
            for (const s of oppStonesToCapture) {
                this.board[s] = oppColor;
            }
            this.board[idx] = EMPTY;
        } else {
            // Solidify move execution
            this.captures[color] += captureCount;
            this.passes = 0; // Reset consecutive passes
            this.history.push(newHash);
            this.moveHistory.push({
                x,
                y,
                color,
                pass: false,
                captures: captureCount
            });
            this.turn = oppColor;
        }

        return { success: true, reason: "Success.", captures: captureCount };
    }

    /**
     * Get list of all legal moves (indices) for current turn
     */
    getLegalMoves() {
        const legalMoves = [];
        // Loop board cells
        for (let idx = 0; idx < this.board.length; idx++) {
            const { x, y } = this.getCoords(idx);
            const res = this.playMove(x, y, true); // Simulate placement
            if (res.success) {
                legalMoves.push(idx);
            }
        }
        // Always legal to pass: index -1
        legalMoves.push(-1);
        return legalMoves;
    }

    /**
     * Undo the last move, restoring board and states
     */
    undo() {
        if (this.moveHistory.length === 0) return false;

        this.moveHistory.pop();
        this.history.pop();

        // Restore board to previous hash
        const prevHash = this.history[this.history.length - 1];
        for (let i = 0; i < this.board.length; i++) {
            this.board[i] = parseInt(prevHash[i]);
        }

        // Recalculate captures and turns
        this.turn = this.opponent(this.turn);
        this.gameOver = false;
        
        // Recalculate pass sequences
        this.passes = 0;
        for (let i = this.moveHistory.length - 1; i >= 0; i--) {
            if (this.moveHistory[i].pass) {
                this.passes++;
            } else {
                break;
            }
        }

        // Recalculate captures total
        this.captures[BLACK] = 0;
        this.captures[WHITE] = 0;
        // Temporary board reconstruct logic to compute captures
        let tempBoard = new Uint8Array(this.size * this.size);
        for (const mv of this.moveHistory) {
            if (mv.pass) continue;
            const idx = mv.y * this.size + mv.x;
            tempBoard[idx] = mv.color;
            // Scan captures (approximate or precise, here we just read mv.captures recorded)
            this.captures[mv.color] += mv.captures;
        }

        return true;
    }

    /**
     * Calculate score using Chinese (Area) scoring
     * Stones + surrounded territory.
     * Returns { blackScore: number, whiteScore: number, winner: number }
     */
    calculateScore() {
        let blackScore = 0;
        let whiteScore = 0;

        const visited = new Set();

        for (let i = 0; i < this.board.length; i++) {
            if (this.board[i] === BLACK) {
                blackScore++;
            } else if (this.board[i] === WHITE) {
                whiteScore++;
            } else if (!visited.has(i)) {
                // Find empty territory chain
                const emptyGroup = [];
                const queue = [i];
                visited.add(i);
                emptyGroup.push(i);
                
                let head = 0;
                const borderingColors = new Set();

                while (head < queue.length) {
                    const curr = queue[head++];
                    const neighbors = this.getNeighbors(curr);

                    for (const n of neighbors) {
                        const color = this.board[n];
                        if (color === EMPTY) {
                            if (!visited.has(n)) {
                                visited.add(n);
                                queue.push(n);
                                emptyGroup.push(n);
                            }
                        } else {
                            borderingColors.add(color);
                        }
                    }
                }

                // If fully bordered by ONLY ONE color, it is that player's territory
                if (borderingColors.size === 1) {
                    if (borderingColors.has(BLACK)) {
                        blackScore += emptyGroup.length;
                    } else if (borderingColors.has(WHITE)) {
                        whiteScore += emptyGroup.length;
                    }
                }
            }
        }

        // Add komi to white score
        whiteScore += this.komi;

        const winner = blackScore > whiteScore ? BLACK : WHITE;

        return {
            blackScore,
            whiteScore,
            winner
        };
    }

    /**
     * Export game to Standard Go Format (SGF)
     */
    toSGF() {
        const dateStr = new Date().toISOString().split('T')[0].replace(/-/g, '/');
        let sgf = `(;GM[1]FF[4]SZ[${this.size}]KM[${this.komi}]DT[${dateStr}]RU[Chinese]\n`;
        
        const cols = "abcdefghijklmnopqrstuvwxyz";
        
        for (const mv of this.moveHistory) {
            const playerChar = mv.color === BLACK ? "B" : "W";
            if (mv.pass) {
                sgf += `;${playerChar}[]`;
            } else {
                const xChar = cols[mv.x];
                const yChar = cols[mv.y];
                sgf += `;${playerChar}[${xChar}${yChar}]`;
            }
        }
        
        sgf += ")";
        return sgf;
    }
}

// Export for Node and Browser/Worker environments
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { GoGame, EMPTY, BLACK, WHITE };
} else {
    const target = typeof window !== 'undefined' ? window : self;
    target.GoGame = GoGame;
    target.EMPTY = EMPTY;
    target.BLACK = BLACK;
    target.WHITE = WHITE;
}
