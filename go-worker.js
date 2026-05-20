/**
 * go-worker.js
 * Web Worker for ZenGo's MCTS Engine.
 * v5.0 - Full rollout MCTS: plays games to completion for real "reading" ability.
 * Architecture: Heuristic Policy (tree guidance) + Full Rollout (value estimation)
 */

// Load Go engine in worker context
if (typeof GoGame === 'undefined' && typeof importScripts !== 'undefined') {
    importScripts('go-engine.js');
}

let c_puct = 1.5;

class MCTSNode {
    constructor(move, prior = 0.0, parent = null) {
        this.move = move;
        this.prior = prior;
        this.parent = parent;
        this.children = new Map();
        this.visits = 0;
        this.totalValue = 0.0;
        this.actionValue = 0.0;
        this.isExpanded = false;
    }

    getPUCT(parentVisits) {
        const u = c_puct * this.prior * Math.sqrt(parentVisits) / (1 + this.visits);
        return this.actionValue + u;
    }
}

// ============================================================
// RolloutEngine: Lightweight, fast game simulation to terminal state.
// Operates on raw Uint8Array boards with simple ko (no superko).
// Pre-computes neighbor table for speed.
// ============================================================
class RolloutEngine {
    constructor(size) {
        this.size = size;
        this.totalCells = size * size;

        // Pre-compute neighbor table
        this.neighbors = new Array(this.totalCells);
        for (let i = 0; i < this.totalCells; i++) {
            const x = i % size;
            const y = Math.floor(i / size);
            const n = [];
            if (x > 0) n.push(i - 1);
            if (x < size - 1) n.push(i + 1);
            if (y > 0) n.push(i - size);
            if (y < size - 1) n.push(i + size);
            this.neighbors[i] = n;
        }

        // Pre-allocate reusable buffers
        this._emptyBuf = new Int16Array(this.totalCells);
    }

    findGroup(board, startIdx) {
        const color = board[startIdx];
        const stones = new Set([startIdx]);
        const liberties = new Set();
        const queue = [startIdx];
        let head = 0;

        while (head < queue.length) {
            const curr = queue[head++];
            for (const n of this.neighbors[curr]) {
                if (board[n] === 0) {
                    liberties.add(n);
                } else if (board[n] === color && !stones.has(n)) {
                    stones.add(n);
                    queue.push(n);
                }
            }
        }
        return { stones, liberties };
    }

    isEye(board, idx, color) {
        if (board[idx] !== 0) return false;
        for (const n of this.neighbors[idx]) {
            if (board[n] !== color) return false;
        }

        // Diagonal check for false eyes
        const x = idx % this.size;
        const y = Math.floor(idx / this.size);
        const oppColor = color === 1 ? 2 : 1;
        let diagOpp = 0;
        let diagTotal = 0;
        const dx = [-1, 1, -1, 1];
        const dy = [-1, -1, 1, 1];
        for (let d = 0; d < 4; d++) {
            const nx = x + dx[d];
            const ny = y + dy[d];
            if (nx >= 0 && nx < this.size && ny >= 0 && ny < this.size) {
                diagTotal++;
                if (board[ny * this.size + nx] === oppColor) diagOpp++;
            }
        }
        if (diagTotal === 4) return diagOpp < 2;
        return diagOpp < 1;
    }

    /**
     * Play a move on raw board. Returns null if illegal, otherwise { captured, koPoint }.
     */
    playMove(board, idx, color, koPoint) {
        if (board[idx] !== 0 || idx === koPoint) return null;

        const oppColor = color === 1 ? 2 : 1;
        board[idx] = color;

        // Capture opponent groups with no liberties (only check neighbors)
        let totalCaptured = 0;
        let capturedSingleIdx = -1;

        for (const n of this.neighbors[idx]) {
            if (board[n] === oppColor) {
                const group = this.findGroup(board, n);
                if (group.liberties.size === 0) {
                    if (group.stones.size === 1) capturedSingleIdx = n;
                    totalCaptured += group.stones.size;
                    for (const s of group.stones) board[s] = 0;
                }
            }
        }

        // Suicide check (only when no captures - captures always create liberties)
        if (totalCaptured === 0) {
            const myGroup = this.findGroup(board, idx);
            if (myGroup.liberties.size === 0) {
                board[idx] = 0;
                return null;
            }
        }

        // Simple ko detection
        let newKo = -1;
        if (totalCaptured === 1) {
            const myGroup = this.findGroup(board, idx);
            if (myGroup.stones.size === 1 && myGroup.liberties.size === 1) {
                newKo = capturedSingleIdx;
            }
        }

        return { captured: totalCaptured, koPoint: newKo };
    }

