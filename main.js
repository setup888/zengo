/**
 * main.js
 * ZenGo Go Web App orchestrator.
 * Handles Canvas rendering, hover states, stone placement sounds, Web Worker
 * communication, and real-time AlphaZero MCTS telemetry visualization.
 */

// Global App States
let game = null;
let playerColor = BLACK; // Default is Black (Human)
let aiColor = WHITE;
let playoutsCount = 400; // Default MCTS simulations
let selectedSize = 9; // Default 9x9

let aiWorker = null;
let isAiThinking = false;
let heatmapEnabled = true;
let soundEnabled = true;
let heatmapData = null;
let hoverCoords = null; // {x, y}

// Neural Network Engine
let nnEngine = null;
let nnReady = false;

// Self-healing safeguards
let aiWatchdogTimer = null;
let aiRetryCount = 0;
const MAX_AI_RETRIES = 2;
const WATCHDOG_TIMEOUT_MS = 120000; // 120 seconds (full rollout MCTS needs more time for high playout counts)

// Audio reference
const audio = window.StoneAudio;

// DOM Elements
const canvas = document.getElementById("go-board-canvas");
const ctx = canvas.getContext("2d");
const boardContainer = document.getElementById("board-container");
const boardThinkingGlow = document.getElementById("board-thinking-glow");

const setupOverlay = document.getElementById("setup-overlay");
const rulesOverlay = document.getElementById("rules-overlay");
const resultOverlay = document.getElementById("result-overlay");

const btnStartGame = document.getElementById("btn-start-game");
const btnRulesInfo = document.getElementById("btn-rules-info");
const btnCloseRules = document.getElementById("btn-close-rules");
const btnNewGame = document.getElementById("btn-new-game");
const btnExportSgf = document.getElementById("btn-export-sgf");
const btnResetGame = document.getElementById("btn-reset-game");

const btnPass = document.getElementById("btn-pass");
const btnUndo = document.getElementById("btn-undo");
const btnResign = document.getElementById("btn-resign");

const toggleHeatmap = document.getElementById("toggle-heatmap");
const toggleSound = document.getElementById("toggle-sound");

const turnColorDot = document.getElementById("turn-color-dot");
const currentTurnText = document.getElementById("current-turn-text");
const capturesBlackEl = document.getElementById("captures-black");
const capturesWhiteEl = document.getElementById("captures-white");
const moveLogBox = document.getElementById("move-log-box");

const coordinateTracker = document.getElementById("coordinate-tracker");
const lastMoveLabel = document.getElementById("last-move-label");

const thinkingPulse = document.getElementById("thinking-pulse");
const winratePct = document.getElementById("winrate-pct");
const winrateGaugeFill = document.getElementById("winrate-gauge-fill");
const metricSims = document.getElementById("metric-sims");
const metricDepth = document.getElementById("metric-depth");
const metricSpeed = document.getElementById("metric-speed");
const candidatesTbody = document.getElementById("candidates-tbody");
const workerConsole = document.getElementById("worker-console");

// Standard Go board coordinate letters (Skipping "I" to avoid confusion with "1")
const COORD_LETTERS = "ABCDEFGHJKLMNOPQRSTUVWXYZ";

// Initialize App
window.addEventListener("DOMContentLoaded", async () => {
    initSettingsListeners();
    initGameControlsListeners();
    initCanvasEvents();

    // Load KataGo Neural Network model
    try {
        nnEngine = new NNEngine();
        const loadingMsg = document.createElement('div');
        loadingMsg.id = 'nn-loading-indicator';
        loadingMsg.style.cssText = 'position:fixed;bottom:20px;right:20px;background:rgba(0,0,0,0.85);color:#0f0;padding:12px 20px;border-radius:8px;font-size:14px;z-index:9999;font-family:monospace;';
        loadingMsg.textContent = 'KataGo NN Model loading...';
        document.body.appendChild(loadingMsg);

        nnReady = await nnEngine.loadModel('model/b10c128/model.json');
        if (nnReady) {
            loadingMsg.textContent = 'KataGo NN Model ready! (WebGL)';
            loadingMsg.style.color = '#0f0';
            setTimeout(() => loadingMsg.remove(), 3000);
            console.log('[ZenGo] KataGo NN engine loaded successfully');
        } else {
            loadingMsg.textContent = 'NN load failed - using MCTS fallback';
            loadingMsg.style.color = '#f80';
            setTimeout(() => loadingMsg.remove(), 5000);
        }
    } catch (e) {
        console.warn('[ZenGo] NN engine init failed, falling back to MCTS:', e);
        nnReady = false;
    }
});

/**
 * Configure Settings listeners in Setup drawer
 */
function initSettingsListeners() {
    // 1. Board size selector
    const sizeBtns = document.querySelectorAll("#size-selector .btn-select");
    sizeBtns.forEach(btn => {
        btn.addEventListener("click", () => {
            sizeBtns.forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            selectedSize = parseInt(btn.dataset.size);
        });
    });

    // 2. Color selector
    const colorBtns = document.querySelectorAll("#color-selector .btn-select");
    colorBtns.forEach(btn => {
        btn.addEventListener("click", () => {
            colorBtns.forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            const colorStr = btn.dataset.color;
            if (colorStr === "black") playerColor = BLACK;
            else if (colorStr === "white") playerColor = WHITE;
            else playerColor = "random"; // Determined at start
        });
    });

    // 3. Difficulty selector
    const diffBtns = document.querySelectorAll("#difficulty-selector .btn-select");
    diffBtns.forEach(btn => {
        btn.addEventListener("click", () => {
            diffBtns.forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            playoutsCount = parseInt(btn.dataset.playouts);
        });
    });

    // 4. Start Game
    btnStartGame.addEventListener("click", startNewGame);

    // Rules Overlay
    btnRulesInfo.addEventListener("click", () => rulesOverlay.classList.remove("hidden"));
    btnCloseRules.addEventListener("click", () => rulesOverlay.classList.add("hidden"));
}

