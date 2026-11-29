(function (app) {
  // =========================================================================
  // WDL DELTA THRESHOLDS (adjust freely to tune move classification)
  // delta = postWinProb - preWinProb (from the moving side's perspective)
  // =========================================================================
  const WDL_THRESHOLDS = {
    blunder: -0.18,
    mistake: -0.12,
    miss: -0.09,
    inaccuracy: -0.03,
    great: 0.03,
    excellent: 0.07,
    best: 0.12,
    brilliant: 0.15,
    bestMinTopDelta: 0.04,
    bookMaxPly: 8
  };

  let maiaInitPromise = null;
  let maiaReady = false;

  let sfWorker = null;
  let sfReady = false;
  let sfInitPromise = null;
  let sfUsingEvaluator = false;

  async function ensureMaiaReady() {
    if (maiaReady && window.engine) return true;
    if (maiaInitPromise) return maiaInitPromise;

    maiaInitPromise = (async () => {
      try {
        const tensorRef =
          window.MaiaTensor || (typeof MaiaTensor !== "undefined" ? MaiaTensor : null);
        const engineRef = window.engine || null;

        if (!tensorRef || typeof tensorRef.initMoveTables !== "function") {
          return false;
        }
        if (!engineRef || typeof engineRef.evaluate !== "function") {
          return false;
        }

        const root = app.rootPrefix || "../";
        await Promise.all([
          tensorRef.initMoveTables(`${root}engines/maia3/data/`),
          typeof engineRef.load === "function" ? engineRef.load() : Promise.resolve()
        ]);

        maiaReady = true;
        return true;
      } catch (err) {
        console.warn("Maia initialization skipped/failed in review:", err);
        return false;
      } finally {
        maiaInitPromise = null;
      }
    })();

    return maiaInitPromise;
  }

  function loadEvaluatorScriptIfNeeded() {
    return new Promise((resolve) => {
      if (
        window.StockfishEvaluator ||
        window.stockfishEvaluator ||
        typeof window.evaluateStockfish === "function" ||
        typeof window.evaluateFen === "function"
      ) {
        resolve(true);
        return;
      }

      const root = app.rootPrefix || "../";
      const script = document.createElement("script");
      script.src = `${root}engines/stockfish19/stockfish-evaluator.js`;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
  }

  function ensureStockfishReady() {
    if (sfReady && (sfWorker || sfUsingEvaluator)) return Promise.resolve(true);
    if (sfInitPromise) return sfInitPromise;

    sfInitPromise = (async () => {
      const root = app.rootPrefix || "../";
      await loadEvaluatorScriptIfNeeded();

      const evalObj = window.StockfishEvaluator || window.stockfishEvaluator || null;
      if (evalObj) {
        try {
          if (typeof evalObj.init === "function") await evalObj.init();
          else if (typeof evalObj.load === "function") await evalObj.load();
          sfUsingEvaluator = true;
          sfReady = true;
          sfInitPromise = null;
          return true;
        } catch {
          // Fall through to direct Worker initialization
        }
      }

      const workerCandidates = [
        `${root}engines/stockfish19/stockfish19-lite-single.js`,
        `${root}engines/stockfish19/stockfish19.js`
      ];

      return new Promise((resolve) => {
        let idx = 0;
        const tryNext = () => {
          if (idx >= workerCandidates.length) {
            sfInitPromise = null;
            resolve(false);
            return;
          }
          const workerPath = workerCandidates[idx++];
          try {
            const w = new Worker(workerPath);
            const timeout = setTimeout(() => {
              w.terminate();
              tryNext();
            }, 5000);

            w.onmessage = (e) => {
              const line = typeof e.data === "string" ? e.data : "";
              if (line.includes("uciok")) {
                clearTimeout(timeout);
                sfWorker = w;
                sfUsingEvaluator = false;
                sfReady = true;
                sfInitPromise = null;
                w.postMessage("isready");
                resolve(true);
              }
            };

            w.onerror = () => {
              clearTimeout(timeout);
              w.terminate();
              tryNext();
            };

            w.postMessage("uci");
          } catch {
            tryNext();
          }
        };

        tryNext();
      });
    })();

    return sfInitPromise;
  }

  function formatSfScore(turn, cp, mate) {
    if (mate !== null && mate !== undefined) {
      const whiteMate = turn === "w" ? mate : -mate;
      const whiteWinPct = whiteMate > 0 ? 100 : 0;
      const label = whiteMate > 0 ? `M${whiteMate}` : `-M${Math.abs(whiteMate)}`;
      return { whiteWinPct, label };
    }
    const safeCp = typeof cp === "number" ? cp : 0;
    const whiteCp = turn === "w" ? safeCp : -safeCp;
    const whiteWinPct = 100 / (1 + Math.exp(-0.00368208 * whiteCp));
    const pawns = (whiteCp / 100).toFixed(1);
    const label = whiteCp > 0 ? `+${pawns}` : `${pawns}`;
    return { whiteWinPct, label };
  }

  function evaluateStockfishFen(fen, depth = 12) {
    return new Promise(async (resolve) => {
      const ok = await ensureStockfishReady();
      if (!ok) {
        resolve(null);
        return;
      }

      const pos = new Chess(fen);
      if (pos.game_over()) {
        if (pos.in_checkmate()) {
          const whiteWins = pos.turn() === "b";
          resolve({ whiteWinPct: whiteWins ? 100 : 0, label: whiteWins ? "M0" : "-M0", bestMove: null });
        } else {
          resolve({ whiteWinPct: 50, label: "0.0", bestMove: null });
        }
        return;
      }

      const turn = pos.turn();
      const evalObj = window.StockfishEvaluator || window.stockfishEvaluator || null;

      if (sfUsingEvaluator && evalObj) {
        try {
          const raw =
            typeof evalObj.evaluate === "function"
              ? await evalObj.evaluate(fen, depth)
              : typeof evalObj.analyze === "function"
              ? await evalObj.analyze(fen, depth)
              : null;

          if (raw) {
            const bestMove = raw.bestMove || raw.bestmove || raw.move || null;
            const mate = typeof raw.mate === "number" ? raw.mate : null;
            const cp =
              typeof raw.cp === "number"
                ? raw.cp
                : typeof raw.score === "number"
                ? raw.score
                : typeof raw.eval === "number"
                ? Math.round(raw.eval * 100)
                : 0;
            const formatted = formatSfScore(turn, cp, mate);
            resolve({ ...formatted, bestMove });
            return;
          }
        } catch {
          // Fall back to direct UCI worker if evaluator method errors
        }
      }

      if (!sfWorker) {
        resolve(null);
        return;
      }

      let latestCp = 0;
      let latestMate = null;

      const onMsg = (e) => {
        const line = typeof e.data === "string" ? e.data : "";
        const mateMatch = line.match(/score mate (-?\d+)/);
        const cpMatch = line.match(/score cp (-?\d+)/);

        if (mateMatch) {
          latestMate = parseInt(mateMatch[1], 10);
          latestCp = null;
        } else if (cpMatch) {
          latestCp = parseInt(cpMatch[1], 10);
          latestMate = null;
        }

        if (line.startsWith("bestmove")) {
          sfWorker.removeEventListener("message", onMsg);
          const bestMatch = line.match(/^bestmove\s+([a-h][1-8][a-h][1-8][qrbn]?)/);
          const bestMove = bestMatch ? bestMatch[1] : null;
          const formatted = formatSfScore(turn, latestCp, latestMate);
          resolve({ ...formatted, bestMove });
        }
      };

      sfWorker.addEventListener("message", onMsg);
      sfWorker.postMessage(`position fen ${fen}`);
      sfWorker.postMessage(`go depth ${depth}`);
    });
  }

  function updateEvalBarsDisplay(maiaWhiteWinProb, sfInfo) {
    const playerIsBottom = app.isFlipped ? app.playerColor === "b" : app.playerColor === "w";
    const bottomSideIsWhite = playerIsBottom;

    const maiaFill = document.getElementById("maia-eval-fill");
    const maiaScore = document.getElementById("maia-eval-score");
    if (maiaFill && maiaScore && typeof maiaWhiteWinProb === "number") {
      const whitePct = Math.max(0, Math.min(100, maiaWhiteWinProb * 100));
      const fillPct = bottomSideIsWhite ? whitePct : 100 - whitePct;
      maiaFill.style.height = `${fillPct.toFixed(1)}%`;
      maiaScore.textContent = `${Math.round(whitePct)}%`;
    }

    const sfFill = document.getElementById("sf-eval-fill");
    const sfScore = document.getElementById("sf-eval-score");
    if (sfFill && sfScore && sfInfo) {
      const fillPct = bottomSideIsWhite ? sfInfo.whiteWinPct : 100 - sfInfo.whiteWinPct;
      sfFill.style.height = `${Math.max(0, Math.min(100, fillPct)).toFixed(1)}%`;
      sfScore.textContent = sfInfo.label;
    }
  }

  function renderRatingBadge(square, ratingKey) {
    app.activeRating = square && ratingKey ? { square, key: ratingKey } : null;

    const rowSlot = document.getElementById("review-move-rating");
    if (rowSlot) {
      rowSlot.innerHTML = "";
      if (ratingKey) {
        const img = document.createElement("img");
        img.src = `${app.RATING_PATH}/${app.getRatingFilename(ratingKey)}`;
        img.alt = ratingKey;
        rowSlot.appendChild(img);
      }
    }
  }

  async function refreshBoardAnalysisForFen(fen) {
    const pos = new Chess(fen);
    let maiaWhiteWinProb = 0.5;
    let maiaBestUci = null;

    const ready = await ensureMaiaReady();
    if (ready && window.engine) {
      if (pos.game_over()) {
        maiaWhiteWinProb = pos.in_checkmate() ? (pos.turn() === "b" ? 1 : 0) : 0.5;
      } else {
        const res = await window.engine.evaluate(pos, app.yourElo, app.maiaElo);
        const turnWin = typeof res?.value === "number" ? res.value : 0.5;
        maiaWhiteWinProb = pos.turn() === "w" ? turnWin : 1 - turnWin;
        maiaBestUci = res?.policy ? Object.keys(res.policy)[0] : null;
      }
    }

    const sfInfo = await evaluateStockfishFen(fen, 12);
    updateEvalBarsDisplay(maiaWhiteWinProb, sfInfo);

    app.bestMoveArrows = {
      maia: maiaBestUci || null,
      stockfish: sfInfo?.bestMove || null
    };
    app.renderBoard();
  }

  function updateReviewFraction() {
    const fracEl = document.getElementById("review-fraction");
    if (!fracEl) return;
    const total = app.review?.moves?.length || 0;
    const current = app.review?.index || 0;
    fracEl.textContent = `${current} / ${total}`;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function getSideWinProb(maiaEngine, fen, sideColor, eloSelf, eloOppo) {
    const pos = new Chess(fen);
    if (pos.game_over()) {
      if (pos.in_checkmate()) {
        const loser = pos.turn();
        return loser === sideColor ? 0 : 1;
      }
      return 0.5;
    }

    const res = await maiaEngine.evaluate(pos, eloSelf, eloOppo);
    const turnInFen = pos.turn();
    const turnWinProb = typeof res?.value === "number" ? res.value : 0.5;
    return turnInFen === sideColor ? turnWinProb : 1 - turnWinProb;
  }

  function classifyByWdlDelta(delta, isTopPolicyMove = false) {
    if (delta <= WDL_THRESHOLDS.blunder) return "blunder";
    if (delta <= WDL_THRESHOLDS.mistake) return "mistake";
    if (delta <= WDL_THRESHOLDS.miss) return "miss";
    if (delta < WDL_THRESHOLDS.inaccuracy) return "inaccuracy";
    if (delta >= WDL_THRESHOLDS.brilliant) return "brilliant";
    if (
      delta >= WDL_THRESHOLDS.best ||
      (isTopPolicyMove && delta >= WDL_THRESHOLDS.bestMinTopDelta)
    ) {
      return "best";
    }
    if (delta >= WDL_THRESHOLDS.excellent) return "excellent";
    if (delta >= WDL_THRESHOLDS.great) return "great";
    return "good";
  }

  async function evaluateMoveWithWdlDelta(preFen, postFen, moveObj, moveNumber, showVisuals = true) {
    const ready = await ensureMaiaReady();
    const maiaEngine = window.engine;
    const moverColor = moveObj.color;
    const isPlayerMove = moverColor === app.playerColor;
    const eloSelf = isPlayerMove ? app.yourElo : app.maiaElo;
    const eloOppo = isPlayerMove ? app.maiaElo : app.yourElo;

    if (!ready || !maiaEngine || typeof maiaEngine.evaluate !== "function") {
      const isBookFallback = moveNumber <= WDL_THRESHOLDS.bookMaxPly;
      const badgeKey = isBookFallback ? "book" : "good";
      if (showVisuals) {
        renderRatingBadge(moveObj.to, badgeKey);
      }
      return {
        ratingLabel: "good",
        badgeKey,
        delta: 0,
        preWin: 0.5,
        postWin: 0.5,
        isBook: isBookFallback
      };
    }

    const uci = moveObj.from + moveObj.to + (moveObj.promotion || "");
    const preChess = new Chess(preFen);

    const preEval = await maiaEngine.evaluate(preChess, eloSelf, eloOppo);
    const turnInPre = preChess.turn();
    const preRawWin = typeof preEval?.value === "number" ? preEval.value : 0.5;
    const preWin = turnInPre === moverColor ? preRawWin : 1 - preRawWin;

    const topUci = preEval?.policy ? Object.keys(preEval.policy)[0] : null;
    const isTopPolicyMove = topUci === uci;

    const postWin = await getSideWinProb(maiaEngine, postFen, moverColor, eloSelf, eloOppo);
    const delta = postWin - preWin;
    const ratingLabel = classifyByWdlDelta(delta, isTopPolicyMove);
    const isBook =
      moveNumber <= WDL_THRESHOLDS.bookMaxPly &&
      ratingLabel !== "blunder" &&
      ratingLabel !== "mistake" &&
      ratingLabel !== "miss";

    const badgeKey = isBook ? "book" : ratingLabel;

    if (showVisuals) {
      renderRatingBadge(moveObj.to, badgeKey);
      await refreshBoardAnalysisForFen(postFen);
    }

    return { ratingLabel, badgeKey, delta, preWin, postWin, isBook };
  }

  function createEmptyStats() {
    return {
      B: 0,
      M: 0,
      X: 0,
      totalDelta: 0,
      moveCount: 0
    };
  }

  function recordSideStat(stats, evalInfo) {
    stats.moveCount += 1;
    stats.totalDelta += evalInfo.delta;

    if (evalInfo.isBook) stats.B += 1;
    if (evalInfo.ratingLabel === "miss" || evalInfo.ratingLabel === "mistake") stats.M += 1;
    if (evalInfo.ratingLabel === "blunder") stats.X += 1;
  }

  app.review = {
    game: null,
    moves: [],
    moveFens: [],
    moveBadges: [],
    index: 0,
    preparing: false,
    showBoard: true,
    stats: {
      you: createEmptyStats(),
      maia: createEmptyStats()
    },

    async prepareReview(pgn, moveIntervalMs = 0, show = true) {
      if (!pgn || typeof pgn !== "string" || this.preparing) return;
      this.preparing = true;
      this.showBoard = Boolean(show);
      this.stats = {
        you: createEmptyStats(),
        maia: createEmptyStats()
      };

      const prevMode = app.mode;

      try {
        await ensureMaiaReady();

        const parser = new Chess();
        const loaded = typeof parser.load_pgn === "function"
          ? parser.load_pgn(pgn)
          : parser.loadPgn(pgn);

        if (!loaded) {
          throw new Error("Could not parse PGN for review.");
        }

        const parsedMoves = parser.history({ verbose: true });
        const sweepGame = new Chess();
        const validatedMoves = [];
        const preMoveFens = [];
        const computedBadges = [];

        if (this.showBoard) {
          app.mode = "review";
          this.game = sweepGame;
          this.moves = [];
          this.moveFens = [];
          this.moveBadges = [];
          this.index = 0;
          app.selectedSquare = null;
          app.legalTargets = [];
          app.lastMove = null;
          app.bestMoveArrows = { maia: null, stockfish: null };
          renderRatingBadge(null, null);

          updateReviewFraction();
          app.renderBoard();
          app.renderMoveBar();
        }

        for (let i = 0; i < parsedMoves.length; i++) {
          const mv = parsedMoves[i];
          const fenBefore = sweepGame.fen();
          const applied = sweepGame.move({
            from: mv.from,
            to: mv.to,
            promotion: mv.promotion || "q"
          });

          if (!applied) {
            throw new Error(`Illegal move encountered while preparing review: ${mv.san || mv.from + mv.to}`);
          }

          const fenAfter = sweepGame.fen();
          validatedMoves.push(applied);
          preMoveFens.push(fenBefore);

          const evalInfo = await evaluateMoveWithWdlDelta(
            fenBefore,
            fenAfter,
            applied,
            i + 1,
            this.showBoard
          );
          computedBadges.push(evalInfo.badgeKey);

          if (applied.color === app.playerColor) {
            recordSideStat(this.stats.you, evalInfo);
          } else {
            recordSideStat(this.stats.maia, evalInfo);
          }

          if (this.showBoard) {
            this.moves = validatedMoves.slice();
            this.moveFens = preMoveFens.slice();
            this.moveBadges = computedBadges.slice();
            this.index = validatedMoves.length;
            app.lastMove = { from: applied.from, to: applied.to };
            updateReviewFraction();
            app.renderBoard();
            app.renderMoveBar();

            if (moveIntervalMs > 0) {
              await sleep(moveIntervalMs);
            }
          }
        }

        while (sweepGame.history().length > 0) {
          sweepGame.undo();

          if (this.showBoard) {
            this.index = sweepGame.history().length;
            const prevMove = this.index > 0 ? validatedMoves[this.index - 1] : null;
            const prevBadge = this.index > 0 ? computedBadges[this.index - 1] : null;
            app.lastMove = prevMove ? { from: prevMove.from, to: prevMove.to } : null;
            renderRatingBadge(prevMove?.to || null, prevBadge);
            updateReviewFraction();
            app.renderBoard();
            app.renderMoveBar();

            if (moveIntervalMs > 0) {
              await sleep(moveIntervalMs);
            }
          }
        }

        if (this.showBoard) {
          sweepGame.reset();
          this.game = sweepGame;
          this.moves = validatedMoves;
          this.moveFens = preMoveFens;
          this.moveBadges = computedBadges;
          this.index = 0;
          app.lastMove = null;
          renderRatingBadge(null, null);
          updateReviewFraction();
          app.renderBoard();
          app.renderMoveBar();
          await refreshBoardAnalysisForFen(sweepGame.fen());
        } else {
          app.mode = prevMode;
        }

        return this.stats;
      } catch (err) {
        console.error("prepareReview failed:", err);
        if (!this.showBoard) {
          app.mode = prevMode;
        }
        return this.stats;
      } finally {
        this.preparing = false;
      }
    },

    async stepBackward() {
      if (!this.game || this.preparing || this.index <= 0) return;
      this.game.undo();
      this.index--;

      const prevMove = this.index > 0 ? this.moves[this.index - 1] : null;
      const prevBadge = this.index > 0 ? this.moveBadges[this.index - 1] : null;
      app.lastMove = prevMove ? { from: prevMove.from, to: prevMove.to } : null;
      renderRatingBadge(prevMove?.to || null, prevBadge);

      updateReviewFraction();
      app.renderBoard();
      app.renderMoveBar();
      await refreshBoardAnalysisForFen(this.game.fen());
    },

    async stepForward() {
      if (!this.game || this.preparing || this.index >= this.moves.length) return;

      const moveNumber = this.index + 1;
      const preFen = this.moveFens[this.index] || this.game.fen();
      const moveObj = this.moves[this.index];
      const applied = this.game.move(moveObj);
      if (!applied) return;

      const postFen = this.game.fen();
      this.index++;
      app.lastMove = { from: applied.from, to: applied.to };

      const cachedBadge = this.moveBadges[this.index - 1];
      if (cachedBadge) {
        renderRatingBadge(applied.to, cachedBadge);
      }

      updateReviewFraction();
      app.renderBoard();
      app.renderMoveBar();

      const evalInfo = await evaluateMoveWithWdlDelta(preFen, postFen, applied, moveNumber, true);
      this.moveBadges[this.index - 1] = evalInfo.badgeKey;
      app.renderBoard();

      if (applied.color === app.playerColor) {
        recordSideStat(this.stats.you, evalInfo);
      } else {
        recordSideStat(this.stats.maia, evalInfo);
      }
    }
  };

  window.buttonChess = function () {
    window.location.href = `${app.rootPrefix}play/`;
  };
  window.buttonPuzzles = function () {
    window.location.href = `${app.rootPrefix}puzzle/`;
  };
  window.buttonOpenings = function () {
    window.location.href = `${app.rootPrefix}openings/`;
  };
  window.buttonSettings = function () {};

  if (app.mode === "review") {
    document.getElementById("review-back-btn")?.addEventListener("click", () => {
      app.review.stepBackward();
    });
    document.getElementById("review-forward-btn")?.addEventListener("click", () => {
      app.review.stepForward();
    });
    document.getElementById("review-flip-btn")?.addEventListener("click", async () => {
      app.isFlipped = !app.isFlipped;
      app.renderBoard();
      const activeFen = app.review.game ? app.review.game.fen() : app.game.fen();
      await refreshBoardAnalysisForFen(activeFen);
    });

    app.renderBoard();
    app.renderMoveBar();
    ensureMaiaReady().catch(() => {});
    ensureStockfishReady().catch(() => {});

    try {
      const handoffRaw = localStorage.getItem(app.REVIEW_HANDOFF_KEY);
      if (handoffRaw) {
        const handoff = JSON.parse(handoffRaw);
        if (handoff?.pgn) {
          app.review.prepareReview(handoff.pgn, 0, true);
        }
      }
    } catch (err) {
      console.warn("Could not load review handoff:", err);
    }
  }
})(window.ChessApp);