    /**
     * Run a full game rollout to terminal state.
     * Returns winner color (1=BLACK, 2=WHITE).
     *
     * Rollout policy (in priority order):
     * 1. Capture: take opponent groups in atari (near last move)
     * 2. Save: escape own groups in atari (near last move)
     * 3. Random: shuffled empty cells, skip eyes and self-atari
     */
    rollout(gameBoard, turn, komi) {
        const board = new Uint8Array(gameBoard);
        let color = turn;
        let passes = 0;
        let koPoint = -1;
        let lastMove = -1;
        const maxMoves = this.totalCells * 3;

        for (let move = 0; move < maxMoves && passes < 2; move++) {
            const oppColor = color === 1 ? 2 : 1;
            let played = false;

            // 1. Capture: look for opponent groups in atari near last move
            if (lastMove >= 0 && !played) {
                // Check extended neighborhood (last move + its neighbors)
                const checkSet = new Set([lastMove]);
                for (const n of this.neighbors[lastMove]) checkSet.add(n);

                for (const ci of checkSet) {
                    if (played) break;
                    if (board[ci] !== oppColor) continue;
                    const group = this.findGroup(board, ci);
                    if (group.liberties.size === 1) {
                        const lib = Array.from(group.liberties)[0];
                        if (!this.isEye(board, lib, color)) {
                            const result = this.playMove(board, lib, color, koPoint);
                            if (result) {
                                koPoint = result.koPoint;
                                lastMove = lib;
                                played = true;
                            }
                        }
                    }
                }
            }

            // 2. Save: escape own groups in atari near last move
            if (lastMove >= 0 && !played) {
                const checkSet = new Set([lastMove]);
                for (const n of this.neighbors[lastMove]) checkSet.add(n);

                for (const ci of checkSet) {
                    if (played) break;
                    if (board[ci] !== color) continue;
                    const group = this.findGroup(board, ci);
                    if (group.liberties.size === 1 && group.stones.size >= 2) {
                        const lib = Array.from(group.liberties)[0];
                        if (!this.isEye(board, lib, color)) {
                            // Check if escaping gives more liberties
                            const savedBoard = new Uint8Array(board);
                            const result = this.playMove(board, lib, color, koPoint);
                            if (result) {
                                const escaped = this.findGroup(board, lib);
                                if (escaped.liberties.size >= 2) {
                                    koPoint = result.koPoint;
                                    lastMove = lib;
                                    played = true;
                                } else {
                                    // Futile escape, undo
                                    board.set(savedBoard);
                                }
                            }
                        }
                    }
                }
            }

            // 3. Also scan entire board for atari captures (less frequent, every 5 moves)
            if (!played && move % 5 === 0) {
                for (let i = 0; i < this.totalCells && !played; i++) {
                    if (board[i] !== oppColor) continue;
                    const group = this.findGroup(board, i);
                    if (group.liberties.size === 1) {
                        const lib = Array.from(group.liberties)[0];
                        if (!this.isEye(board, lib, color)) {
                            const result = this.playMove(board, lib, color, koPoint);
                            if (result) {
                                koPoint = result.koPoint;
                                lastMove = lib;
                                played = true;
                            }
                        }
                    }
                    // Skip rest of stones in this group
                    if (group.stones.size > 1) {
                        for (const s of group.stones) {
                            if (s > i) i = Math.max(i, s);
                        }
                    }
                }
            }

            // 4. Random move with shuffled empty cells
            if (!played) {
                let emptyCount = 0;
                const empty = this._emptyBuf;
                for (let i = 0; i < this.totalCells; i++) {
                    if (board[i] === 0) empty[emptyCount++] = i;
                }

                // Fisher-Yates shuffle
                for (let i = emptyCount - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    const tmp = empty[i]; empty[i] = empty[j]; empty[j] = tmp;
                }

                for (let e = 0; e < emptyCount; e++) {
                    const idx = empty[e];
                    if (this.isEye(board, idx, color)) continue;

                    // Pre-check self-atari (fast: just check if placement gives >= 2 liberties)
                    const savedBoard = new Uint8Array(board);
                    const result = this.playMove(board, idx, color, koPoint);
                    if (result) {
                        if (result.captured === 0) {
                            const myGroup = this.findGroup(board, idx);
                            if (myGroup.liberties.size <= 1) {
                                // Self-atari in rollout: undo and skip
                                board.set(savedBoard);
                                continue;
                            }
                        }
                        koPoint = result.koPoint;
                        lastMove = idx;
                        played = true;
                        break;
                    } else {
                        board.set(savedBoard);
                    }
                }
            }

            if (!played) {
                passes++;
                koPoint = -1;
                lastMove = -1;
            } else {
                passes = 0;
            }

            color = color === 1 ? 2 : 1;
        }

        return this.scoreBoard(board, komi);
    }

