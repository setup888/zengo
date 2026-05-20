/**
 * nn-engine.js
 * KataGo Neural Network Engine for ZenGo.
 * Uses TensorFlow.js to run a pre-trained b10c128 KataGo model in the browser.
 * Input encoding matches kata-model-js reference implementation exactly.
 */

class NNEngine {
    constructor() {
        this.model = null;
        this.ready = false;
    }

    /**
     * Load the KataGo TF.js model from local path
     */
    async loadModel(modelPath = 'model/b10c128/model.json') {
        try {
            console.log('[NNEngine] Loading KataGo b10c128 model...');
            this.model = await tf.loadGraphModel(modelPath);
            this.ready = true;
            console.log('[NNEngine] Model loaded successfully. Backend:', tf.getBackend());
            return true;
        } catch (err) {
            console.error('[NNEngine] Failed to load model:', err);
            this.ready = false;
            return false;
        }
    }

    /**
     * Encode board position into KataGo input tensors.
     * Follows kata-model-js reference implementation exactly.
     *
     * @param {GoGame} game - Current game state
     * @param {number} actualSize - Actual board size (9, 13, or 19)
     * @param {number} aiColor - Which color the AI is playing (BLACK or WHITE)
     * @returns {{ binInputs: tf.Tensor, globalInputs: tf.Tensor }}
     */
    encodePosition(game, actualSize, aiColor) {
        const N = 19;
        const CH = 22;
        const bin = new Float32Array(N * N * CH);
        const global = new Float32Array(19);

        // KataGo perspective: katago = AI color, player = human color
        const katago = aiColor;
        const player = (aiColor === BLACK) ? WHITE : BLACK;

        // Offset for centering smaller boards in 19x19
        const off = Math.floor((N - actualSize) / 2);

        // Pre-compute liberty counts per group
        // Reference counts liberties for BLACK and WHITE independently per square
        const libsBlack = this._computeColorLibertyMap(game, actualSize, BLACK);
        const libsWhite = this._computeColorLibertyMap(game, actualSize, WHITE);

        for (let ay = 0; ay < actualSize; ay++) {
            for (let ax = 0; ax < actualSize; ax++) {
                const sq = ay * actualSize + ax;
                const px = ax + off;
                const py = ay + off;
                const idx19 = py * N + px;
                const base = idx19 * CH;

                const cell = game.board[sq];

                // Ch 0: all 1s (board mask)
                bin[base + 0] = 1.0;

                // Ch 1: katago (AI) stones
                if (cell === katago) bin[base + 1] = 1.0;

                // Ch 2: player (human) stones
                if (cell === player) bin[base + 2] = 1.0;

                // Ch 3-5: liberty features for occupied positions
                if (cell !== EMPTY) {
                    const lb = (cell === BLACK) ? libsBlack[sq] : libsWhite[sq];
                    if (lb === 1) bin[base + 3] = 1.0;
                    if (lb === 2) bin[base + 4] = 1.0;
                    if (lb === 3) bin[base + 5] = 1.0;
                }
            }
        }

        // Ch 6: Ko point (not tracked explicitly in GoGame, skip for now)

        // Ch 9-13: Move history (alternating player/katago perspective)
        // Reference pattern: ch9 = most recent PLAYER move, ch10 = 2nd most recent KATAGO move, etc.
        const history = game.moveHistory;
        const moveIdx = history.length - 1;

        // Walk back through history matching the alternating pattern
        let histPos = moveIdx;
        const expectedColors = [player, katago, player, katago, player]; // ch9, ch10, ch11, ch12, ch13

        for (let ch = 0; ch < 5; ch++) {
            if (histPos < 0) break;
            const mv = history[histPos];
            if (mv.color !== expectedColors[ch]) break; // Pattern broken

            if (mv.pass) {
                global[ch] = 1.0; // Pass flag in global inputs
            } else if (mv.x >= 0 && mv.y >= 0) {
                const px = mv.x + off;
                const py = mv.y + off;
                if (px >= 0 && px < N && py >= 0 && py < N) {
                    const idx19 = py * N + px;
                    bin[idx19 * CH + (9 + ch)] = 1.0;
                }
            }
            histPos--;
        }

        // Global input index 5: selfKomi / 20.0
        // Reference: WHITE => komi+1, BLACK => -komi
        const komi = game.komi || 6.5;
        const selfKomi = (katago === WHITE) ? (komi + 1) : (-komi);
        global[5] = selfKomi / 20.0;

        const binInputs = tf.tensor(bin, [1, N * N, CH], 'float32');
        const globalInputs = tf.tensor(global, [1, 19], 'float32');

        return { binInputs, globalInputs };
    }