/**
 * Configure Game HUD Controls listeners
 */
function initGameControlsListeners() {
    btnPass.addEventListener("click", () => {
        if (isAiThinking || game.gameOver) return;
        game.playMove(-1, -1);
        audio.playStonePlacement();
        updateGameUI();
        logMove(-1, -1, game.opponent(game.turn), true);
        checkGameStatus();
        if (!game.gameOver) triggerAiMove();
    });

    btnUndo.addEventListener("click", () => {
        if (isAiThinking) return;
        
        // Undo twice (AI move + human move) to keep same player turn
        let undone = game.undo();
        if (undone) {
            // If the AI just played and we undone, we might need to undo again to clear the human's last move
            if (game.turn !== playerColor) {
                game.undo();
            }
            heatmapData = null;
            updateGameUI();
            logConsole("System", "一手戻しました。");
            reconstructMoveLog();
        } else {
            logConsole("System", "戻せる手がありません。");
        }
    });

    btnResign.addEventListener("click", () => {
        if (isAiThinking || game.gameOver) return;
        if (confirm("本当に投了しますか？")) {
            game.gameOver = true;
            const opp = game.opponent(playerColor);
            const winnerName = opp === BLACK ? "黒（AI）" : "白（AI）";
            
            document.getElementById("result-title").innerText = "対局終了 (投了)";
            document.getElementById("result-winner-text").innerText = `${winnerName}の中押し勝ち`;
            document.getElementById("result-detail").innerText = "プレイヤーの投了による決着です。";
            
            // Calculate score for display
            const scoring = game.calculateScore();
            document.getElementById("result-black-score").innerText = scoring.blackScore.toFixed(1);
            document.getElementById("result-white-score").innerText = scoring.whiteScore.toFixed(1);
            
            resultOverlay.classList.remove("hidden");
        }
    });

    btnResetGame.addEventListener("click", () => {
        if (confirm("対局を最初からリセットしますか？")) {
            if (aiWorker) {
                aiWorker.terminate();
                aiWorker = null;
            }
            isAiThinking = false;
            setupOverlay.classList.remove("hidden");
            resultOverlay.classList.add("hidden");
        }
    });

    btnNewGame.addEventListener("click", () => {
        resultOverlay.classList.add("hidden");
        setupOverlay.classList.remove("hidden");
    });

    btnExportSgf.addEventListener("click", () => {
        if (!game) return;
        const sgfContent = game.toSGF();
        const blob = new Blob([sgfContent], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `zengo_match_${selectedSize}x${selectedSize}.sgf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        logConsole("System", "SGF棋譜ファイルをダウンロードしました。");
    });

    // Toggles
    toggleHeatmap.addEventListener("change", (e) => {
        heatmapEnabled = e.target.checked;
        drawBoard();
    });

    toggleSound.addEventListener("change", (e) => {
        soundEnabled = e.target.checked;
        audio.toggle(soundEnabled);
    });
}

class FallbackWorker {
    constructor() {
        this.onmessage = null;
        this.onerror = null;
        this.engine = null;
    }

    postMessage(data) {
        const { action, boardSize, komi, moveHistory, playoutsCount } = data;

        if (action === "findMove") {
            // Reconstruct game state safely
            let gameInstance = null;
            try {
                const GoGameClass = window.GoGame || (typeof GoGame !== 'undefined' ? GoGame : null);
                if (!GoGameClass) {
                    throw new Error("GoGame class not loaded in window scope.");
                }
                gameInstance = new GoGameClass(boardSize, komi);
                for (const mv of moveHistory) {
                    gameInstance.playMove(mv.x, mv.y);
                }
            } catch (setupErr) {
                console.error("Failed to setup GoGame inside FallbackWorker:", setupErr);
                // Trigger immediate emergency move since we can't even reconstruct game state
                this.executeEmergencyMove(null, boardSize);
                return;
            }

            // Use setTimeout to allow UI to update with "thinking" state
            setTimeout(() => {
                try {
                    const MCTSEngineClass = window.MCTSEngine || (typeof MCTSEngine !== 'undefined' ? MCTSEngine : null);
                    if (!MCTSEngineClass) {
                        throw new Error("MCTSEngine class not loaded in window scope.");
                    }

                    if (!this.engine || this.engine.boardSize !== boardSize) {
                        this.engine = new MCTSEngineClass(boardSize);
                    }

                    // Execute MCTS Search Asynchronously without blocking the main UI thread
                    this.engine.searchAsync(gameInstance, playoutsCount, (simCompleted, rootNode, maxDepth) => {
                        // Stream telemetry
                        if (this.onmessage) {
                            const telemetry = this.packageTelemetryFallback(simCompleted, playoutsCount, rootNode, boardSize, maxDepth);
                            this.onmessage({
                                data: {
                                    status: "telemetry",
                                    telemetry
                                }
                            });
                        }
                    }, (result) => {
                        // Search completed
                        const finalCoords = gameInstance.getCoords(result.bestMove);
                        if (this.onmessage) {
                            this.onmessage({
                                data: {
                                    status: "done",
                                    bestMove: finalCoords,
                                    telemetry: this.packageTelemetryFallback(playoutsCount, playoutsCount, result.root, boardSize, result.maxDepth)
                                }
                            });
                        }
                    });
                } catch (err) {
                    console.error("Error during MCTS search in FallbackWorker:", err);
                    // Fallback to Emergency Random Play if search failed
                    this.executeEmergencyMove(gameInstance, boardSize);
                }
            }, 50); // Small delay to let the UI render "AI thinking..."
        }
    }

    executeEmergencyMove(gameInstance, boardSize) {
        let bestMove = { x: -1, y: -1 }; // Default to pass
        
        try {
            if (gameInstance) {
                const legalMoves = gameInstance.getLegalMoves();
                if (legalMoves.length > 0) {
                    // Pick a random legal move (exclude pass if there are on-board moves, or just random)
                    // Prefer on-board moves if available
                    const onBoardMoves = legalMoves.filter(mv => mv !== -1);
                    const chosenIdx = onBoardMoves.length > 0 
                        ? onBoardMoves[Math.floor(Math.random() * onBoardMoves.length)]
                        : -1;
                    
                    if (chosenIdx !== -1) {
                        bestMove = gameInstance.getCoords(chosenIdx);
                    }
                }
            }
        } catch (emergencyErr) {
            console.error("Emergency move generation failed:", emergencyErr);
        }

        console.warn("Executing emergency recovery move:", bestMove);
        if (this.onmessage) {
            this.onmessage({
                data: {
                    status: "done",
                    bestMove: bestMove,
                    telemetry: {
                        simsCompleted: 0,
                        totalSims: 0,
                        winrate: 0.5,
                        candidates: [{ x: bestMove.x, y: bestMove.y, visits: 0, prior: 1.0, value: 0.0 }],
                        heatmap: new Array(boardSize * boardSize).fill(0)
                    }
                }
            });
        }
    }

    terminate() {
        // No-op for fallback
    }

    packageTelemetryFallback(simsCompleted, totalSims, root, boardSize, maxDepth) {
        const candidates = [];
        const heatmap = new Float32Array(boardSize * boardSize);

        let totalChildVisits = 0;
        for (const child of root.children.values()) {
            totalChildVisits += child.visits;
        }

        for (const [mv, child] of root.children.entries()) {
            if (mv === -1) {
                candidates.push({
                    x: -1,
                    y: -1,
                    visits: child.visits,
                    prior: child.prior,
                    value: child.actionValue
                });
                continue;
            }

            const x = mv % boardSize;
            const y = Math.floor(mv / boardSize);
            heatmap[mv] = totalChildVisits > 0 ? child.visits / totalChildVisits : 0.0;

            if (child.visits > 0) {
                candidates.push({
                    x,
                    y,
                    visits: child.visits,
                    prior: child.prior,
                    value: child.actionValue
                });
            }
        }

        candidates.sort((a, b) => b.visits - a.visits);
        const winrate = (1.0 - root.actionValue) / 2.0;

        return {
            simsCompleted,
            totalSims,
            winrate,
            maxDepth: maxDepth || 0,
            candidates: candidates.slice(0, 5),
            heatmap: Array.from(heatmap)
        };
    }
}

/**
 * Start New Game session with selected configurations
 */
function startNewGame() {
    setupOverlay.classList.add("hidden");

    // Handle Random Color selection
    if (playerColor === "random") {
        playerColor = Math.random() < 0.5 ? BLACK : WHITE;
    }
    aiColor = game ? game.opponent(playerColor) : (playerColor === BLACK ? WHITE : BLACK);

    game = new GoGame(selectedSize, 6.5);
    heatmapData = null;
    hoverCoords = null;
    isAiThinking = false;

    // Reset UI metrics
    metricSims.innerText = `0 / ${playoutsCount}`;
    metricDepth.innerText = "0";
    metricSpeed.innerText = "0 sims/s";
    winratePct.innerText = "50%";
    winrateGaugeFill.style.strokeDashoffset = "125.6";
    candidatesTbody.innerHTML = `
        <tr class="empty-row">
            <td colspan="4">AIの思考開始後にリアルタイム表示されます</td>
        </tr>
    `;

    // Terminate existing Web Worker and clear watchdogs
    clearAiWatchdog();
    aiRetryCount = 0;

    if (aiWorker) {
        aiWorker.terminate();
    }
    
    // Initialize Web Worker for MCTS background search with fallback logic
    try {
        aiWorker = new Worker("go-worker.js");
        initWorkerMessageListener();
        logConsole("System", "Web Worker is active.");
    } catch (e) {
        console.warn("Web Worker creation failed. Falling back to local execution mode.", e);
        aiWorker = new FallbackWorker();
        initWorkerMessageListener();
        logConsole("System", "ローカル実行フォールバック（ブラウザセキュリティによるWorker制限を検知しました。思考中に一時的なUIの硬直が発生する可能性があります）", "error-line");
    }

    // Clear logs
    moveLogBox.innerHTML = "";
    workerConsole.innerHTML = "";
    const engineLabel = (nnReady && nnEngine && nnEngine.ready) ? 'KataGo NN (b10c128)' : `MCTS ${playoutsCount}シミュレーション`;
    logConsole("System", `ZenGo対局室へようこそ！ 盤面: ${selectedSize}×${selectedSize}, AIエンジン: ${engineLabel}`);
    logConsole("System", `手番配置: あなたは ${playerColor === BLACK ? "黒番（先手）" : "白番（後手・コミ6.5）"} です。`);

    updateGameUI();

    // Trigger AI first move if human is White
    if (playerColor === WHITE) {
        triggerAiMove();
    }
}

/**
 * Handle Web Worker messages
 */
function initWorkerMessageListener() {
    aiWorker.onmessage = function(e) {
        const { status, telemetry, bestMove } = e.data;

        // Reset/Extend Watchdog Timer upon any active message (telemetry or done)
        resetAiWatchdog();

        if (status === "telemetry") {
            // Update MCTS real-time HUD
            updateMctsHUD(telemetry);
            
            // Draw board with heatmap overlay if enabled
            if (heatmapEnabled && telemetry.heatmap) {
                heatmapData = telemetry.heatmap;
                drawBoard();
            }
        } else if (status === "done") {
            // Clear Watchdog Timer as search completed successfully
            clearAiWatchdog();
            aiRetryCount = 0; // Reset retry counter on success
            
            // AI decided on move
            isAiThinking = false;
            
            const { x, y } = bestMove;
            const res = game.playMove(x, y);

            if (res.success) {
                audio.playStonePlacement();
                logConsole("AI", `思考終了。着手: ${getReadableCoordinate(x, y, selectedSize)} (Playouts: ${telemetry.simsCompleted}, Winrate: ${(telemetry.winrate * 100).toFixed(1)}%)`);
                logMove(x, y, aiColor, x === -1 && y === -1);
            } else {
                logConsole("AI Error", `着手失敗: ${res.reason}. パスを実行します。`);
                game.playMove(-1, -1);
                logMove(-1, -1, aiColor, true);
            }

            heatmapData = null;
            updateGameUI();
            checkGameStatus();
        }
    };

    aiWorker.onerror = function(err) {
        console.error("Worker Error:", err);
        clearAiWatchdog();
        
        aiRetryCount++;
        if (aiRetryCount > MAX_AI_RETRIES) {
            console.warn("Max AI retries exceeded. Executing emergency recovery play.");
            logConsole("System", "エラーが多発したため、緊急用のランダム着手を実行します。", "error-line");
            executeEmergencyMainThreadMove();
            return;
        }

        logConsole("Worker Error", `${err.message || "Web Worker execution failed."} - Falling back to local execution (Attempt ${aiRetryCount}/${MAX_AI_RETRIES})...`);
        
        // Dynamically switch to FallbackWorker
        aiWorker = new FallbackWorker();
        initWorkerMessageListener();
        
        // Reset thinking status and retry
        isAiThinking = false;
        triggerAiMove();
    };
}

/**
 * Invoke AI move - uses Neural Network if available, falls back to MCTS Worker
 */
function triggerAiMove() {
    if (game.gameOver || isAiThinking) return;

    isAiThinking = true;
    heatmapData = null;

    // UI animations
    boardThinkingGlow.className = "thinking-overlay thinking";
    thinkingPulse.classList.add("active");
    turnColorDot.className = "indicator-dot ai-thinking";
    currentTurnText.innerText = "AIが思考しています";

    // Use Neural Network if available
    if (nnReady && nnEngine && nnEngine.ready) {
        thinkingPulse.innerText = "KataGo NN推論中...";
        logConsole("AI", "KataGo ニューラルネットワーク推論中...");
        triggerNNMove();
    } else {
        thinkingPulse.innerText = "AI思考中...";
        logConsole("AI", `思考中... (${playoutsCount}シミュレーションを展開中)`);
        triggerMCTSMove();
    }
}

/**
 * Neural Network based move selection with configurable search depth.
 * Difficulty mapping:
 *   100  → depth 0, pure policy (instant)
 *   400  → depth 1, breadth 5  (1-ply lookahead)
 *   1000 → depth 1, breadth 8
 *   2000 → depth 2, breadth 5  (2-ply lookahead)
 *   3000 → depth 2, breadth 8
 */
async function triggerNNMove() {
    try {
        // Map playout count to NN search params
        let searchDepth, breadth;
        if (playoutsCount <= 100) { searchDepth = 0; breadth = 1; }
        else if (playoutsCount <= 400) { searchDepth = 1; breadth = 5; }
        else if (playoutsCount <= 1000) { searchDepth = 1; breadth = 8; }
        else if (playoutsCount <= 2000) { searchDepth = 2; breadth = 5; }
        else { searchDepth = 2; breadth = 8; }

        const depthLabel = searchDepth === 0 ? 'Policy直感' : `${searchDepth}手読み×${breadth}候補`;
        logConsole("AI", `KataGo ${depthLabel} 探索中...`);

        const result = await nnEngine.getBestMove(game, selectedSize, aiColor, searchDepth, breadth,
            // Progress callback for telemetry during search
            (done, total, evals, lastCand) => {
                thinkingPulse.innerText = `探索中... ${done}/${total}`;
                const coordStr = lastCand.x >= 0 ? getReadableCoordinate(lastCand.x, lastCand.y, selectedSize) : 'パス';
                logConsole("AI", `  候補 ${coordStr}: 評価値 ${lastCand.searchValue.toFixed(1)}`);
            }
        );

        const { move, candidates, scoreLead, winrate, inferenceTimeMs, evals } = result;

        // Build heatmap from candidates
        const heatmap = new Float32Array(selectedSize * selectedSize);
        let maxPrior = 0;
        for (const c of candidates) {
            if (c.x >= 0 && c.y >= 0) maxPrior = Math.max(maxPrior, c.prior);
        }
        for (const c of candidates) {
            if (c.x >= 0 && c.y >= 0) {
                heatmap[c.y * selectedSize + c.x] = maxPrior > 0 ? c.prior / maxPrior : 0;
            }
        }

        // Update telemetry HUD
        const nnTelemetry = {
            simsCompleted: evals,
            totalSims: evals,
            winrate: winrate,
            maxDepth: searchDepth,
            candidates: candidates.map(c => ({
                x: c.x, y: c.y,
                visits: c.visits || 1,
                prior: c.prior,
                value: c.value || scoreLead
            })),
            heatmap: Array.from(heatmap)
        };

        updateMctsHUD(nnTelemetry);
        metricSims.innerText = `NN ×${evals}回推論`;
        metricDepth.innerText = `${scoreLead.toFixed(1)}目`;
        metricSpeed.innerText = `${inferenceTimeMs.toFixed(0)}ms`;

        if (heatmapEnabled) {
            heatmapData = Array.from(heatmap);
            drawBoard();
        }

        // Apply the move
        isAiThinking = false;

        const { x, y } = move;
        const res = game.playMove(x, y);

        if (res.success) {
            audio.playStonePlacement();
            const coordStr = (x === -1) ? "パス" : getReadableCoordinate(x, y, selectedSize);
            logConsole("AI", `KataGo着手: ${coordStr} (${depthLabel}, Score: ${scoreLead.toFixed(1)}目, WR: ${(winrate * 100).toFixed(1)}%, ${inferenceTimeMs.toFixed(0)}ms, ${evals}evals)`);
            logMove(x, y, aiColor, x === -1 && y === -1);
        } else {
            logConsole("AI Error", `NN着手失敗: ${res.reason}. パスを実行します。`);
            game.playMove(-1, -1);
            logMove(-1, -1, aiColor, true);
        }

        heatmapData = null;
        updateGameUI();
        checkGameStatus();

    } catch (err) {
        console.error('[NNEngine] Inference failed, falling back to MCTS:', err);
        logConsole("System", "NN推論エラー。MCTSフォールバックを使用します。", "error-line");
        nnReady = false;
        isAiThinking = false;
        triggerAiMove();
    }
}

/**
 * MCTS Worker based move selection (fallback)
 */
function triggerMCTSMove() {
    // Start Watchdog Timer immediately
    resetAiWatchdog();

    // Extract move history to send to worker for state reconstruction
    const historyCoords = game.moveHistory.map(mv => ({ x: mv.x, y: mv.y }));

    try {
        aiWorker.postMessage({
            action: "findMove",
            boardSize: selectedSize,
            komi: game.komi,
            moveHistory: historyCoords,
            playoutsCount: playoutsCount
        });
    } catch (postErr) {
        console.error("Failed to postMessage to worker:", postErr);
        clearAiWatchdog();
        aiWorker.onerror(postErr);
    }
}

/**
 * Update HUD Telemetry panel
 */
function updateMctsHUD(telemetry) {
    // 1. Playouts completed
    metricSims.innerText = `${telemetry.simsCompleted} / ${telemetry.totalSims}`;
    
    // 2. Depth reached (estimate from logs or constant max)
    metricDepth.innerText = telemetry.maxDepth !== undefined ? telemetry.maxDepth : "0";

    // 3. Calculation speed
    const elapsedSeconds = 0.5; // estimated update slice
    const speed = Math.round(telemetry.simsCompleted / elapsedSeconds);
    metricSpeed.innerText = `${speed.toLocaleString()} sims/s`;

    // 4. Winrate Radial Gauge
    const wr = telemetry.winrate;
    const wrPct = Math.round(wr * 100);
    winratePct.innerText = `${wrPct}%`;

    // Animating circular dash offset (max is 251.2 representing 100%)
    const offset = 251.2 - (251.2 * wr);
    winrateGaugeFill.style.strokeDashoffset = offset;

    // 5. Candidates moves list
    candidatesTbody.innerHTML = "";
    if (telemetry.candidates && telemetry.candidates.length > 0) {
        telemetry.candidates.forEach(cand => {
            const tr = document.createElement("tr");
            const coordStr = cand.x === -1 ? "パス" : getReadableCoordinate(cand.x, cand.y, selectedSize);
            const visitsPct = Math.round((cand.visits / telemetry.simsCompleted) * 100);
            const priorPct = Math.round(cand.prior * 100);
            
            // Map value from [-1, 1] to [-100, 100] or Winrate %
            const valueWr = Math.round((1.0 - cand.value) / 2.0 * 100);

            tr.innerHTML = `
                <td>${coordStr}</td>
                <td>${cand.visits} <small>(${visitsPct}%)</small></td>
                <td>${priorPct}%</td>
                <td class="${valueWr >= 50 ? 'text-win' : 'text-lose'}">${valueWr}%</td>
            `;
            candidatesTbody.appendChild(tr);
        });
    } else {
        candidatesTbody.innerHTML = `
            <tr class="empty-row">
                <td colspan="4">探索候補手を収集中...</td>
            </tr>
        `;
    }
}

/**
 * Synchronize Core States and redraw elements
 */
function updateGameUI() {
    // Redraw Go board canvas
    drawBoard();

    // Turn indicator lights
    boardThinkingGlow.className = "thinking-overlay idles";
    thinkingPulse.classList.remove("active");

    const turn = game.turn;
    if (turn === BLACK) {
        turnColorDot.className = "indicator-dot black-turn";
        currentTurnText.innerText = playerColor === BLACK ? "あなたの番 (黒)" : "AIの番 (黒)";
    } else {
        turnColorDot.className = "indicator-dot white-turn";
        currentTurnText.innerText = playerColor === WHITE ? "あなたの番 (白)" : "AIの番 (白)";
    }

    // Capture Tallies
    capturesBlackEl.innerText = game.captures[BLACK];
    capturesWhiteEl.innerText = game.captures[WHITE];

    // Tracker indicators
    if (game.moveHistory.length > 0) {
        const last = game.moveHistory[game.moveHistory.length - 1];
        const coordText = last.pass ? "パス" : getReadableCoordinate(last.x, last.y, selectedSize);
        const playerStr = last.color === BLACK ? "黒" : "白";
        lastMoveLabel.innerText = `最終手: ${playerStr} ${coordText}`;
    } else {
        lastMoveLabel.innerText = `最終手: なし`;
    }
}

/**
 * Check if the game has ended (Double pass) and process winner
 */
function checkGameStatus() {
    if (game.gameOver) {
        const scoring = game.calculateScore();
        
        document.getElementById("result-black-score").innerText = scoring.blackScore.toFixed(1);
        document.getElementById("result-white-score").innerText = scoring.whiteScore.toFixed(1);
        
        let winnerStr = "";
        let details = "";
        const diff = Math.abs(scoring.blackScore - scoring.whiteScore);

        if (scoring.winner === BLACK) {
            winnerStr = "黒番の勝ち";
            details = `黒の総得点: ${scoring.blackScore.toFixed(1)}点、白の総得点: ${scoring.whiteScore.toFixed(1)}点 (コミ6.5含む)。黒の${diff.toFixed(1)}目勝ちです。`;
            document.getElementById("result-winner-text").className = "winner-glow black-winner-glow";
        } else {
            winnerStr = "白番の勝ち";
            details = `黒の総得点: ${scoring.blackScore.toFixed(1)}点、白の総得点: ${scoring.whiteScore.toFixed(1)}点 (コミ6.5含む)。白の${diff.toFixed(1)}目勝ちです。`;
            document.getElementById("result-winner-text").className = "winner-glow white-winner-glow";
        }

        document.getElementById("result-title").innerText = "対局終了 (終局)";
        document.getElementById("result-winner-text").innerText = winnerStr;
        document.getElementById("result-detail").innerText = details;

        resultOverlay.classList.remove("hidden");
        logConsole("System", `終局しました。勝者: ${winnerStr === "黒番の勝ち" ? "黒" : "白"} (${details})`);
    }
}

/**
 * Procedural Kaya wood grain canvas draw and elements rendering
 */
function drawBoard() {
    const width = canvas.width;
    const height = canvas.height;
    
    // 1. Clear with base warm Kaya Wood Tone
    ctx.fillStyle = "#e6b673"; 
    ctx.fillRect(0, 0, width, height);

    // 2. Draw dynamic organic wood grain lines
    ctx.strokeStyle = "rgba(139, 90, 43, 0.08)";
    ctx.lineWidth = 1.0;
    
    // Procedural lines mimicking wood fiber growth waves
    const lineSpacing = 6;
    for (let l = -50; l < width + 50; l += lineSpacing) {
        ctx.beginPath();
        for (let y = 0; y < height; y += 10) {
            // Apply sine wave offsets combined with light noise to create realistic waves
            const xOffset = Math.sin(y * 0.003 + l * 0.01) * 8 + Math.sin(y * 0.02) * 1.5;
            ctx.lineTo(l + xOffset, y);
        }
        ctx.stroke();
    }

    // 3. Draw a subtle edge boundary bevel shadow
    ctx.strokeStyle = "rgba(0, 0, 0, 0.15)";
    ctx.lineWidth = 2.0;
    ctx.strokeRect(10, 10, width - 20, height - 20);

    // Calculate grid metrics
    const margin = 35; // outer padding around intersections
    const boardArea = width - margin * 2;
    const step = boardArea / (selectedSize - 1);

    // 4. Draw Coordinates Letters along top/bottom margins and Numbers along sides
    ctx.fillStyle = "#3e2a14";
    ctx.font = "bold 11px 'Plus Jakarta Sans', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let i = 0; i < selectedSize; i++) {
        const letter = COORD_LETTERS[i];
        const num = selectedSize - i;
        const pos = margin + i * step;

        // X coordinate labels (letters)
        ctx.fillText(letter, pos, margin - 18);
        ctx.fillText(letter, pos, height - margin + 18);

        // Y coordinate labels (numbers)
        ctx.fillText(num.toString(), margin - 18, pos);
        ctx.fillText(num.toString(), width - margin + 18, pos);
    }

    // 5. Draw grid intersections lines
    ctx.strokeStyle = "#3e2a14";
    ctx.lineWidth = 1.0;

    for (let i = 0; i < selectedSize; i++) {
        const offset = margin + i * step;
        
        // Vertical lines
        ctx.beginPath();
        ctx.moveTo(offset, margin);
        ctx.lineTo(offset, height - margin);
        ctx.stroke();

        // Horizontal lines
        ctx.beginPath();
        ctx.moveTo(margin, offset);
        ctx.lineTo(width - margin, offset);
        ctx.stroke();
    }

    // 6. Draw Star Points (Hoshi) depending on Board sizes
    const starRadius = 3.5;
    ctx.fillStyle = "#3e2a14";

    const starCoordinates = getStarPoints(selectedSize);
    starCoordinates.forEach(coord => {
        const sx = margin + coord.x * step;
        const sy = margin + coord.y * step;
        ctx.beginPath();
        ctx.arc(sx, sy, starRadius, 0, Math.PI * 2);
        ctx.fill();
    });

    // 7. Render Heatmap Overlay if available and toggled active
    if (heatmapEnabled && heatmapData) {
        for (let i = 0; i < heatmapData.length; i++) {
            const val = heatmapData[i];
            if (val > 0.01) { // Only draw significant exploration branches
                const { x, y } = game.getCoords(i);
                const hx = margin + x * step;
                const hy = margin + y * step;

                // Glowing circular ring proportional to visit frequency
                const maxHeatRadius = step * 0.45;
                const heatRadius = Math.max(4, maxHeatRadius * Math.sqrt(val));
                
                // Color spectrum transition from cool violet to glowing cyan
                ctx.fillStyle = `hsla(${260 - val * 160}, 100%, 55%, 0.45)`;
                ctx.beginPath();
                ctx.arc(hx, hy, heatRadius, 0, Math.PI * 2);
                ctx.fill();

                ctx.strokeStyle = `hsla(${260 - val * 160}, 100%, 50%, 0.7)`;
                ctx.lineWidth = 1.5;
                ctx.stroke();

                // Draw visit percentages text
                ctx.fillStyle = "#ffffff";
                ctx.font = "bold 9px 'Share Tech Mono', monospace";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(`${Math.round(val * 100)}%`, hx, hy);
            }
        }
    }

    // 8. Render Played Stones
    const stoneRadius = step * 0.46;
    for (let i = 0; i < game.board.length; i++) {
        const cell = game.board[i];
        if (cell !== EMPTY) {
            const { x, y } = game.getCoords(i);
            const sx = margin + x * step;
            const sy = margin + y * step;
            draw3DStone(sx, sy, stoneRadius, cell);
        }
    }

    // 9. Highlight Last Played Move
    if (game.moveHistory.length > 0) {
        const lastMove = game.moveHistory[game.moveHistory.length - 1];
        if (!lastMove.pass) {
            const lx = margin + lastMove.x * step;
            const ly = margin + lastMove.y * step;

            // Simple hollow ring around stone center
            ctx.strokeStyle = lastMove.color === BLACK ? "#ffffff" : "#000000";
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.arc(lx, ly, 5, 0, Math.PI * 2);
            ctx.stroke();
        }
    }

    // 10. Draw Hover Preview stone for Active human player
    if (hoverCoords && !isAiThinking && !game.gameOver) {
        const { x, y } = hoverCoords;
        const hx = margin + x * step;
        const hy = margin + y * step;

        // Check if placement is legal
        const checkRes = game.playMove(x, y, true); // Simulate
        if (checkRes.success) {
            ctx.save();
            ctx.globalAlpha = 0.45; // Translucent preview
            draw3DStone(hx, hy, stoneRadius, playerColor);
            ctx.restore();

            // Glow coordinate intersection
            ctx.strokeStyle = playerColor === BLACK ? "rgba(0,0,0,0.5)" : "rgba(255,255,255,0.7)";
            ctx.lineWidth = 1.0;
            ctx.beginPath();
            ctx.arc(hx, hy, stoneRadius + 3, 0, Math.PI * 2);
            ctx.stroke();
        } else {
            // Draw red block cross on invalid intersections
            ctx.strokeStyle = "rgba(255, 0, 0, 0.7)";
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.moveTo(hx - 5, hy - 5); ctx.lineTo(hx + 5, hy + 5);
            ctx.moveTo(hx + 5, hy - 5); ctx.lineTo(hx - 5, hy + 5);
            ctx.stroke();
        }
    }
}

/**
 * Synthesize rich 3D realistic rendering for Stones
 */
function draw3DStone(x, y, radius, color) {
    ctx.save();

    // Drop Shadow for 3D depth
    ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 2.5;
    ctx.shadowOffsetY = 3.5;

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    // Remove shadows for gradient fillings
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;

    // Shell vs Slate material properties (Radial highlight offsets)
    const grad = ctx.createRadialGradient(
        x - radius * 0.25, 
        y - radius * 0.25, 
        radius * 0.05, 
        x, 
        y, 
        radius
    );

    if (color === BLACK) {
        grad.addColorStop(0, "#444b54");
        grad.addColorStop(0.3, "#212429");
        grad.addColorStop(1, "#0a0c0e");
        ctx.fillStyle = grad;
    } else {
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.5, "#f3f5f8");
        grad.addColorStop(0.9, "#dcdfe6");
        grad.addColorStop(1, "#bcc0cb");
        ctx.fillStyle = grad;
        
        // Fine soft ring bevel border on white stones
        ctx.strokeStyle = "rgba(0, 0, 0, 0.12)";
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
}

/**
 * Handle Canvas Mouse coordinates mapping
 */
function initCanvasEvents() {
    canvas.addEventListener("mousemove", (e) => {
        if (!game || isAiThinking || game.gameOver) {
            hoverCoords = null;
            return;
        }

        const rect = canvas.getBoundingClientRect();
        
        // Scale coordinate mapping depending on backing Canvas resolution
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
        
        const mouseX = (e.clientX - rect.left) * scaleX;
        const mouseY = (e.clientY - rect.top) * scaleY;

        const margin = 35;
        const boardArea = canvas.width - margin * 2;
        const step = boardArea / (selectedSize - 1);

        // Map mouse coordinates to closest intersection
        const gridX = Math.round((mouseX - margin) / step);
        const gridY = Math.round((mouseY - margin) / step);

        if (gridX >= 0 && gridX < selectedSize && gridY >= 0 && gridY < selectedSize) {
            if (!hoverCoords || hoverCoords.x !== gridX || hoverCoords.y !== gridY) {
                hoverCoords = { x: gridX, y: gridY };
                coordinateTracker.innerText = `交点: ${getReadableCoordinate(gridX, gridY, selectedSize)}`;
                drawBoard();
            }
        } else {
            if (hoverCoords !== null) {
                hoverCoords = null;
                coordinateTracker.innerText = "交点: --";
                drawBoard();
            }
        }
    });

    canvas.addEventListener("mouseleave", () => {
        hoverCoords = null;
        coordinateTracker.innerText = "交点: --";
        drawBoard();
    });

    canvas.addEventListener("click", () => {
        if (!game || isAiThinking || game.gameOver || !hoverCoords) return;

        const { x, y } = hoverCoords;
        const res = game.playMove(x, y);

        if (res.success) {
            audio.playStonePlacement();
            logConsole("User", `石を着手: ${getReadableCoordinate(x, y, selectedSize)}`);
            logMove(x, y, playerColor, false);
            
            hoverCoords = null;
            updateGameUI();
            checkGameStatus();

            if (!game.gameOver) {
                // Kick off MCTS worker
                triggerAiMove();
            }
        } else {
            logConsole("System", `着手禁止: ${res.reason}`, "error-line");
        }
    });
}

/**
 * Return star points coordinates array
 */
function getStarPoints(size) {
    if (size === 9) {
        return [
            { x: 2, y: 2 }, { x: 2, y: 6 },
            { x: 6, y: 2 }, { x: 6, y: 6 },
            { x: 4, y: 4 }
        ];
    } else if (size === 13) {
        return [
            { x: 3, y: 3 }, { x: 3, y: 9 },
            { x: 9, y: 3 }, { x: 9, y: 9 },
            { x: 6, y: 6 }
        ];
    } else { // 19x19
        return [
            { x: 3, y: 3 }, { x: 3, y: 9 }, { x: 3, y: 15 },
            { x: 9, y: 3 }, { x: 9, y: 9 }, { x: 9, y: 15 },
            { x: 15, y: 3 }, { x: 15, y: 9 }, { x: 15, y: 15 }
        ];
    }
}

/**
 * Render log entries
 */
function logMove(x, y, color, pass = false) {
    const entry = document.createElement("div");
    entry.className = `log-entry ${color === BLACK ? 'black-move' : 'white-move'}`;

    const num = document.createElement("span");
    num.className = "log-num";
    num.innerText = `${game.moveHistory.length}.`;

    const indicator = document.createElement("span");
    indicator.className = "log-color-indicator";
    indicator.style.backgroundColor = color === BLACK ? "hsl(0, 0%, 20%)" : "hsl(0, 0%, 95%)";
    indicator.style.border = "1px solid var(--border-color)";

    const coord = document.createElement("span");
    coord.className = "log-coord";
    coord.innerText = pass ? "パス" : getReadableCoordinate(x, y, selectedSize);

    entry.appendChild(num);
    entry.appendChild(indicator);
    entry.appendChild(coord);

    if (game.moveHistory.length > 0) {
        const lastRecord = game.moveHistory[game.moveHistory.length - 1];
        if (lastRecord.captures > 0) {
            const caps = document.createElement("span");
            caps.className = "log-caps";
            caps.innerText = `(+${lastRecord.captures}子)`;
            entry.appendChild(caps);
        }
    }

    // Append and scroll down
    moveLogBox.appendChild(entry);
    moveLogBox.scrollTop = moveLogBox.scrollHeight;
}

/**
 * Clear and reconstruct the entire game log when Undos occur
 */
function reconstructMoveLog() {
    moveLogBox.innerHTML = "";
    if (game.moveHistory.length === 0) {
        moveLogBox.innerHTML = '<p class="empty-log">対局開始後に表示されます</p>';
        return;
    }

    // Playback and render
    let tempIndex = 1;
    for (const mv of game.moveHistory) {
        const entry = document.createElement("div");
        entry.className = `log-entry ${mv.color === BLACK ? 'black-move' : 'white-move'}`;

        const num = document.createElement("span");
        num.className = "log-num";
        num.innerText = `${tempIndex++}.`;

        const indicator = document.createElement("span");
        indicator.className = "log-color-indicator";
        indicator.style.backgroundColor = mv.color === BLACK ? "hsl(0, 0%, 20%)" : "hsl(0, 0%, 95%)";
        indicator.style.border = "1px solid var(--border-color)";

        const coord = document.createElement("span");
        coord.className = "log-coord";
        coord.innerText = mv.pass ? "パス" : getReadableCoordinate(mv.x, mv.y, selectedSize);

        entry.appendChild(num);
        entry.appendChild(indicator);
        entry.appendChild(coord);

        if (mv.captures > 0) {
            const caps = document.createElement("span");
            caps.className = "log-caps";
            caps.innerText = `(+${mv.captures}子)`;
            entry.appendChild(caps);
        }

        moveLogBox.appendChild(entry);
    }
    moveLogBox.scrollTop = moveLogBox.scrollHeight;
}

/**
 * Write lines to Worker terminal log widget
 */
function logConsole(sender, message, lineClass = "system-line") {
    const p = document.createElement("p");
    p.className = `console-line ${lineClass}`;
    
    const timestamp = new Date().toTimeString().split(' ')[0];
    p.innerHTML = `<span style="color: var(--text-muted)">[${timestamp}]</span> <strong>[${sender}]</strong> ${message}`;
    
    workerConsole.appendChild(p);
    workerConsole.scrollTop = workerConsole.scrollHeight;
}

/**
 * Convert grid x, y to standard Go notations (e.g. G4, C3)
 */
function getReadableCoordinate(x, y, size) {
    if (x === -1 && y === -1) return "パス";
    const letter = COORD_LETTERS[x];
    const number = size - y;
    return `${letter}${number}`;
}

/**
 * Clear the AI Watchdog Timer
 */
function clearAiWatchdog() {
    if (aiWatchdogTimer) {
        clearTimeout(aiWatchdogTimer);
        aiWatchdogTimer = null;
    }
}

/**
 * Reset and set/extend the AI Watchdog Timer
 */
function resetAiWatchdog() {
    clearAiWatchdog();
    
    // FallbackWorker executes asynchronously on the main thread via time-slicing.
    // Since it's on the main thread and can't silently die (unlike a Worker script that may fail to fetch or parse),
    // we bypass the watchdog timer to avoid any delayed-execution interference.
    if (aiWorker instanceof FallbackWorker) {
        return;
    }
    
    // Set watchdog to detect silent hung state using a dynamic timeout
    const dynamicTimeout = Math.max(8000, playoutsCount * 20 + (selectedSize === 19 ? 15000 : 0));
    aiWatchdogTimer = setTimeout(() => {
        console.warn("AI Watchdog timer fired! No telemetry response from AI Worker.");
        logConsole("System", "Web Workerが無反応（タイムアウト）です。自己修復フォールバックを起動します...", "error-line");
        
        // Terminate hung worker
        if (aiWorker && typeof aiWorker.terminate === 'function') {
            aiWorker.terminate();
        }
        
        aiRetryCount++;
        if (aiRetryCount > MAX_AI_RETRIES) {
            console.warn("Max AI retries exceeded during watchdog timeout. Executing emergency recovery play.");
            logConsole("System", "無反応状態が継続したため、緊急ランダム着手を実行して対局を進めます。", "error-line");
            executeEmergencyMainThreadMove();
            return;
        }

        // Force fallback worker and retry
        aiWorker = new FallbackWorker();
        initWorkerMessageListener();
        
        isAiThinking = false;
        triggerAiMove();
    }, dynamicTimeout);
}

/**
 * Fallback to a random legal move directly on the main thread
 * if the AI is completely unresponsive or broken.
 */
function executeEmergencyMainThreadMove() {
    clearAiWatchdog();
    isAiThinking = false;
    
    let bestMove = { x: -1, y: -1 }; // Default to pass
    
    try {
        if (game) {
            const legalMoves = game.getLegalMoves();
            if (legalMoves.length > 0) {
                const onBoardMoves = legalMoves.filter(mv => mv !== -1);
                const chosenIdx = onBoardMoves.length > 0 
                    ? onBoardMoves[Math.floor(Math.random() * onBoardMoves.length)]
                    : -1;
                
                if (chosenIdx !== -1) {
                    bestMove = game.getCoords(chosenIdx);
                }
            }
        }
    } catch (e) {
        console.error("Emergency main thread move selection crashed:", e);
    }
    
    const { x, y } = bestMove;
    const res = game.playMove(x, y);
    
    if (res.success) {
        audio.playStonePlacement();
        logConsole("AI (Emergency)", `緊急着手を選択: ${getReadableCoordinate(x, y, selectedSize)}`);
        logMove(x, y, aiColor, x === -1 && y === -1);
    } else {
        logConsole("AI (Emergency)", `緊急着手失敗。強制パスを実行します。`);
        game.playMove(-1, -1);
        logMove(-1, -1, aiColor, true);
    }
    
    heatmapData = null;
    updateGameUI();
    checkGameStatus();
}