    /**
     * Chinese area scoring on raw board. Returns winner (1=BLACK, 2=WHITE).
     */
    scoreBoard(board, komi) {
        let blackScore = 0;
        let whiteScore = 0;
        const visited = new Set();

        for (let i = 0; i < this.totalCells; i++) {
            if (board[i] === 1) {
                blackScore++;
            } else if (board[i] === 2) {
                whiteScore++;
            } else if (!visited.has(i)) {
                const queue = [i];
                visited.add(i);
                const region = [i];
                const borders = new Set();
                let head = 0;

                while (head < queue.length) {
                    const curr = queue[head++];
                    for (const n of this.neighbors[curr]) {
                        if (board[n] === 0 && !visited.has(n)) {
                            visited.add(n);
                            queue.push(n);
                            region.push(n);
                        } else if (board[n] !== 0) {
                            borders.add(board[n]);
                        }
                    }
                }

                if (borders.size === 1) {
                    if (borders.has(1)) blackScore += region.length;
                    else whiteScore += region.length;
                }
            }
        }

        whiteScore += komi;
        return blackScore > whiteScore ? 1 : 2;
    }
}

// ============================================================
// AlphaZeroSurrogate: Heuristic Policy Network (tree guidance only)
// ============================================================
class AlphaZeroSurrogate {
    constructor(size) {
        this.size = size;
    }

    isFriendlyEye(game, idx, color) {
        if (game.board[idx] !== EMPTY) return false;

        const neighbors = game.getNeighbors(idx);
        if (neighbors.length === 0) return false;

        for (const n of neighbors) {
            if (game.board[n] !== color) return false;
        }

        const { x, y } = game.getCoords(idx);
        const oppColor = game.opponent(color);
        let diagOpp = 0;
        let diagTotal = 0;

        const diagonals = [[-1,-1],[1,-1],[-1,1],[1,1]];
        for (const [dx, dy] of diagonals) {
            const tx = x + dx, ty = y + dy;
            if (tx >= 0 && tx < this.size && ty >= 0 && ty < this.size) {
                diagTotal++;
                if (game.board[ty * this.size + tx] === oppColor) diagOpp++;
            }
        }

        if (diagTotal === 4) return diagOpp < 2;
        return diagOpp < 1;
    }

    analyzeGroups(game) {
        const groupInfos = [];
        const stoneToGroupMap = new Map();
        const evaluatedStones = new Set();

        for (let i = 0; i < game.board.length; i++) {
            const stone = game.board[i];
            if (stone !== EMPTY && !evaluatedStones.has(i)) {
                const group = game.findGroup(i);
                for (const s of group.stones) evaluatedStones.add(s);

                let eyeCount = 0;
                const borderingEyes = new Set();

                for (const s of group.stones) {
                    for (const n of game.getNeighbors(s)) {
                        if (game.board[n] === EMPTY && !borderingEyes.has(n)) {
                            if (this.isFriendlyEye(game, n, stone)) {
                                borderingEyes.add(n);
                                eyeCount++;
                            }
                        }
                    }
                }

                const info = {
                    color: stone,
                    stones: group.stones,
                    liberties: group.liberties,
                    eyes: eyeCount,
                    isAlive: eyeCount >= 2 || group.liberties.size >= 8,
                    isDead: false,
                    inAtari: group.liberties.size === 1,
                    inDanger: group.liberties.size <= 2 && eyeCount < 2
                };

                groupInfos.push(info);
                for (const s of group.stones) stoneToGroupMap.set(s, info);
            }
        }

        // Identify dead groups
        for (const info of groupInfos) {
            if (info.isAlive) continue;
            if (info.liberties.size === 1) {
                const libIdx = Array.from(info.liberties)[0];
                const oppColor = game.opponent(info.color);

                let canCapture = false;
                for (const ln of game.getNeighbors(libIdx)) {
                    if (game.board[ln] === oppColor) {
                        const oppGroup = game.findGroup(ln);
                        if (oppGroup.liberties.size === 1) { canCapture = true; break; }
                    }
                }

                if (!canCapture) {
                    game.board[libIdx] = info.color;
                    const escGroup = game.findGroup(libIdx);
                    const escLiberties = escGroup.liberties.size;
                    game.board[libIdx] = EMPTY;

                    if (escLiberties <= 1) {
                        info.isDead = true;
                    }
                }
            }
        }

        return { groupInfos, stoneToGroupMap };
    }

