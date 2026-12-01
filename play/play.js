(function (app) {
  let engine = window.engine || null;
  let maiaReady = false;
  let maiaLoadError = null;
  let maiaInitPromise = null;

  const SAVED_GAMES_KEY = "newchess_saved_games_v1";
  const LEGACY_SAVED_GAMES_KEY = "chess_saved_games";
  const GAMES_UPDATED_EVENT = "newchess:games-updated";
  let currentSessionGameId = null;

  function readSavedGamesList() {
    try {
      const raw = JSON.parse(localStorage.getItem(SAVED_GAMES_KEY) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function writeSavedGamesList(list) {
    const trimmed = Array.isArray(list) ? list.slice(0, 100) : [];
    try {
      localStorage.setItem(SAVED_GAMES_KEY, JSON.stringify(trimmed));
      localStorage.setItem(LEGACY_SAVED_GAMES_KEY, JSON.stringify(trimmed));
    } catch {}
    try {
      window.dispatchEvent(new CustomEvent(GAMES_UPDATED_EVENT, { detail: { games: trimmed } }));
    } catch {}
    return trimmed;
  }

  function persistCurrentGameSnapshot(overrideResult = null) {
    if (!app?.game) return null;
    const moves = app.game.history();
    const pgn = app.game.pgn();
    if (!moves.length && !pgn) return null;

    if (!currentSessionGameId) {
      currentSessionGameId = `play_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    }

    const winnerColor = overrideResult?.winnerColor || null;
    const how = overrideResult?.how || null;
    const resultStr =
      overrideResult?.result ||
      (winnerColor === "draw" || how === "stalemate" || how === "draw"
        ? "1/2-1/2"
        : winnerColor === "w"
        ? "1-0"
        : winnerColor === "b"
        ? "0-1"
        : "*");

    const record = {
      id: currentSessionGameId,
      date: new Date().toISOString(),
      savedAt: new Date().toISOString(),
      white: app.playerColor === "w" ? `You (${app.yourElo ?? 250})` : `Maia (${app.maiaElo ?? 250})`,
      black: app.playerColor === "b" ? `You (${app.yourElo ?? 250})` : `Maia (${app.maiaElo ?? 250})`,
      playerColor: app.playerColor,
      winnerColor: winnerColor || "*",
      how: how || "in-progress",
      result: resultStr,
      delta: winnerColor ? getDeltaString(winnerColor, how) : "0",
      yourElo: app.yourElo,
      maiaElo: app.maiaElo,
      maiaVersion: app.maiaVersion,
      stats: getCurrentComputedStats(),
      pgn,
      fen: app.game.fen(),
      moves
    };

    const existing = readSavedGamesList();
    const idx = existing.findIndex((g) => g.id === currentSessionGameId);
    const next = idx >= 0 ? [...existing] : [record, ...existing];
    if (idx >= 0) next[idx] = record;

    writeSavedGamesList(next);
    if (app.REVIEW_HANDOFF_KEY) {
      try {
        localStorage.setItem(app.REVIEW_HANDOFF_KEY, JSON.stringify(record));
      } catch {}
    }
    return record;
  }

  function openReviewPage(record) {
    const saved = persistCurrentGameSnapshot(record) || record;
    if (!saved?.pgn) return;
    localStorage.setItem(app.REVIEW_HANDOFF_KEY, JSON.stringify(saved));
    window.location.href = `${app.rootPrefix}review/`;
  }

  function countMovesBySide() {
    const history = app.game.history({ verbose: true });
    let yourMoves = 0;
    let maiaMoves = 0;

    for (const mv of history) {
      if (mv.color === app.playerColor) yourMoves++;
      else maiaMoves++;
    }

    return { yourMoves, maiaMoves };
  }

  function getDeltaString(winnerColor, how) {
    if (winnerColor === "draw" || how === "stalemate" || how === "draw") return "0";
    if (winnerColor === app.playerColor) return "+30";
    return "-30";
  }

  function getCurrentComputedStats() {
    const youStats = app.review?.stats?.you || { B: 0, M: 0, X: 0, totalDelta: 0, moveCount: 0 };
    const maiaStats = app.review?.stats?.maia || { B: 0, M: 0, X: 0, totalDelta: 0, moveCount: 0 };

    const youAvgDelta = youStats.moveCount > 0
      ? `${(youStats.totalDelta / youStats.moveCount) >= 0 ? "+" : ""}${((youStats.totalDelta / youStats.moveCount) * 100).toFixed(1)}%`
      : "0.0%";

    const maiaAvgDelta = maiaStats.moveCount > 0
      ? `${(maiaStats.totalDelta / maiaStats.moveCount) >= 0 ? "+" : ""}${((maiaStats.totalDelta / maiaStats.moveCount) * 100).toFixed(1)}%`
      : "0.0%";

    return {
      youB: youStats.B,
      youM: youStats.M,
      youX: youStats.X,
      youAvgDelta,
      maiaB: maiaStats.B,
      maiaM: maiaStats.M,
      maiaX: maiaStats.X,
      maiaAvgDelta
    };
  }

  function applyStatsToPopup(popup) {
    const s = getCurrentComputedStats();
    const setText = (id, val) => {
      const el = popup.querySelector(id);
      if (el) el.textContent = val;
    };

    setText("#endgame-you-book", String(s.youB));
    setText("#endgame-you-miss", String(s.youM));
    setText("#endgame-you-blunder", String(s.youX));
    setText("#endgame-you-avg-delta", `WDL Δ ${s.youAvgDelta}`);

    setText("#endgame-maia-book", String(s.maiaB));
    setText("#endgame-maia-miss", String(s.maiaM));
    setText("#endgame-maia-blunder", String(s.maiaX));
    setText("#endgame-maia-avg-delta", `WDL Δ ${s.maiaAvgDelta}`);
  }

  function buildFinishedGameRecord(winnerColor, how) {
    return {
      id: currentSessionGameId || Date.now(),
      date: new Date().toISOString(),
      savedAt: new Date().toISOString(),
      white: app.playerColor === "w" ? `You (${app.yourElo ?? 250})` : `Maia (${app.maiaElo ?? 250})`,
      black: app.playerColor === "b" ? `You (${app.yourElo ?? 250})` : `Maia (${app.maiaElo ?? 250})`,
      result:
        winnerColor === "draw" || how === "stalemate" || how === "draw"
          ? "1/2-1/2"
          : winnerColor === "w"
          ? "1-0"
          : winnerColor === "b"
          ? "0-1"
          : "*",
      playerColor: app.playerColor,
      winnerColor,
      how,
      delta: getDeltaString(winnerColor, how),
      yourElo: app.yourElo,
      maiaElo: app.maiaElo,
      maiaVersion: app.maiaVersion,
      stats: getCurrentComputedStats(),
      pgn: app.game.pgn(),
      fen: app.game.fen(),
      moves: app.game.history()
    };
  }

  function startNewGameFromEndgame() {
    document.getElementById("endgame-popup")?.classList.add("hidden");

    currentSessionGameId = null;
    app.game = new Chess();
    app.mode = "chess";
    app.isGameOver = false;
    app.maiaThinking = false;
    app.maiaTurnInFlight = false;
    app.maiaTurnFailed = false;
    app.selectedSquare = null;
    app.legalTargets = [];
    app.lastMove = null;
    app.activeRating = null;
    app.bestMoveArrows = { maia: null, stockfish: null };
    app.lastEndGameState = null;

    app.renderBoard();
    app.renderMoveBar();

    if (app.game.turn() !== app.playerColor) {
      runMaiaTurn();
    }
  }

  function reviewGameFromEndgame() {
    const state = app.lastEndGameState || { winnerColor: "draw", how: "draw" };
    const record = persistCurrentGameSnapshot(state) || buildFinishedGameRecord(state.winnerColor, state.how);
    document.getElementById("endgame-popup")?.classList.add("hidden");
    app.isGameOver = false;
    openReviewPage(record);
  }

  function ensureEndGamePopup() {
    let popup = document.getElementById("endgame-popup");
    if (popup) return popup;

    popup = document.createElement("div");
    popup.id = "endgame-popup";
    popup.className = "endgame-popup hidden";
    popup.innerHTML = `
      <div class="endgame-card">
        <div class="endgame-title" id="endgame-title"></div>
        <div class="endgame-sub" id="endgame-sub"></div>
        <div class="endgame-columns">
          <div class="endgame-col">
            <div class="endgame-col-title">You</div>
            <div class="endgame-stat-row"><span>moves:</span><span id="endgame-you-moves">0</span></div>
            <div class="endgame-stat-row"><span>B:</span><span id="endgame-you-book">0</span></div>
            <div class="endgame-stat-row"><span>M:</span><span id="endgame-you-miss">0</span></div>
            <div class="endgame-stat-row"><span>X:</span><span id="endgame-you-blunder">0</span></div>
            <div class="endgame-stat-row"><span id="endgame-you-avg-delta">WDL Δ 0.0%</span></div>
          </div>
          <div class="endgame-col">
            <div class="endgame-col-title">Maia</div>
            <div class="endgame-stat-row"><span>moves:</span><span id="endgame-maia-moves">0</span></div>
            <div class="endgame-stat-row"><span>B:</span><span id="endgame-maia-book">0</span></div>
            <div class="endgame-stat-row"><span>M:</span><span id="endgame-maia-miss">0</span></div>
            <div class="endgame-stat-row"><span>X:</span><span id="endgame-maia-blunder">0</span></div>
            <div class="endgame-stat-row"><span id="endgame-maia-avg-delta">WDL Δ 0.0%</span></div>
          </div>
        </div>
        <div class="endgame-actions">
          <button type="button" class="btn endgame-btn" id="endgame-new-game-btn">New Game</button>
          <button type="button" class="btn endgame-btn" id="endgame-review-btn">Review</button>
        </div>
      </div>
    `;

    popup.querySelector("#endgame-new-game-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      startNewGameFromEndgame();
    });

    popup.querySelector("#endgame-review-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      reviewGameFromEndgame();
    });

    if (app.boardEl) {
      app.boardEl.appendChild(popup);
    }
    return popup;
  }

  async function endGame(winnerColor, how) {
    app.isGameOver = true;
    app.maiaThinking = false;
    app.selectedSquare = null;
    app.legalTargets = [];
    app.lastEndGameState = { winnerColor, how };

    persistCurrentGameSnapshot({ winnerColor, how });

    const popup = ensureEndGamePopup();
    const { yourMoves, maiaMoves } = countMovesBySide();

    const titleEl = popup.querySelector("#endgame-title");
    const subEl = popup.querySelector("#endgame-sub");

    if (winnerColor === "draw" || how === "stalemate" || how === "draw") {
      if (titleEl) titleEl.textContent = "Draw";
    } else if (winnerColor === "w") {
      if (titleEl) titleEl.textContent = "White wins";
    } else if (winnerColor === "b") {
      if (titleEl) titleEl.textContent = "Black wins";
    } else if (titleEl) {
      titleEl.textContent = "Game over";
    }

    if (subEl) subEl.textContent = how ? `by ${how}` : "";

    const youMovesEl = popup.querySelector("#endgame-you-moves");
    const maiaMovesEl = popup.querySelector("#endgame-maia-moves");
    if (youMovesEl) youMovesEl.textContent = String(yourMoves);
    if (maiaMovesEl) maiaMovesEl.textContent = String(maiaMoves);

    const pgn = app.game.pgn();
    if (pgn && app.review?.prepareReview) {
      await app.review.prepareReview(pgn, 0, false);
    }

    persistCurrentGameSnapshot({ winnerColor, how });
    applyStatsToPopup(popup);
    popup.classList.remove("hidden");
  }

  function checkAndHandleGameOver() {
    if (!app.game.game_over()) return false;

    if (app.game.in_checkmate()) {
      const winner = app.game.turn() === "w" ? "b" : "w";
      endGame(winner, "checkmate");
    } else if (app.game.in_stalemate()) {
      endGame("draw", "stalemate");
    } else {
      endGame("draw", "draw");
    }

    return true;
  }

  function initializeMaiaInBackground() {
    if (maiaReady && engine) return Promise.resolve();
    if (maiaInitPromise) return maiaInitPromise;

    maiaLoadError = null;
    maiaInitPromise = (async () => {
      try {
        const tensorRef = window.MaiaTensor || (typeof MaiaTensor !== "undefined" ? MaiaTensor : null);
        if (!tensorRef || typeof tensorRef.initMoveTables !== "function") {
          throw new Error("MaiaTensor is not loaded.");
        }

        engine = window.engine || engine;
        if (!engine || typeof engine.evaluate !== "function") {
          throw new Error("window.engine is not available.");
        }

        await Promise.all([
          tensorRef.initMoveTables(`${app.rootPrefix}engines/maia3/data/`),
          typeof engine.load === "function" ? engine.load() : Promise.resolve()
        ]);

        maiaReady = true;
        app.maiaTurnFailed = false;
        return true;
      } catch (err) {
        maiaReady = false;
        maiaLoadError = err;
        console.error("Maia failed to initialize:", err);
        throw err;
      } finally {
        maiaInitPromise = null;
      }
    })();

    return maiaInitPromise;
  }

  function waitForMaia() {
    if (maiaReady && engine) return Promise.resolve();
    if (maiaLoadError) return Promise.reject(maiaLoadError);
    if (maiaInitPromise) return maiaInitPromise;
    return initializeMaiaInBackground();
  }

  async function runMaiaTurn() {
    if (
      app.mode !== "chess" ||
      app.isGameOver ||
      app.game.game_over() ||
      app.maiaThinking ||
      app.maiaTurnInFlight ||
      app.maiaTurnFailed ||
      app.game.turn() === app.playerColor
    ) {
      return;
    }

    app.maiaThinking = true;
    app.maiaTurnInFlight = true;
    try {
      await waitForMaia();
      if (app.isGameOver || app.game.game_over() || app.game.turn() === app.playerColor) return;

      const evalResult = await engine.evaluate(app.game, app.maiaElo, app.maiaElo);
      const uci = evalResult?.policy ? Object.keys(evalResult.policy)[0] : null;
      if (!uci || uci.length < 4) {
        throw new Error("Maia returned no valid move.");
      }

      const move = app.game.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci.slice(4) : "q"
      });

      if (!move) {
        throw new Error("Maia returned an illegal move: " + uci);
      }

      app.maiaTurnFailed = false;
      app.lastMove = { from: move.from, to: move.to };
      persistCurrentGameSnapshot();
      app.renderBoard();
      app.renderMoveBar();
      checkAndHandleGameOver();
    } catch (err) {
      app.maiaTurnFailed = true;
      console.error("Maia turn error:", err);
    } finally {
      app.maiaTurnInFlight = false;
      app.maiaThinking = false;
    }
  }

  async function handleSquareClick(square) {
    if (app.isGameOver || app.game.game_over() || app.maiaThinking) return;

    if (app.selectedSquare && app.game.turn() === app.playerColor) {
      const move = app.game.move({
        from: app.selectedSquare,
        to: square,
        promotion: "q"
      });

      if (move) {
        app.maiaTurnFailed = false;
        app.lastMove = { from: move.from, to: move.to };
        app.selectedSquare = null;
        app.legalTargets = [];
        persistCurrentGameSnapshot();
        app.renderBoard();
        app.renderMoveBar();

        if (checkAndHandleGameOver()) return;

        if (app.game.turn() !== app.playerColor) {
          await runMaiaTurn();
        }
        return;
      }
    }

    const piece = app.game.get(square);
    if (piece && piece.color === app.playerColor && app.game.turn() === app.playerColor) {
      app.selectedSquare = square;
      app.legalTargets = app.game.moves({ square, verbose: true }).map((m) => m.to);
    } else {
      app.selectedSquare = null;
      app.legalTargets = [];
    }

    app.renderBoard();
  }

  function resignGame() {
    if (app.isGameOver) return;
    const winnerColor = app.playerColor === "w" ? "b" : "w";
    persistCurrentGameSnapshot({ winnerColor, how: "resign" });
    app.renderBoard();
    endGame(winnerColor, "resign");
  }

  function drawGame() {
    if (app.isGameOver) return;
    persistCurrentGameSnapshot({ winnerColor: "draw", how: "draw" });
    app.renderBoard();
    endGame("draw", "draw");
  }

  app.endgame = {
    endGame,
    checkAndHandleGameOver,
    startNewGameFromEndgame,
    reviewGameFromEndgame,
    saveCurrentGame: persistCurrentGameSnapshot,
    getSavedGames: readSavedGamesList
  };
  window.endGame = endGame;

  app.play = {
    initializeMaiaInBackground,
    runMaiaTurn,
    handleSquareClick,
    resignGame,
    drawGame,
    saveCurrentGame: persistCurrentGameSnapshot,
    getSavedGames: readSavedGamesList
  };

  window.buttonResign = resignGame;
  window.buttonDraw = drawGame;
  window.buttonFlip = function () {
    app.isFlipped = !app.isFlipped;
    app.renderBoard();
  };
  window.buttonSettings = function () {};
  window.buttonChess = function () {
    window.location.href = `${app.rootPrefix}play/`;
  };
  window.buttonPuzzles = function () {
    window.location.href = `${app.rootPrefix}puzzle/`;
  };
  window.buttonOpenings = function () {
    window.location.href = `${app.rootPrefix}openings/`;
  };


  const PAST_GAME_CARD_ID = "past-game-card";
  const PAST_GAME_CSS_ID = "past-game-card-style";

  function ensurePastGameCardStyles() {
    if (document.getElementById(PAST_GAME_CSS_ID)) return;
    const style = document.createElement("style");
    style.id = PAST_GAME_CSS_ID;
    style.textContent = `
      #${PAST_GAME_CARD_ID} {
        margin-top: 8px;
        padding: 10px 12px;
        border: 1px solid #353942;
        border-radius: 10px;
        background: #1b1d22;
        color: #eef0f4;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .pgc-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
        font-weight: 700;
        color: #c9cfd9;
      }
      .pgc-badge {
        font-family: Consolas, "Courier New", monospace;
        font-size: 11px;
        padding: 2px 6px;
        border-radius: 6px;
        background: #272a32;
        color: #dce2ec;
      }
      .pgc-body {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .pgc-info {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .pgc-matchup {
        font-size: 13px;
        font-weight: 700;
        color: #f3f5f8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .pgc-meta {
        font-family: Consolas, "Courier New", monospace;
        font-size: 11px;
        color: #9ca3b0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .pgc-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .pgc-btn {
        min-height: 30px;
        padding: 0 10px;
        border: 1px solid #494e59;
        border-radius: 8px;
        background: #2d3038;
        color: #eef0f4;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .pgc-btn:hover {
        background: #383c46;
      }
    `;
    document.head.appendChild(style);
  }

  function ensurePastGameCard() {
    ensurePastGameCardStyles();
    let card = document.getElementById(PAST_GAME_CARD_ID);
    if (card) return card;

    card = document.createElement("section");
    card.id = PAST_GAME_CARD_ID;
    card.setAttribute("aria-label", "Last saved game");
    card.innerHTML = `
      <div class="pgc-head">
        <span>Past Game</span>
        <span class="pgc-badge" id="pgc-status-badge">None</span>
      </div>
      <div class="pgc-body">
        <div class="pgc-info">
          <div class="pgc-matchup" id="pgc-matchup">No saved game yet</div>
          <div class="pgc-meta" id="pgc-meta">Play moves to save automatically</div>
        </div>
        <div class="pgc-actions">
          <button type="button" class="pgc-btn" id="pgc-review-btn" disabled>Review</button>
        </div>
      </div>
    `;

    card.querySelector("#pgc-review-btn")?.addEventListener("click", () => {
      const latest = readSavedGamesList()[0];
      if (latest) openReviewPage(latest);
    });

    const moveBar = document.getElementById("move-bar");
    const shell = document.querySelector(".app-shell");
    if (moveBar && moveBar.parentNode) {
      moveBar.insertAdjacentElement("afterend", card);
    } else if (shell) {
      shell.appendChild(card);
    } else {
      document.body.appendChild(card);
    }

    return card;
  }

  function renderPastGameCard() {
    const card = ensurePastGameCard();
    const games = readSavedGamesList();
    const latest = games[0] || null;

    const badgeEl = card.querySelector("#pgc-status-badge");
    const matchupEl = card.querySelector("#pgc-matchup");
    const metaEl = card.querySelector("#pgc-meta");
    const reviewBtn = card.querySelector("#pgc-review-btn");

    if (!latest) {
      if (badgeEl) badgeEl.textContent = "0 saved";
      if (matchupEl) matchupEl.textContent = "No saved game yet";
      if (metaEl) metaEl.textContent = "Play moves to save automatically";
      if (reviewBtn) reviewBtn.disabled = true;
      return;
    }

    const moveCount = Array.isArray(latest.moves) ? latest.moves.length : 0;
    const resultLabel = latest.result && latest.result !== "*" ? latest.result : "In progress";
    const timeLabel = latest.savedAt
      ? new Date(latest.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "";

    if (badgeEl) badgeEl.textContent = `${games.length} saved`;
    if (matchupEl) matchupEl.textContent = `${latest.white || "White"} vs ${latest.black || "Black"}`;
    if (metaEl) {
      metaEl.textContent = `${moveCount} moves · ${resultLabel}${timeLabel ? ` · ${timeLabel}` : ""}`;
    }
    if (reviewBtn) reviewBtn.disabled = !latest.pgn;
  }

  const origWriteSavedGamesList = writeSavedGamesList;
  writeSavedGamesList = function (list) {
    const res = origWriteSavedGamesList(list);
    renderPastGameCard();
    return res;
  };

  window.addEventListener(GAMES_UPDATED_EVENT, renderPastGameCard);
  window.addEventListener("storage", (e) => {
    if (!e.key || e.key === SAVED_GAMES_KEY || e.key === LEGACY_SAVED_GAMES_KEY) {
      renderPastGameCard();
    }
  });

  renderPastGameCard();
  app.renderBoard();
  app.renderMoveBar();
  initializeMaiaInBackground().catch(() => {});
  if (app.mode === "chess" && app.game.turn() !== app.playerColor) {
    runMaiaTurn();
  }
})(window.ChessApp);