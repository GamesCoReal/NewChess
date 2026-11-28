(function (app) {
  let engine = window.engine || null;
  let maiaReady = false;
  let maiaLoadError = null;
  let maiaInitPromise = null;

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
          tensorRef.initMoveTables("./engines/maia3/data/"),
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
      app.renderBoard();
      app.renderMoveBar();
      app.endgame.checkAndHandleGameOver();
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
        app.renderBoard();
        app.renderMoveBar();

        if (app.endgame.checkAndHandleGameOver()) return;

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
    app.endgame.endGame(winnerColor, "resign");
    app.renderBoard();

    const existingGames = JSON.parse(localStorage.getItem(app.SAVED_GAMES_KEY) || "[]");
    existingGames.push({
      id: Date.now(),
      date: new Date().toISOString(),
      playerColor: app.playerColor,
      maiaElo: app.maiaElo,
      result: app.playerColor === "w" ? "0-1" : "1-0",
      reason: "resignation",
      pgn: app.game.pgn(),
      fen: app.game.fen(),
      moves: app.game.history()
    });
    localStorage.setItem(app.SAVED_GAMES_KEY, JSON.stringify(existingGames));
  }

  app.play = {
    initializeMaiaInBackground,
    runMaiaTurn,
    handleSquareClick,
    resignGame
  };

  window.buttonResign = resignGame;
  window.buttonDraw = function () {};
  window.buttonFlip = function () {
    app.isFlipped = !app.isFlipped;
    app.renderBoard();
  };
})(window.ChessApp);