    calculateInfluenceMap(game) {
        const influence = new Float32Array(this.size * this.size);
        const decay = 0.55;

        for (let i = 0; i < game.board.length; i++) {
            const stone = game.board[i];
            if (stone === EMPTY) continue;

            const val = (stone === BLACK) ? 1.0 : -1.0;
            const oppColor = game.opponent(stone);

            const queue = [{ idx: i, dist: 0 }];
            const visited = new Set([i]);

            while (queue.length > 0) {
                const { idx, dist } = queue.shift();
                influence[idx] += val * Math.pow(decay, dist);
                if (dist >= 5) continue;
                for (const n of game.getNeighbors(idx)) {
                    if (!visited.has(n) && game.board[n] !== oppColor) {
                        visited.add(n);
                        queue.push({ idx: n, dist: dist + 1 });
                    }
                }
            }
        }
        return influence;
    }

    /**
     * Evaluate Policy Priors P(s, a) for all legal moves.
     * Guides which branches the tree explores first.
     */
    evaluatePolicy(game, legalMoves, influenceMap) {
        const scores = new Map();
        let maxScore = -Infinity;
        const color = game.turn;
        const oppColor = game.opponent(color);
        const { stoneToGroupMap } = this.analyzeGroups(game);

        for (const idx of legalMoves) {
            if (idx === -1) {
                let passScore = -8.0;
                if (game.moveHistory.length > this.size * this.size * 0.75) passScore = 2.0;
                scores.set(idx, passScore);
                if (passScore > maxScore) maxScore = passScore;
                continue;
            }

            const cellInf = influenceMap[idx];
            const myInf = (color === BLACK) ? cellInf : -cellInf;

            if (this.isFriendlyEye(game, idx, color)) {
                scores.set(idx, -25.0);
                if (-25.0 > maxScore) maxScore = -25.0;
                continue;
            }

            const neighbors = game.getNeighbors(idx);
            let hasOppNeighbor = false, hasFriendlyNeighbor = false;
            for (const n of neighbors) {
                if (game.board[n] === oppColor) hasOppNeighbor = true;
                if (game.board[n] === color) hasFriendlyNeighbor = true;
            }

            const { x, y } = game.getCoords(idx);
            let score = 0.0;

            // Self-filling penalty
            if (myInf > 1.8 && !hasOppNeighbor && game.moveHistory.length > this.size * 1.5) score -= 20.0;
            // Dead invasion penalty
            if (myInf < -1.8 && !hasFriendlyNeighbor) score -= 18.0;

            // Center bias
            const centerDistX = Math.abs(x - (this.size - 1) / 2);
            const centerDistY = Math.abs(y - (this.size - 1) / 2);
            const maxDist = (this.size - 1) / 2;
            score += (1.0 - (centerDistX + centerDistY) / (maxDist * 2)) * 0.6;

            // Early game patterns
            const isEarlyGame = game.moveHistory.length < this.size * 2.0;
            if (isEarlyGame) {
                const is3rdOr4thLine = (x === 2 || x === 3 || x === this.size - 3 || x === this.size - 4) &&
                                       (y === 2 || y === 3 || y === this.size - 3 || y === this.size - 4);
                if (is3rdOr4thLine) score += 2.0;

                const isStarPoint = (x === 3 || x === this.size - 4 || x === Math.floor(this.size / 2)) &&
                                    (y === 3 || y === this.size - 4 || y === Math.floor(this.size / 2));
                if (isStarPoint) score += 1.5;

                let minStoneDist = Infinity;
                for (let i = 0; i < game.board.length; i++) {
                    if (game.board[i] !== EMPTY) {
                        const { x: sx, y: sy } = game.getCoords(i);
                        const d = Math.abs(x - sx) + Math.abs(y - sy);
                        if (d < minStoneDist) minStoneDist = d;
                    }
                }
                if (minStoneDist !== Infinity && minStoneDist >= 3 && minStoneDist <= 5) score += 2.5;
            }

            // Capture & offense heuristics
            let captures = 0, createsAtariStones = 0, adjacentFriendlyLiberties = 0;
            let selfAtari = false, contactOpponentCount = 0, putsInDangerStones = 0;
            const atariGroupIDs = new Set();

            game.board[idx] = color;

            for (const n of neighbors) {
                if (game.board[n] === oppColor) {
                    contactOpponentCount++;
                    const group = game.findGroup(n);
                    if (group.liberties.size === 0) {
                        captures += group.stones.size;
                    } else if (group.liberties.size === 1) {
                        createsAtariStones += group.stones.size;
                        atariGroupIDs.add(Math.min(...group.stones));
                    } else if (group.liberties.size === 2) {
                        putsInDangerStones += group.stones.size;
                    }
                }
            }

            const tempRemoved = [];
            for (const n of neighbors) {
                if (game.board[n] === oppColor) {
                    const group = game.findGroup(n);
                    if (group.liberties.size === 0) {
                        for (const s of group.stones) { game.board[s] = EMPTY; tempRemoved.push(s); }
                    }
                }
            }

            const friendlyGroup = game.findGroup(idx);
            adjacentFriendlyLiberties = friendlyGroup.liberties.size;
            if (adjacentFriendlyLiberties === 1 && captures === 0) selfAtari = true;

            for (const s of tempRemoved) game.board[s] = oppColor;
            game.board[idx] = EMPTY;

            if (captures > 0) score += 22.0 + captures * 6.0;
            if (createsAtariStones > 0) score += 9.0 + createsAtariStones * 2.5;
            if (atariGroupIDs.size >= 2) score += 15.0;
            if (putsInDangerStones > 0) score += 4.0 + putsInDangerStones * 1.0;

            // Atari defense
            let savedStones = 0, willBeCaptured = false, dangerStones = 0, rescuedDanger = false;
            for (const n of neighbors) {
                if (game.board[n] === color) {
                    const grpInfo = stoneToGroupMap.get(n);
                    if (grpInfo) {
                        if (grpInfo.inAtari) {
                            savedStones += grpInfo.stones.size;
                            if (grpInfo.isDead) willBeCaptured = true;
                        } else if (grpInfo.inDanger) {
                            dangerStones += grpInfo.stones.size;
                            if (adjacentFriendlyLiberties > 2) rescuedDanger = true;
                        }
                    }
                }
            }

            if (savedStones > 0) {
                if (willBeCaptured) score -= (15.0 + savedStones * 3.0);
                else if (!selfAtari) score += 18.0 + savedStones * 5.0;
            }
            if (dangerStones > 0 && rescuedDanger) score += 10.0 + dangerStones * 2.0;

            // Contact fighting
            if (contactOpponentCount > 0) {
                score += 2.0;
                if (adjacentFriendlyLiberties >= 3) score += 2.5;
            }

            // Connection
            const uniqueFriendly = new Set();
            for (const n of neighbors) {
                if (game.board[n] === color) uniqueFriendly.add(Math.min(...game.findGroup(n).stones));
            }
            if (uniqueFriendly.size >= 2) score += 5.0 * uniqueFriendly.size;

            // Cut
            const uniqueOpp = new Set();
            for (const n of neighbors) {
                if (game.board[n] === oppColor) uniqueOpp.add(Math.min(...game.findGroup(n).stones));
            }
            if (uniqueOpp.size >= 2) score += 6.5;

            // Self-atari penalty
            if (selfAtari && captures === 0) score -= 16.0;

            // Shape patterns: Kosumi
            const diags = [[-1,-1],[1,-1],[-1,1],[1,1]];
            for (const [dx, dy] of diags) {
                const nx = x + dx, ny = y + dy;
                if (nx >= 0 && nx < this.size && ny >= 0 && ny < this.size) {
                    if (game.board[ny * this.size + nx] === color) {
                        const s1 = game.getIndex(x + dx, y), s2 = game.getIndex(x, y + dy);
                        const cut1 = s1 >= 0 && game.board[s1] === oppColor;
                        const cut2 = s2 >= 0 && game.board[s2] === oppColor;
                        if (!cut1 && !cut2) score += 2.5;
                    }
                }
            }

            // Shape patterns: Keima
            const keima = [[-1,-2],[1,-2],[-1,2],[1,2],[-2,-1],[2,-1],[-2,1],[2,1]];
            for (const [kx, ky] of keima) {
                const nx = x + kx, ny = y + ky;
                if (nx >= 0 && nx < this.size && ny >= 0 && ny < this.size) {
                    if (game.board[ny * this.size + nx] === color) { score += 1.8; break; }
                }
            }

            // Shape patterns: Tobi
            const jumps = [[-2,0],[2,0],[0,-2],[0,2]];
            for (const [jx, jy] of jumps) {
                const nx = x + jx, ny = y + jy;
                const mx = x + jx / 2, my = y + jy / 2;
                if (nx >= 0 && nx < this.size && ny >= 0 && ny < this.size) {
                    if (game.board[ny * this.size + nx] === color && game.board[my * this.size + mx] === EMPTY) {
                        score += 2.0; break;
                    }
                }
            }

            // Edge penalty in mid-game
            if (!isEarlyGame) {
                if ((x === 0 || x === this.size - 1 || y === 0 || y === this.size - 1) && !hasOppNeighbor && !hasFriendlyNeighbor) score -= 3.0;
                if ((x === 1 || x === this.size - 2 || y === 1 || y === this.size - 2) && !hasOppNeighbor && !hasFriendlyNeighbor) score -= 1.5;
            }

            // Frontier expansion bonus
            if (game.moveHistory.length > this.size * 1.5) {
                const absMy = Math.abs(myInf);
                if (absMy < 0.8 && absMy > 0.1) score += 3.0;
            }

            scores.set(idx, score);
            if (score > maxScore) maxScore = score;
        }

        // Softmax with softening
        let sumExp = 0.0;
        const exps = new Map();
        const temp = 0.65;
        const softeningScale = 4.5;

        for (const [idx, score] of scores) {
            const expVal = Math.exp((score - maxScore) / (softeningScale * temp));
            exps.set(idx, expVal);
            sumExp += expVal;
        }

        const priors = new Map();
        const numMoves = legalMoves.length;
        const uniformWeight = 0.15;
        for (const idx of legalMoves) {
            const rawPrior = exps.get(idx) / sumExp;
            priors.set(idx, (1.0 - uniformWeight) * rawPrior + uniformWeight / numMoves);
        }

        return priors;
    }
}

