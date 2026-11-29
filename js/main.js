(function (app) {
  app.renderBoard();
  app.renderMoveBar();

  app.play.initializeMaiaInBackground().catch(() => {});
  if (app.game.turn() !== app.playerColor) {
    app.play.runMaiaTurn();
  }

  document.querySelectorAll(".elo-card[data-pgn]").forEach((card) => {
    card.addEventListener("click", () => {
      if (card.dataset.pgn && app.review?.prepareReview) {
        app.review.prepareReview(card.dataset.pgn, 0, true);
      }
    });
  });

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