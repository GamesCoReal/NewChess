(function (app) {
  app.openings = {
    enterOpeningsMode() {
      app.mode = "openings";
      app.selectedSquare = null;
      app.legalTargets = [];
      app.lastMove = null;
      app.renderBoard();
      app.renderMoveBar();
    }
  };

  window.buttonOpenings = function () {
    app.openings.enterOpeningsMode();
  };
})(window.ChessApp);