// ============================================================
// MCTSEngine: Full rollout MCTS with heuristic tree guidance
// ============================================================
class MCTSEngine {
    constructor(boardSize) {
        this.boardSize = boardSize;
        this.surrogate = new AlphaZeroSurrogate(boardSize);
        this.rolloutEngine = new RolloutEngine(boardSize);
    }

    search(game, playoutsCount, onStepUpdate) {
        const root = new MCTSNode(-1, 1.0);

        const influenceMap = this.surrogate.calculateInfluenceMap(game);
        const legalMoves = game.getLegalMoves();
        const priors = this.surrogate.evaluatePolicy(game, legalMoves, influenceMap);

        for (const mv of legalMoves) {
            root.children.set(mv, new MCTSNode(mv, priors.get(mv) || 0.0, root));
        }
        root.isExpanded = true;

        let telemetryInterval = Math.max(10, Math.floor(playoutsCount / 10));
        let maxDepth = 0;

        for (let iter = 1; iter <= playoutsCount; iter++) {
            let node = root;
            const simGame = game.clone();
            let depth = 0;

            // 1. SELECTION
            while (node.isExpanded && node.children.size > 0) {
                depth++;
                let bestChild = null;
                let bestScore = -Infinity;
                for (const child of node.children.values()) {
                    const score = child.getPUCT(node.visits);
                    if (score > bestScore) { bestScore = score; bestChild = child; }
                }
                if (!bestChild) break;
                node = bestChild;
                if (node.move === -1) simGame.playMove(-1, -1);
                else { const { x, y } = simGame.getCoords(node.move); simGame.playMove(x, y); }
            }
            if (depth > maxDepth) maxDepth = depth;

            // 2. EXPANSION & EVALUATION
            let evaluationValue = 0.0;

            if (simGame.gameOver) {
                const scoring = simGame.calculateScore();
                evaluationValue = (scoring.winner === simGame.turn) ? 1.0 : -1.0;
            } else {
                // Expand: compute priors for child nodes
                const subInfluence = this.surrogate.calculateInfluenceMap(simGame);
                const subLegal = simGame.getLegalMoves();
                const subPriors = this.surrogate.evaluatePolicy(simGame, subLegal, subInfluence);

                // Relaxed pruning
                let maxCandidates = 12;
                let minCutoff = 0.015;
                if (playoutsCount >= 3000) { maxCandidates = 24; minCutoff = 0.005; }
                else if (playoutsCount >= 2000) { maxCandidates = 20; minCutoff = 0.008; }
                else if (playoutsCount >= 1000) { maxCandidates = 16; minCutoff = 0.01; }

                const sortedMoves = [];
                for (const mv of subLegal) sortedMoves.push({ move: mv, prior: subPriors.get(mv) || 0.0 });
                sortedMoves.sort((a, b) => b.prior - a.prior);

                for (let i = 0; i < sortedMoves.length; i++) {
                    const item = sortedMoves[i];
                    if (i < maxCandidates || item.prior > minCutoff || item.move === -1) {
                        node.children.set(item.move, new MCTSNode(item.move, item.prior, node));
                    }
                }
                node.isExpanded = true;

                // === CORE CHANGE: Full rollout to terminal state ===
                const rolloutWinner = this.rolloutEngine.rollout(simGame.board, simGame.turn, simGame.komi);
                evaluationValue = (rolloutWinner === simGame.turn) ? 1.0 : -1.0;
            }

            // 3. BACKPROPAGATION
            let val = evaluationValue;
            let curr = node;
            while (curr !== null) {
                curr.visits++;
                val = -val;
                curr.totalValue += val;
                curr.actionValue = curr.totalValue / curr.visits;
                curr = curr.parent;
            }

            if (iter % telemetryInterval === 0 || iter === playoutsCount) {
                if (onStepUpdate) onStepUpdate(iter, root, maxDepth);
            }
        }

        let bestMove = -1;
        let maxVisits = -1;
        for (const [mv, child] of root.children.entries()) {
            if (child.visits > maxVisits) { maxVisits = child.visits; bestMove = mv; }
        }

        return { bestMove, root, maxDepth };
    }