    /**
     * Compute liberty count for groups of a specific color
     */
    _computeColorLibertyMap(game, size, color) {
        const libertyMap = new Int32Array(size * size);
        const visited = new Uint8Array(size * size);

        for (let i = 0; i < size * size; i++) {
            if (game.board[i] !== color || visited[i]) continue;

            const group = [];
            const liberties = new Set();
            const queue = [i];
            const inQueue = new Uint8Array(size * size);
            inQueue[i] = 1;

            while (queue.length > 0) {
                const pos = queue.shift();
                group.push(pos);
                visited[pos] = 1;

                const x = pos % size;
                const y = Math.floor(pos / size);
                if (x > 0 && !inQueue[pos - 1]) {
                    const nb = pos - 1;
                    if (game.board[nb] === EMPTY) liberties.add(nb);
                    else if (game.board[nb] === color) { inQueue[nb] = 1; queue.push(nb); }
                }
                if (x < size - 1 && !inQueue[pos + 1]) {
                    const nb = pos + 1;
                    if (game.board[nb] === EMPTY) liberties.add(nb);
                    else if (game.board[nb] === color) { inQueue[nb] = 1; queue.push(nb); }
                }
                if (y > 0 && !inQueue[pos - size]) {
                    const nb = pos - size;
                    if (game.board[nb] === EMPTY) liberties.add(nb);
                    else if (game.board[nb] === color) { inQueue[nb] = 1; queue.push(nb); }
                }
                if (y < size - 1 && !inQueue[pos + size]) {
                    const nb = pos + size;
                    if (game.board[nb] === EMPTY) liberties.add(nb);
                    else if (game.board[nb] === color) { inQueue[nb] = 1; queue.push(nb); }
                }
            }

            const libCount = liberties.size;
            for (const pos of group) {
                libertyMap[pos] = libCount;
            }
        }

        return libertyMap;
    }

    /**
     * Run neural network inference and return policy + value
     *
     * @param {GoGame} game - Current game state
     * @param {number} actualSize - Board size (9, 13, 19)
     * @param {number} aiColor - AI's stone color
     * @returns {{ flatPolicy: Float32Array, scoreLead: number }}
     */
    async predict(game, actualSize, aiColor) {
        if (!this.ready) throw new Error('Model not loaded');

        const { binInputs, globalInputs } = this.encodePosition(game, actualSize, aiColor);

        try {
            const results = await this.model.executeAsync({
                'swa_model/bin_inputs': binInputs,
                'swa_model/global_inputs': globalInputs
            });

            // Reference uses results[1] for policy, results[2] for scores
            // Policy shape: [1, 2, 362] - flatten to [724], use indices 0-361
            // Scores: results[2].dataSync() => flatScores[2]*20 = scoreLead
            const policyTensor = results[1].reshape([-1]);
            const flatPolicy = await policyTensor.array();

            const scores = results[2];
            const flatScores = scores.dataSync();

            // Score lead: flatScores[2] * 20 (from reference)
            const scoreLead = (flatScores.length > 2) ? flatScores[2] * 20.0 : 0.0;

            // Clean up
            binInputs.dispose();
            globalInputs.dispose();
            for (const t of results) t.dispose();

            return { flatPolicy, scoreLead };
        } catch (err) {
            binInputs.dispose();
            globalInputs.dispose();
            throw err;
        }
    }

    /**
     * Extract legal candidate moves from flat policy array
     */
    _extractCandidates(flatPolicy, game, actualSize, maxCandidates = 30) {
        const N = 19;
        const off = Math.floor((N - actualSize) / 2);

        const policyWithIdx = [];
        for (let i = 0; i < 362; i++) {
            policyWithIdx.push({ idx: i, value: flatPolicy[i] });
        }
        policyWithIdx.sort((a, b) => b.value - a.value);

        const candidates = [];
        for (let i = 0; i < policyWithIdx.length && candidates.length < maxCandidates; i++) {
            const { idx, value } = policyWithIdx[i];

            if (idx >= 361) {
                candidates.push({ x: -1, y: -1, prior: value, visits: 0, searchValue: 0 });
                continue;
            }

            const row19 = Math.floor(idx / N);
            const col19 = idx % N;
            const ax = col19 - off;
            const ay = row19 - off;

            if (ax < 0 || ax >= actualSize || ay < 0 || ay >= actualSize) continue;

            const actualIdx = ay * actualSize + ax;
            if (game.board[actualIdx] !== EMPTY) continue;
            const testResult = game.playMove(ax, ay, true);
            if (!testResult.success) continue;

            candidates.push({ x: ax, y: ay, prior: value, visits: 0, searchValue: 0 });
        }
        return candidates;
    }

