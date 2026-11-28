(function (app) {
  app.review = {
    game: null,
    moves: [],
    index: 0,

    openSavedGame(savedRecord) {
      if (!savedRecord?.pgn) return;
      const reviewGame = new Chess();
      if (!reviewGame.load_pgn(savedRecord.pgn)) return;

      this.moves = reviewGame.history({ verbose: true });
      reviewGame.reset();
      this.game = reviewGame;
      this.index = 0;

      app.mode = "review";
      app.selectedSquare = null;
      app.legalTargets = [];
      app.lastMove = null;
      app.renderBoard();
      app.renderMoveBar();
    },

    exitReview() {
      this.game = null;
      this.moves = [];
      this.index = 0;
      app.mode = "chess";
      app.selectedSquare = null;
      app.legalTargets = [];
      app.renderBoard();
      app.renderMoveBar();
    }
  };

  window.reviewModeButtons = function () {};
})(window.ChessApp);