    searchAsync(game, playoutsCount, onStepUpdate, onComplete) {
        const root = new MCTSNode(-1, 1.0);

        const influenceMap = this.surrogate.calculateInfluenceMap(game);
        const legalMoves = game.getLegalMoves();
        const priors = this.surrogate.evaluatePolicy(game, legalMoves, influenceMap);

        for (const mv of legalMoves) {
            root.children.set(mv, new MCTSNode(mv, priors.get(mv) || 0.0, root));
        }
        root.isExpanded = true;

        const telemetryInterval = Math.max(10, Math.floor(playoutsCount / 10));
        let iter = 1;
        let maxDepth = 0;
        const chunkSize = 10;

        const runChunk = () => {
            const endIter = Math.min(iter + chunkSize - 1, playoutsCount);

            for (; iter <= endIter; iter++) {
                let node = root;
                const simGame = game.clone();
                let depth = 0;

                while (node.isExpanded && node.children.size > 0) {
                    depth++;
                    let bestChild = null;
                    let bestScore = -Infinity;
                    for (const child of node.children.values()) {
                        const score = child.getPUCT(node.visits);
                        if (score > bestScore) { bestScore = score; bestChild = child; }
                    }
                    if (!bestChild) break;
                    node = bestChild;
                    if (node.move === -1) simGame.playMove(-1, -1);
                    else { const { x, y } = simGame.getCoords(node.move); simGame.playMove(x, y); }
                }
                if (depth > maxDepth) maxDepth = depth;

                let evaluationValue = 0.0;

                if (simGame.gameOver) {
                    const scoring = simGame.calculateScore();
                    evaluationValue = (scoring.winner === simGame.turn) ? 1.0 : -1.0;
                } else {
                    const subInfluence = this.surrogate.calculateInfluenceMap(simGame);
                    const subLegal = simGame.getLegalMoves();
                    const subPriors = this.surrogate.evaluatePolicy(simGame, subLegal, subInfluence);

                    let maxCandidates = 12;
                    let minCutoff = 0.015;
                    if (playoutsCount >= 3000) { maxCandidates = 24; minCutoff = 0.005; }
                    else if (playoutsCount >= 2000) { maxCandidates = 20; minCutoff = 0.008; }
                    else if (playoutsCount >= 1000) { maxCandidates = 16; minCutoff = 0.01; }

                    const sortedMoves = [];
                    for (const mv of subLegal) sortedMoves.push({ move: mv, prior: subPriors.get(mv) || 0.0 });
                    sortedMoves.sort((a, b) => b.prior - a.prior);

                    for (let i = 0; i < sortedMoves.length; i++) {
                        const item = sortedMoves[i];
                        if (i < maxCandidates || item.prior > minCutoff || item.move === -1) {
                            node.children.set(item.move, new MCTSNode(item.move, item.prior, node));
                        }
                    }
                    node.isExpanded = true;

                    const rolloutWinner = this.rolloutEngine.rollout(simGame.board, simGame.turn, simGame.komi);
                    evaluationValue = (rolloutWinner === simGame.turn) ? 1.0 : -1.0;
                }

                let val = evaluationValue;
                let curr = node;
                while (curr !== null) {
                    curr.visits++;
                    val = -val;
                    curr.totalValue += val;
                    curr.actionValue = curr.totalValue / curr.visits;
                    curr = curr.parent;
                }

                if (iter % telemetryInterval === 0 || iter === playoutsCount) {
                    if (onStepUpdate) onStepUpdate(iter, root, maxDepth);
                }
            }

            if (iter <= playoutsCount) {
                setTimeout(runChunk, 0);
            } else {
                let bestMove = -1;
                let maxVisits = -1;
                for (const [mv, child] of root.children.entries()) {
                    if (child.visits > maxVisits) { maxVisits = child.visits; bestMove = mv; }
                }
                if (onComplete) onComplete({ bestMove, root, maxDepth });
            }
        };

        setTimeout(runChunk, 0);
    }
}

