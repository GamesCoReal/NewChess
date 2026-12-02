(function () {
  "use strict";

  const app = window.NewChessApp || (window.NewChessApp = {});
  const SAVED_GAMES_KEY = "newchess_saved_games_v1";
  const LEGACY_SAVED_GAMES_KEY = "chess_saved_games";
  const GAMES_UPDATED_EVENT = "newchess:games-updated";

  const game = new Chess();

  app.state = app.state || {
    fen: game.fen(),
    playerColor: "w",
    orientation: "w",
    yourElo: 250,
    maiaElo: 250,
    gameNumber: 1,
    totalGames: 4,
    initialTimeMs: 10 * 60 * 1000,
    whiteTimeMs: 10 * 60 * 1000,
    blackTimeMs: 10 * 60 * 1000,
    gameOver: false,
    result: "*"
  };

  let selectedSquare = null;
  let lastMove = null;
  let moveHistoryVerbose = [];
  let moveTimeDeltasMs = [];
  let moveWhiteClocksMs = [];
  let moveBlackClocksMs = [];
  let clockInterval = null;
  let lastTickPerf = 0;
  let moveStartPerf = 0;

  /**
   * Clocks stay paused until 2 half-moves (ply >= 2) have been played:
   * - If you are White: you move (ply 1), Black moves (ply 2) -> your clock starts;
   *   then on your next move (ply 3), Black's clock starts, alternating normally.
   * - If you are Black: White moves (ply 1), you move (ply 2) -> White's clock starts;
   *   then on White's next move (ply 3), your clock starts, alternating normally.
   */
  function getActiveClockColor() {
    if (app.state.gameOver) return null;
    const ply = moveHistoryVerbose.length;
    if (ply < 2) return null;
    return game.turn();
  }

  function formatClock(ms) {
    const safeMs = Math.max(0, Math.floor(Number(ms) || 0));
    const totalSec = Math.ceil(safeMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function renderClocks() {
    const orientation = app.state.orientation === "b" ? "b" : "w";
    const topLabel = document.getElementById("top-player-label");
    const bottomLabel = document.getElementById("bottom-player-label");
    const topClock = document.getElementById("top-clock-label");
    const bottomClock = document.getElementById("bottom-clock-label");

    const whiteName =
      app.state.playerColor === "w"
        ? `You(${app.state.yourElo})`
        : `Maia (${app.state.maiaElo})`;
    const blackName =
      app.state.playerColor === "b"
        ? `You(${app.state.yourElo})`
        : `Maia (${app.state.maiaElo})`;

    if (orientation === "b") {
      if (topLabel) topLabel.textContent = whiteName;
      if (bottomLabel) bottomLabel.textContent = blackName;
      if (topClock) topClock.textContent = formatClock(app.state.whiteTimeMs);
      if (bottomClock) bottomClock.textContent = formatClock(app.state.blackTimeMs);
    } else {
      if (topLabel) topLabel.textContent = blackName;
      if (bottomLabel) bottomLabel.textContent = whiteName;
      if (topClock) topClock.textContent = formatClock(app.state.blackTimeMs);
      if (bottomClock) bottomClock.textContent = formatClock(app.state.whiteTimeMs);
    }
  }

  function tickClocks() {
    const now = performance.now();
    if (!lastTickPerf) {
      lastTickPerf = now;
      return;
    }
    const elapsed = now - lastTickPerf;
    lastTickPerf = now;

    const activeColor = getActiveClockColor();
    if (!activeColor) return;

    if (activeColor === "w") {
      app.state.whiteTimeMs = Math.max(0, app.state.whiteTimeMs - elapsed);
      if (app.state.whiteTimeMs <= 0) {
        finishGame("0-1", "White flagged");
      }
    } else {
      app.state.blackTimeMs = Math.max(0, app.state.blackTimeMs - elapsed);
      if (app.state.blackTimeMs <= 0) {
        finishGame("1-0", "Black flagged");
      }
    }

    renderClocks();
  }

  function startClockLoop() {
    if (clockInterval) clearInterval(clockInterval);
    lastTickPerf = performance.now();
    clockInterval = setInterval(tickClocks, 100);
  }

  function getRootPrefix() {
    const bodyRoot = document.body?.dataset?.root;
    if (bodyRoot) return bodyRoot;
    return "../";
  }

  function pieceImgUrl(color, type) {
    const root = getRootPrefix();
    return `${root}assets/visuals/pieces/${color}${String(type || "p").toLowerCase()}.png`;
  }

  function renderStatusBanner(extraText = "") {
    const banner = document.getElementById("status-banner");
    if (!banner) return;
    if (extraText) {
      banner.textContent = extraText;
      return;
    }
    banner.textContent = `Game ${app.state.gameNumber} of ${app.state.totalGames} - Opponent: ${app.state.maiaElo} Elo`;
  }

  function renderMoveBar() {
    const bar = document.getElementById("move-bar");
    if (!bar) return;
    if (!moveHistoryVerbose.length) {
      bar.textContent = "No moves yet";
      return;
    }
    const parts = [];
    for (let i = 0; i < moveHistoryVerbose.length; i++) {
      const mv = moveHistoryVerbose[i];
      const num = Math.floor(i / 2) + 1;
      parts.push(i % 2 === 0 ? `${num}. ${mv.san}` : mv.san);
    }
    bar.textContent = parts.join(" ");
  }

  function renderBoard() {
    const boardEl = document.getElementById("board");
    if (!boardEl) return;

    const orientation = app.state.orientation === "b" ? "b" : "w";
    const files = orientation === "b" ? "hgfedcba" : "abcdefgh";
    const ranks = orientation === "b" ? "12345678" : "87654321";
    const grid = game.board();

    boardEl.replaceChildren();

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const sq = `${files[c]}${ranks[r]}`;
        const boardRow = orientation === "b" ? 7 - r : r;
        const boardCol = orientation === "b" ? 7 - c : c;
        const piece = grid[boardRow][boardCol];

        const sqEl = document.createElement("div");
        const isDark = (r + c) % 2 === 1;
        sqEl.className = `square ${isDark ? "dark" : "light"}`;
        if (selectedSquare === sq) sqEl.classList.add("selected");
        if (lastMove && (lastMove.from === sq || lastMove.to === sq)) {
          sqEl.classList.add("last-move");
        }

        if (piece) {
          const img = document.createElement("img");
          img.className = "piece-img";
          img.src = pieceImgUrl(piece.color, piece.type);
          img.alt = `${piece.color}${piece.type}`;
          sqEl.appendChild(img);
        }

        sqEl.addEventListener("click", () => handleSquareClick(sq));
        boardEl.appendChild(sqEl);
      }
    }

    app.state.fen = game.fen();
    renderClocks();
    renderMoveBar();
  }

  function readSavedGames() {
    const list = [];
    const seen = new Set();
    for (const key of [SAVED_GAMES_KEY, LEGACY_SAVED_GAMES_KEY]) {
      try {
        const raw = JSON.parse(localStorage.getItem(key) || "[]");
        if (!Array.isArray(raw)) continue;
        for (const item of raw) {
          if (!item || !item.pgn) continue;
          const id = item.id != null ? String(item.id) : `${item.date || ""}|${item.pgn}`;
          if (seen.has(id)) continue;
          seen.add(id);
          list.push(item);
        }
      } catch {}
    }
    return list;
  }

  function formatOutcomeLabel(entry) {
    if (entry.outcomeText) return String(entry.outcomeText);
    const pColor = entry.playerColor === "b" ? "b" : "w";
    const res = String(entry.result || "").trim();
    if (res === "1-0") return pColor === "w" ? "You won" : "You lost";
    if (res === "0-1") return pColor === "b" ? "You won" : "You lost";
    if (res === "1/2-1/2") return "Draw";
    return res || "Game";
  }

  function renderPastGameBoxes() {
    let grid = document.getElementById("past-games-grid");
    if (!grid) {
      grid = document.createElement("div");
      grid.id = "past-games-grid";
      grid.className = "past-games-grid";
      const shell = document.querySelector(".app-shell");
      if (shell) shell.appendChild(grid);
    }

    grid.replaceChildren();
    const games = readSavedGames();
    if (!games.length) return;

    for (const entry of games) {
      const boxBtn = document.createElement("button");
      boxBtn.type = "button";
      boxBtn.className = "past-game-box";

      const label = formatOutcomeLabel(entry);
      const resultEl = document.createElement("div");
      resultEl.className = `pgb-result${
        /won/i.test(label) ? " is-win" : /lost/i.test(label) ? " is-loss" : ""
      }`;
      resultEl.textContent = label;

      const metaEl = document.createElement("div");
      metaEl.className = "pgb-meta";
      const moveCount = Array.isArray(entry.moves) ? entry.moves.length : 0;
      metaEl.textContent = `Maia ${entry.maiaElo ?? "—"} · ${moveCount} moves`;

      boxBtn.appendChild(resultEl);
      boxBtn.appendChild(metaEl);

      boxBtn.addEventListener("click", () => {
        try {
          if (app.REVIEW_HANDOFF_KEY) {
            localStorage.setItem(app.REVIEW_HANDOFF_KEY, JSON.stringify(entry));
          }
        } catch {}
        const root = getRootPrefix();
        window.location.href = `${root}review/index.html`;
      });

      grid.appendChild(boxBtn);
    }
  }

  function saveFinishedGame(resultStr, reasonText) {
    const pgn = game.pgn();
    if (!moveHistoryVerbose.length) return;

    const pColor = app.state.playerColor === "b" ? "b" : "w";
    let outcomeText = reasonText || resultStr;
    if (resultStr === "1-0") outcomeText = pColor === "w" ? "You won" : "You lost";
    else if (resultStr === "0-1") outcomeText = pColor === "b" ? "You won" : "You lost";
    else if (resultStr === "1/2-1/2") outcomeText = "Draw";

    const record = {
      id: Date.now(),
      date: new Date().toISOString(),
      pgn,
      result: resultStr,
      outcomeText,
      playerColor: pColor,
      yourElo: app.state.yourElo,
      maiaElo: app.state.maiaElo,
      moves: moveHistoryVerbose.map((m) => m.san),
      moveTimesMs: moveTimeDeltasMs.slice(),
      whiteClocksMs: moveWhiteClocksMs.slice(),
      blackClocksMs: moveBlackClocksMs.slice()
    };

    try {
      const existing = readSavedGames();
      existing.unshift(record);
      localStorage.setItem(SAVED_GAMES_KEY, JSON.stringify(existing));
      window.dispatchEvent(new CustomEvent(GAMES_UPDATED_EVENT));
    } catch {}

    renderPastGameBoxes();
  }

  function finishGame(resultStr, reasonText) {
    if (app.state.gameOver) return;
    app.state.gameOver = true;
    app.state.result = resultStr;
    if (clockInterval) {
      clearInterval(clockInterval);
      clockInterval = null;
    }
    renderStatusBanner(reasonText || `Game Over (${resultStr})`);
    renderClocks();
    saveFinishedGame(resultStr, reasonText);
  }

  function checkAutoGameEnd() {
    if (game.in_checkmate()) {
      const winner = game.turn() === "w" ? "0-1" : "1-0";
      finishGame(winner, "Checkmate");
      return true;
    }
    if (
      game.in_draw() ||
      game.in_stalemate() ||
      game.in_threefold_repetition() ||
      game.insufficient_material()
    ) {
      finishGame("1/2-1/2", "Draw");
      return true;
    }
    return false;
  }

  function applyMoveObj(mvInput) {
    if (app.state.gameOver) return null;
    const now = performance.now();
    const prevWhite = app.state.whiteTimeMs;
    const prevBlack = app.state.blackTimeMs;
    const movedColor = game.turn();
    const wasClockTickingForMovedColor =
      getActiveClockColor() === movedColor && moveStartPerf > 0;

    const moved = game.move(mvInput);
    if (!moved) return null;

    const elapsedSinceMoveStart = wasClockTickingForMovedColor
      ? Math.max(0, Math.round(now - moveStartPerf))
      : 0;

    moveHistoryVerbose.push(moved);
    moveTimeDeltasMs.push(elapsedSinceMoveStart);
    moveWhiteClocksMs.push(Math.round(prevWhite));
    moveBlackClocksMs.push(Math.round(prevBlack));

    lastMove = { from: moved.from, to: moved.to };
    selectedSquare = null;
    lastTickPerf = now;
    moveStartPerf = getActiveClockColor() ? now : 0;

    renderBoard();
    checkAutoGameEnd();
    return moved;
  }

  async function maybeMakeOpponentMove() {
    if (app.state.gameOver) return;
    const oppColor = app.state.playerColor === "w" ? "b" : "w";
    if (game.turn() !== oppColor) return;

    const legalMoves = game.moves({ verbose: true });
    if (!legalMoves.length) return;

    let chosen = null;
    try {
      if (typeof window.MaiaEngine === "function") {
        if (!app._maia) {
          app._maia = new window.MaiaEngine();
          if (typeof app._maia.init === "function") await app._maia.init();
        }
        const pred = await app._maia.predict?.(game.fen(), { elo: app.state.maiaElo });
        const topUci = Array.isArray(pred)
          ? pred[0]?.uci || pred[0]
          : pred?.moves?.[0]?.uci || pred?.moves?.[0];
        if (typeof topUci === "string" && topUci.length >= 4) {
          chosen = legalMoves.find(
            (m) => m.from === topUci.slice(0, 2) && m.to === topUci.slice(2, 4)
          );
        }
      }
    } catch {}

    if (!chosen) {
      chosen = legalMoves[Math.floor(Math.random() * legalMoves.length)];
    }

    applyMoveObj({
      from: chosen.from,
      to: chosen.to,
      promotion: chosen.promotion || "q"
    });
  }

  async function handleSquareClick(sq) {
    if (app.state.gameOver) return;
    if (game.turn() !== app.state.playerColor) return;

    const pieceOnSq = game.get(sq);
    if (!selectedSquare) {
      if (pieceOnSq && pieceOnSq.color === app.state.playerColor) {
        selectedSquare = sq;
        renderBoard();
      }
      return;
    }

    if (selectedSquare === sq) {
      selectedSquare = null;
      renderBoard();
      return;
    }

    if (pieceOnSq && pieceOnSq.color === app.state.playerColor) {
      selectedSquare = sq;
      renderBoard();
      return;
    }

    const legal = game.moves({ square: selectedSquare, verbose: true });
    const match = legal.find((m) => m.to === sq);
    if (!match) {
      selectedSquare = null;
      renderBoard();
      return;
    }

    const moved = applyMoveObj({
      from: selectedSquare,
      to: sq,
      promotion: match.promotion || "q"
    });

    if (moved && !app.state.gameOver) {
      await maybeMakeOpponentMove();
    }
  }

  function resetMatchState(newPlayerColor) {
    game.reset();
    moveHistoryVerbose = [];
    moveTimeDeltasMs = [];
    moveWhiteClocksMs = [];
    moveBlackClocksMs = [];
    selectedSquare = null;
    lastMove = null;
    app.state.gameOver = false;
    app.state.result = "*";
    if (newPlayerColor === "w" || newPlayerColor === "b") {
      app.state.playerColor = newPlayerColor;
      app.state.orientation = newPlayerColor;
    }
    app.state.whiteTimeMs = app.state.initialTimeMs;
    app.state.blackTimeMs = app.state.initialTimeMs;
    lastTickPerf = performance.now();
    moveStartPerf = 0;
    startClockLoop();
    renderStatusBanner();
    renderBoard();

    if (app.state.playerColor === "b") {
      maybeMakeOpponentMove();
    }
  }

  window.buttonSettings = function buttonSettings() {
    const nextColor = app.state.playerColor === "w" ? "b" : "w";
    resetMatchState(nextColor);
  };

  window.buttonChess = function buttonChess() {
    resetMatchState(app.state.playerColor);
  };

  window.buttonPuzzles = function buttonPuzzles() {
    renderStatusBanner("Puzzles mode");
  };

  window.buttonOpenings = function buttonOpenings() {
    renderStatusBanner("Openings mode");
  };

  window.buttonResign = function buttonResign() {
    if (app.state.gameOver) return;
    const res = app.state.playerColor === "w" ? "0-1" : "1-0";
    finishGame(res, "Resigned");
  };

  window.buttonDraw = function buttonDraw() {
    if (app.state.gameOver) return;
    finishGame("1/2-1/2", "Draw agreed");
  };

  window.buttonFlip = function buttonFlip() {
    app.state.orientation = app.state.orientation === "b" ? "w" : "b";
    renderBoard();
  };

  document.addEventListener("DOMContentLoaded", () => {
    renderStatusBanner();
    renderBoard();
    renderPastGameBoxes();
    startClockLoop();

    if (app.state.playerColor === "b" && moveHistoryVerbose.length === 0) {
      maybeMakeOpponentMove();
    }
  });
})();