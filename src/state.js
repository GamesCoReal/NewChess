(function () {
  const rootPrefix = document.body?.dataset?.root || "../";
  const initialMode = document.body?.dataset?.mode || "chess";

  window.ChessApp = {
    rootPrefix,
    game: new Chess(),
    PIECE_PATH: `${rootPrefix}assets/visuals/pieces`,
    PIECE_EXT: ".png",
    RATING_PATH: `${rootPrefix}assets/visuals/ratings`,
    RATING_FILES: {
      best: "best.png",
      blunder: "blunder.png",
      book: "book.png",
      brilliant: "brilliant.png",
      excellent: "excelent.png",
      good: "good.png",
      great: "great.png",
      inaccuracy: "innacuracy.png",
      miss: "miss.png",
      mistake: "mistake.png"
    },
    SAVED_GAMES_KEY: "chess_saved_games",
    REVIEW_HANDOFF_KEY: "chess_review_handoff",
    COLOR_MAP: { w: "white", b: "black" },
    TYPE_MAP: {
      p: "pawn",
      n: "knight",
      b: "bishop",
      r: "rook",
      q: "queen",
      k: "king"
    },

    mode: initialMode,
    playerColor: "w",
    yourElo: 250,
    maiaElo: 250,
    maiaVersion: "Maia 3",
    isFlipped: false,
    isGameOver: false,
    gameLogged: false,
    maiaThinking: false,
    maiaTurnInFlight: false,
    maiaTurnFailed: false,
    selectedSquare: null,
    legalTargets: [],
    lastMove: null,
    activeRating: null,
    lastEndGameState: null,

    boardEl: document.getElementById("board"),
    moveBarEl: document.getElementById("move-bar"),
    cardsRowEl: document.getElementById("cards-row"),

    getPieceFilename(piece) {
      return `${this.COLOR_MAP[piece.color]}_${this.TYPE_MAP[piece.type]}${this.PIECE_EXT}`;
    },

    getRatingFilename(ratingKey) {
      return this.RATING_FILES[ratingKey] || "good.png";
    },

    getActiveGame() {
      if (this.mode === "review" && this.review?.game) return this.review.game;
      if (this.mode === "puzzles" && this.puzzles?.game) return this.puzzles.game;
      return this.game;
    },

    renderBoard() {
      if (!this.boardEl) return;
      const existingPopup = document.getElementById("endgame-popup");
      const wasPopupVisible = existingPopup && !existingPopup.classList.contains("hidden");

      const activeGame = this.getActiveGame();
      this.boardEl.innerHTML = "";
      const position = activeGame.board();

      const ranks = this.isFlipped ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
      const files = this.isFlipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
      const fileLetters = ["a", "b", "c", "d", "e", "f", "g", "h"];

      ranks.forEach((rankIdx, rPos) => {
        files.forEach((fileIdx, fPos) => {
          const squareName = fileLetters[fileIdx] + (rankIdx + 1);
          const isLight = (rankIdx + fileIdx) % 2 !== 0;

          const sq = document.createElement("div");
          sq.className = `sq ${isLight ? "light" : "dark"}`;
          sq.dataset.square = squareName;

          if (this.lastMove && (this.lastMove.from === squareName || this.lastMove.to === squareName)) {
            sq.classList.add("highlight-last");
          }

          if (this.selectedSquare === squareName) {
            sq.classList.add("selected");
          }

          const piece = position[7 - rankIdx][fileIdx];

          if (this.legalTargets.includes(squareName)) {
            sq.classList.add(piece ? "legal-capture" : "legal-dot");
          }

          if (fPos === 0) {
            const rankLabel = document.createElement("span");
            rankLabel.className = "coord-rank";
            rankLabel.textContent = rankIdx + 1;
            sq.appendChild(rankLabel);
          }

          if (rPos === 7) {
            const fileLabel = document.createElement("span");
            fileLabel.className = "coord-file";
            fileLabel.textContent = fileLetters[fileIdx];
            sq.appendChild(fileLabel);
          }

          if (piece) {
            const img = document.createElement("img");
            img.className = "piece";
            img.src = `${this.PIECE_PATH}/${this.getPieceFilename(piece)}`;
            img.alt = `${this.COLOR_MAP[piece.color]} ${this.TYPE_MAP[piece.type]}`;
            sq.appendChild(img);
          }

          if (this.activeRating && this.activeRating.square === squareName && this.activeRating.key) {
            const badge = document.createElement("img");
            badge.className = "rating-badge";
            badge.src = `${this.RATING_PATH}/${this.getRatingFilename(this.activeRating.key)}`;
            badge.alt = this.activeRating.key;
            sq.appendChild(badge);
          }

          sq.addEventListener("click", () => this.onSquareClick(squareName));
          this.boardEl.appendChild(sq);
        });
      });

      if (this.isGameOver && this.lastEndGameState && wasPopupVisible && this.endgame) {
        this.endgame.endGame(this.lastEndGameState.winnerColor, this.lastEndGameState.how);
      }
    },

    renderMoveBar() {
      if (!this.moveBarEl) return;
      const activeGame = this.getActiveGame();
      const history = activeGame.history();
      this.moveBarEl.innerHTML = "";

      for (let i = 0; i < history.length; i += 2) {
        const numSpan = document.createElement("span");
        numSpan.className = "move-num";
        numSpan.textContent = `${Math.floor(i / 2) + 1}.`;
        this.moveBarEl.appendChild(numSpan);

        const whiteSpan = document.createElement("span");
        whiteSpan.className = "move-san";
        whiteSpan.textContent = history[i];
        this.moveBarEl.appendChild(whiteSpan);

        if (history[i + 1]) {
          const blackSpan = document.createElement("span");
          blackSpan.className = "move-san";
          blackSpan.textContent = history[i + 1];
          this.moveBarEl.appendChild(blackSpan);
        }
      }
    },

    onSquareClick(square) {
      if (this.mode === "chess" && this.play) {
        this.play.handleSquareClick(square);
      } else if (this.mode === "puzzles" && this.puzzles) {
        this.puzzles.handleSquareClick(square);
      }
    }
  };
})();