// Global engine instance
let engine = null;

// Worker message listener
if (typeof document === 'undefined') {
    self.onmessage = function (e) {
        const { action, boardSize, komi, moveHistory, playoutsCount } = e.data;

        if (action === "findMove") {
            if (playoutsCount >= 3000) c_puct = 1.6;
            else if (playoutsCount >= 2000) c_puct = 1.5;
            else if (playoutsCount >= 1000) c_puct = 1.4;
            else c_puct = 1.25;

            if (!engine || engine.boardSize !== boardSize) {
                engine = new MCTSEngine(boardSize);
            }

            const game = new GoGame(boardSize, komi);
            for (const mv of moveHistory) game.playMove(mv.x, mv.y);

            const result = engine.search(game, playoutsCount, (simCompleted, rootNode, maxDepth) => {
                self.postMessage({
                    status: "telemetry",
                    telemetry: packageTelemetry(simCompleted, playoutsCount, rootNode, boardSize, maxDepth)
                });
            });

            const finalCoords = game.getCoords(result.bestMove);
            self.postMessage({
                status: "done",
                bestMove: finalCoords,
                telemetry: packageTelemetry(playoutsCount, playoutsCount, result.root, boardSize, result.maxDepth)
            });
        }
    };
}

function packageTelemetry(simsCompleted, totalSims, root, boardSize, maxDepth) {
    const candidates = [];
    const heatmap = new Float32Array(boardSize * boardSize);

    let totalChildVisits = 0;
    for (const child of root.children.values()) totalChildVisits += child.visits;

    for (const [mv, child] of root.children.entries()) {
        if (mv === -1) {
            candidates.push({ x: -1, y: -1, visits: child.visits, prior: child.prior, value: child.actionValue });
            continue;
        }
        const x = mv % boardSize;
        const y = Math.floor(mv / boardSize);
        heatmap[mv] = totalChildVisits > 0 ? child.visits / totalChildVisits : 0.0;
        if (child.visits > 0) candidates.push({ x, y, visits: child.visits, prior: child.prior, value: child.actionValue });
    }

    candidates.sort((a, b) => b.visits - a.visits);
    const winrate = (1.0 - root.actionValue) / 2.0;

    return {
        simsCompleted, totalSims, winrate,
        maxDepth: maxDepth || 0,
        candidates: candidates.slice(0, 5),
        heatmap: Array.from(heatmap)
    };
}

// Export for Node.js / browser
if (typeof global !== 'undefined') {
    global.MCTSEngine = MCTSEngine;
    global.MCTSNode = MCTSNode;
    global.AlphaZeroSurrogate = AlphaZeroSurrogate;
    global.RolloutEngine = RolloutEngine;
} else if (typeof window !== 'undefined') {
    window.MCTSEngine = MCTSEngine;
    window.MCTSNode = MCTSNode;
    window.AlphaZeroSurrogate = AlphaZeroSurrogate;
    window.RolloutEngine = RolloutEngine;
}