    /**
     * Get the best move with configurable search depth.
     * depth=0: Pure policy argmax (instant)
     * depth=1: 1-ply lookahead - play each top candidate, evaluate with NN
     * depth=2: 2-ply lookahead - play candidate, opponent best response, evaluate
     *
     * @param {GoGame} game - Current game state
     * @param {number} actualSize - Board size (9, 13, 19)
     * @param {number} aiColor - AI's stone color
     * @param {number} searchDepth - 0, 1, or 2
     * @param {number} breadth - Number of top candidates to evaluate per ply
     * @param {Function} onProgress - Optional callback for telemetry updates
     * @returns {{ move: {x, y}, candidates: Array, scoreLead: number, winrate: number, inferenceTimeMs: number, evals: number }}
     */
    async getBestMove(game, actualSize, aiColor, searchDepth = 0, breadth = 5, onProgress = null) {
        const startTime = performance.now();
        let totalEvals = 0;

        // Step 1: Root evaluation - get policy and score
        const { flatPolicy, scoreLead: rootScore } = await this.predict(game, actualSize, aiColor);
        totalEvals++;

        const candidates = this._extractCandidates(flatPolicy, game, actualSize, breadth * 3);
        const oppColor = (aiColor === BLACK) ? WHITE : BLACK;

        if (searchDepth === 0 || candidates.length <= 1) {
            // Pure policy: pick the top legal candidate
            const best = candidates.find(c => c.x >= 0) || candidates[0] || { x: -1, y: -1 };
            for (const c of candidates) { c.searchValue = c.prior; c.value = rootScore; c.visits = 1; }
            const winrate = 1.0 / (1.0 + Math.exp(-rootScore * 0.3));
            return {
                move: { x: best.x, y: best.y },
                candidates: candidates.slice(0, 10),
                scoreLead: rootScore,
                winrate,
                inferenceTimeMs: performance.now() - startTime,
                evals: totalEvals
            };
        }

        // Step 2: 1-ply lookahead
        const evalCandidates = candidates.filter(c => c.x >= 0).slice(0, breadth);

        for (let i = 0; i < evalCandidates.length; i++) {
            const cand = evalCandidates[i];
            const clone = game.clone();
            clone.playMove(cand.x, cand.y);

            // Evaluate from opponent's perspective
            const { flatPolicy: oppPolicy, scoreLead: oppScore } = await this.predict(clone, actualSize, oppColor);
            totalEvals++;

            if (searchDepth === 1) {
                // 1-ply: AI's advantage = negative of opponent's score lead
                cand.searchValue = -oppScore;
                cand.value = -oppScore;
                cand.visits = totalEvals;
            } else {
                // 2-ply: find opponent's best response, then evaluate that position
                const oppCandidates = this._extractCandidates(oppPolicy, clone, actualSize, Math.ceil(breadth / 2));
                const oppBoardMoves = oppCandidates.filter(c => c.x >= 0);

                let bestCounterScore = oppScore; // Default: opponent doesn't improve
                if (oppBoardMoves.length > 0) {
                    // Evaluate opponent's top responses
                    const oppEvalCount = Math.min(oppBoardMoves.length, Math.ceil(breadth / 2));
                    let worstForUs = -Infinity; // Opponent picks move worst for us (best for them)

                    for (let j = 0; j < oppEvalCount; j++) {
                        const oppMove = oppBoardMoves[j];
                        const clone2 = clone.clone();
                        clone2.playMove(oppMove.x, oppMove.y);

                        // Evaluate from AI's perspective again
                        const { scoreLead: afterScore } = await this.predict(clone2, actualSize, aiColor);
                        totalEvals++;

                        // Opponent wants to maximize their advantage (minimize our score)
                        if (-afterScore > worstForUs) {
                            worstForUs = -afterScore;
                            bestCounterScore = afterScore;
                        }
                    }
                }

                // After opponent's best response, this is our resulting position value
                cand.searchValue = bestCounterScore;
                cand.value = bestCounterScore;
                cand.visits = totalEvals;
            }

            // Progress callback
            if (onProgress) {
                onProgress(i + 1, evalCandidates.length, totalEvals, cand);
            }
        }

        // Sort by search value (best position for AI)
        evalCandidates.sort((a, b) => b.searchValue - a.searchValue);

        const bestMove = evalCandidates[0] || { x: -1, y: -1 };
        const bestScore = evalCandidates[0] ? evalCandidates[0].searchValue : rootScore;
        const winrate = 1.0 / (1.0 + Math.exp(-bestScore * 0.3));

        // Merge search results back into full candidate list for display
        const displayCandidates = evalCandidates.map(c => ({
            x: c.x, y: c.y,
            prior: c.prior,
            visits: c.visits,
            value: c.searchValue
        }));

        return {
            move: { x: bestMove.x, y: bestMove.y },
            candidates: displayCandidates.slice(0, 10),
            scoreLead: bestScore,
            winrate,
            inferenceTimeMs: performance.now() - startTime,
            evals: totalEvals
        };
    }
}

// Export for use in main.js
window.NNEngine = NNEngine;
