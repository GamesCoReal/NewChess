(function (app) {
  app.puzzles = {
    game: null,

    enterPuzzleMode() {
      app.mode = "puzzles";
      app.selectedSquare = null;
      app.legalTargets = [];
      app.lastMove = null;
      app.renderBoard();
      app.renderMoveBar();
    },

    handleSquareClick(square) {
      // Puzzle move handling goes here
    }
  };

  window.buttonPuzzles = function () {
    if (window.location.pathname.includes("/puzzles/")) {
      app.puzzles.enterPuzzleMode();
    } else {
      window.location.href = `${app.rootPrefix}puzzles/index.html`;
    }
  };

  window.buttonChess = function () {
    window.location.href = `${app.rootPrefix}chess/index.html`;
  };

  window.buttonOpenings = function () {};
  window.buttonSettings = function () {};
  window.buttonResign = function () {};
  window.buttonDraw = function () {};
  window.buttonFlip = function () {
    app.isFlipped = !app.isFlipped;
    app.renderBoard();
  };
  window.puzzleModeButtons = function () {};

  app.renderBoard();
  app.renderMoveBar();
})(window.ChessApp);