(function (app) {
  app.renderBoard();
  app.renderMoveBar();

  app.play.initializeMaiaInBackground().catch(() => {});
  if (app.game.turn() !== app.playerColor) {
    app.play.runMaiaTurn();
  }

  window.buttonSettings = function () {};

  window.buttonChess = function () {
    if (app.mode === "review") {
      app.review.exitReview();
      return;
    }
    app.mode = "chess";
    app.selectedSquare = null;
    app.legalTargets = [];
    app.renderBoard();
    app.renderMoveBar();
  };

  window.chessModeButtons = function () {};
})(window.ChessApp);