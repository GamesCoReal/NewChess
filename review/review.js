(function (app) {
  // =========================================================================
  // WDL DELTA THRESHOLDS (adjust freely to tune move classification)
  // delta = postWinProb - preWinProb (from the moving side's perspective)
  // =========================================================================
  const WDL_THRESHOLDS = {
    blunder: -0.18,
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

  async function evaluateMoveWithWdlDelta(preFen, postFen, moveObj, moveNumber, logToConsole = true) {
    const ready = await ensureMaiaReady();
    const maiaEngine = window.engine;
    const moverColor = moveObj.color;
    const isPlayerMove = moverColor === app.playerColor;
    const eloSelf = isPlayerMove ? app.yourElo : app.maiaElo;
    const eloOppo = isPlayerMove ? app.maiaElo : app.yourElo;

    if (!ready || !maiaEngine || typeof maiaEngine.evaluate !== "function") {
      if (logToConsole) {
        console.log(`[Review #${moveNumber}] ${moveObj.san}: Maia 3 engine unavailable`);
      }
      return {
        ratingLabel: "good",
        delta: 0,
        preWin: 0.5,
        postWin: 0.5,
        isBook: moveNumber <= WDL_THRESHOLDS.bookMaxPly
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
      ratingLabel !== "miss";

    const pctChange = `${delta >= 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;
    if (logToConsole) {
      console.log(
        `[Review Move ${moveNumber}] ${moveObj.san} (${uci}) | WDL: ${(preWin * 100).toFixed(1)}% -> ${(postWin * 100).toFixed(1)}% (${pctChange}) | ${ratingLabel}${isBook ? " [book]" : ""}`
      );
    }

    const verdictEl = document.getElementById("review-move-verdict");
    if (logToConsole && verdictEl) {
      verdictEl.textContent = `${moveObj.san}: ${ratingLabel} (${pctChange})`;
    }

    return { ratingLabel, delta, preWin, postWin, isBook };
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
    if (evalInfo.ratingLabel === "miss") stats.M += 1;
    if (evalInfo.ratingLabel === "blunder") stats.X += 1;
  }

  app.review = {
    game: null,
    moves: [],
    moveFens: [],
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

        if (this.showBoard) {
          app.mode = "review";
          this.game = sweepGame;
          this.moves = [];
          this.moveFens = [];
          this.index = 0;
          app.selectedSquare = null;
          app.legalTargets = [];
          app.lastMove = null;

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

          if (applied.color === app.playerColor) {
            recordSideStat(this.stats.you, evalInfo);
          } else {
            recordSideStat(this.stats.maia, evalInfo);
          }

          if (this.showBoard) {
            this.moves = validatedMoves.slice();
            this.moveFens = preMoveFens.slice();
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
            app.lastMove = prevMove ? { from: prevMove.from, to: prevMove.to } : null;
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
          this.index = 0;
          app.lastMove = null;
          updateReviewFraction();
          app.renderBoard();
          app.renderMoveBar();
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

    stepBackward() {
      if (!this.game || this.preparing || this.index <= 0) return;
      this.game.undo();
      this.index--;

      const prevMove = this.index > 0 ? this.moves[this.index - 1] : null;
      app.lastMove = prevMove ? { from: prevMove.from, to: prevMove.to } : null;

      updateReviewFraction();
      app.renderBoard();
      app.renderMoveBar();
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

      updateReviewFraction();
      app.renderBoard();
      app.renderMoveBar();

      const evalInfo = await evaluateMoveWithWdlDelta(preFen, postFen, applied, moveNumber, true);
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
    document.getElementById("review-flip-btn")?.addEventListener("click", () => {
      app.isFlipped = !app.isFlipped;
      app.renderBoard();
    });

    app.renderBoard();
    app.renderMoveBar();
    ensureMaiaReady().catch(() => {});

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