(function (app) {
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

  function getFittingOpeningMoves(maxChars = 24) {
    const history = app.game.history();
    if (!history.length) return "";

    const pairs = [];
    for (let i = 0; i < history.length; i += 2) {
      const moveNum = Math.floor(i / 2) + 1;
      const whiteMove = history[i];
      const blackMove = history[i + 1];
      pairs.push(blackMove ? `${moveNum}. ${whiteMove} ${blackMove}` : `${moveNum}. ${whiteMove}`);
    }

    let fitted = "";
    for (const part of pairs) {
      const next = fitted ? `${fitted} ${part}` : part;
      if (next.length > maxChars) {
        return fitted ? `${fitted}...` : `${part.slice(0, maxChars - 3)}...`;
      }
      fitted = next;
    }
    return fitted;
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
    popup.querySelector("#endgame-you-book").textContent = String(s.youB);
    popup.querySelector("#endgame-you-miss").textContent = String(s.youM);
    popup.querySelector("#endgame-you-blunder").textContent = String(s.youX);
    popup.querySelector("#endgame-you-avg-delta").textContent = `WDL Δ ${s.youAvgDelta}`;

    popup.querySelector("#endgame-maia-book").textContent = String(s.maiaB);
    popup.querySelector("#endgame-maia-miss").textContent = String(s.maiaM);
    popup.querySelector("#endgame-maia-blunder").textContent = String(s.maiaX);
    popup.querySelector("#endgame-maia-avg-delta").textContent = `WDL Δ ${s.maiaAvgDelta}`;
  }

  function saveFinishedGameRecord(winnerColor, how) {
    const delta = getDeltaString(winnerColor, how);
    const s = getCurrentComputedStats();

    const record = {
      id: Date.now(),
      date: new Date().toISOString(),
      playerColor: app.playerColor,
      winnerColor,
      how,
      delta,
      yourElo: app.yourElo,
      maiaElo: app.maiaElo,
      maiaVersion: app.maiaVersion,
      stats: s,
      pgn: app.game.pgn(),
      fen: app.game.fen(),
      moves: app.game.history(),
      movesLine: getFittingOpeningMoves()
    };

    const existingGames = JSON.parse(localStorage.getItem(app.SAVED_GAMES_KEY) || "[]");
    existingGames.push(record);
    localStorage.setItem(app.SAVED_GAMES_KEY, JSON.stringify(existingGames));
    return record;
  }

  function appendBottomGameCard(record) {
    if (!app.cardsRowEl) app.cardsRowEl = document.getElementById("cards-row");
    if (!app.cardsRowEl) return;

    const s = record.stats || getCurrentComputedStats();

    const card = document.createElement("div");
    card.className = "elo-card";
    card.dataset.pgn = record.pgn || "";
    card.innerHTML = `
      <div class="card-header">
        <span class="card-delta">${record.delta}</span>
        <span class="card-label">ELO PLACEMENT</span>
      </div>
      <div class="card-grid">
        <div class="card-col">
          <div class="col-title">You</div>
          <div>${record.yourElo}</div>
          <div>-%</div>
          <div>B ${s.youB}</div>
          <div>M ${s.youM}</div>
          <div>X ${s.youX}</div>
          <div>WDL Δ ${s.youAvgDelta}</div>
        </div>
        <div class="card-divider"></div>
        <div class="card-col">
          <div class="col-title">Maia</div>
          <div>${record.maiaVersion} (${record.maiaElo})</div>
          <div>-%</div>
          <div>B ${s.maiaB}</div>
          <div>M ${s.maiaM}</div>
          <div>X ${s.maiaX}</div>
          <div>WDL Δ ${s.maiaAvgDelta}</div>
        </div>
      </div>
      <div class="card-footer">${record.movesLine}</div>
    `;

    card.addEventListener("click", () => {
      if (record.pgn && app.review?.prepareReview) {
        app.review.prepareReview(record.pgn, 0, true);
      }
    });

    app.cardsRowEl.appendChild(card);
  }

  function commitEndGameToBottom() {
    if (app.gameLogged || !app.lastEndGameState) return null;
    app.gameLogged = true;
    const record = saveFinishedGameRecord(app.lastEndGameState.winnerColor, app.lastEndGameState.how);
    appendBottomGameCard(record);
    return record;
  }

  function startNewGameFromEndgame() {
    commitEndGameToBottom();
    document.getElementById("endgame-popup")?.classList.add("hidden");

    app.game = new Chess();
    app.mode = "chess";
    app.isGameOver = false;
    app.gameLogged = false;
    app.maiaThinking = false;
    app.maiaTurnInFlight = false;
    app.maiaTurnFailed = false;
    app.selectedSquare = null;
    app.legalTargets = [];
    app.lastMove = null;
    app.lastEndGameState = null;

    app.renderBoard();
    app.renderMoveBar();

    if (app.game.turn() !== app.playerColor && app.play?.runMaiaTurn) {
      app.play.runMaiaTurn();
    }
  }

  function reviewGameFromEndgame() {
    const record = commitEndGameToBottom();
    document.getElementById("endgame-popup")?.classList.add("hidden");
    app.isGameOver = false;

    if (record && app.review?.prepareReview) {
      app.review.prepareReview(record.pgn, 0, true);
    }
  }

  function ensurePopup() {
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
            <div class="endgame-stat-row"><span>-%</span></div>
            <div class="endgame-stat-row"><span>moves:</span><span id="endgame-you-moves">0</span></div>
            <div class="endgame-stat-row"><span>B:</span><span id="endgame-you-book">0</span></div>
            <div class="endgame-stat-row"><span>M:</span><span id="endgame-you-miss">0</span></div>
            <div class="endgame-stat-row"><span>X:</span><span id="endgame-you-blunder">0</span></div>
            <div class="endgame-stat-row"><span id="endgame-you-avg-delta">WDL Δ 0.0%</span></div>
          </div>
          <div class="endgame-col">
            <div class="endgame-col-title">Maia</div>
            <div class="endgame-stat-row"><span>-%</span></div>
            <div class="endgame-stat-row"><span>moves:</span><span id="endgame-maia-moves">0</span></div>
            <div class="endgame-stat-row"><span>B:</span><span id="endgame-maia-book">0</span></div>
            <div class="endgame-stat-row"><span>M:</span><span id="endgame-maia-miss">0</span></div>
            <div class="endgame-stat-row"><span>X:</span><span id="endgame-maia-blunder">0</span></div>
            <div class="endgame-stat-row"><span id="endgame-maia-avg-delta">WDL Δ 0.0%</span></div>
          </div>
        </div>
        <div class="endgame-actions">
          <button type="button" class="endgame-btn" id="endgame-new-game-btn">New Game</button>
          <button type="button" class="endgame-btn" id="endgame-review-btn">Review</button>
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

    app.boardEl.appendChild(popup);
    return popup;
  }

  // winnerColor: "w" | "b" | "draw"
  // how: "resign" | "checkmate" | "stalemate" | "draw"
  async function endGame(winnerColor, how) {
    app.isGameOver = true;
    app.maiaThinking = false;
    app.selectedSquare = null;
    app.legalTargets = [];
    app.lastEndGameState = { winnerColor, how };

    const popup = ensurePopup();
    const { yourMoves, maiaMoves } = countMovesBySide();

    const titleEl = popup.querySelector("#endgame-title");
    const subEl = popup.querySelector("#endgame-sub");

    if (winnerColor === "draw" || how === "stalemate" || how === "draw") {
      titleEl.textContent = "Draw";
    } else if (winnerColor === "w") {
      titleEl.textContent = "White wins";
    } else if (winnerColor === "b") {
      titleEl.textContent = "Black wins";
    } else {
      titleEl.textContent = "Game over";
    }

    subEl.textContent = how ? `by ${how}` : "";

    popup.querySelector("#endgame-you-moves").textContent = String(yourMoves);
    popup.querySelector("#endgame-maia-moves").textContent = String(maiaMoves);
    applyStatsToPopup(popup);

    popup.classList.remove("hidden");

    const pgn = app.game.pgn();
    if (pgn && app.review?.prepareReview) {
      await app.review.prepareReview(pgn, 0, false);
      applyStatsToPopup(popup);
    }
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

  app.endgame = {
    endGame,
    checkAndHandleGameOver,
    commitEndGameToBottom,
    startNewGameFromEndgame,
    reviewGameFromEndgame
  };
  window.endGame = endGame;
})(window.ChessApp);