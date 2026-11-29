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
    maiaThinking: false,
    maiaTurnInFlight: false,
    maiaTurnFailed: false,
    selectedSquare: null,
    legalTargets: [],
    lastMove: null,
    activeRating: null,
    bestMoveArrows: {
      maia: null,
      stockfish: null
    },
    lastEndGameState: null,

    boardEl: document.getElementById("board"),
    moveBarEl: document.getElementById("move-bar"),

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

    squareToCenterPercent(square) {
      if (!square || square.length < 2) return null;
      const fileIdx = square.charCodeAt(0) - 97;
      const rankIdx = parseInt(square[1], 10) - 1;
      if (fileIdx < 0 || fileIdx > 7 || rankIdx < 0 || rankIdx > 7) return null;

      const col = this.isFlipped ? 7 - fileIdx : fileIdx;
      const row = this.isFlipped ? rankIdx : 7 - rankIdx;
      return {
        x: (col + 0.5) * 12.5,
        y: (row + 0.5) * 12.5
      };
    },

    renderBoardArrows() {
      if (!this.boardEl) return;
      const maiaUci = this.bestMoveArrows?.maia;
      const sfUci = this.bestMoveArrows?.stockfish;
      if (!maiaUci && !sfUci) return;

      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("class", "board-arrows-svg");
      svg.setAttribute("viewBox", "0 0 100 100");

      const defs = document.createElementNS(ns, "defs");
      const addMarker = (id, color) => {
        const marker = document.createElementNS(ns, "marker");
        marker.setAttribute("id", id);
        marker.setAttribute("markerWidth", "4");
        marker.setAttribute("markerHeight", "4");
        marker.setAttribute("refX", "2.6");
        marker.setAttribute("refY", "2");
        marker.setAttribute("orient", "auto");
        const poly = document.createElementNS(ns, "polygon");
        poly.setAttribute("points", "0 0, 4 2, 0 4");
        poly.setAttribute("fill", color);
        marker.appendChild(poly);
        defs.appendChild(marker);
      };

      addMarker("arrow-head-maia", "#3b82f6");
      addMarker("arrow-head-sf", "#ef4444");
      svg.appendChild(defs);

      const drawArrow = (uci, color, markerId, offset = 0) => {
        if (!uci || uci.length < 4) return;
        const start = this.squareToCenterPercent(uci.slice(0, 2));
        const end = this.squareToCenterPercent(uci.slice(2, 4));
        if (!start || !end) return;

        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.1) return;

        const ux = dx / len;
        const uy = dy / len;
        const px = -uy * offset;
        const py = ux * offset;

        const x1 = start.x + ux * 2.4 + px;
        const y1 = start.y + uy * 2.4 + py;
        const x2 = end.x - ux * 3.2 + px;
        const y2 = end.y - uy * 3.2 + py;

        const line = document.createElementNS(ns, "line");
        line.setAttribute("x1", x1.toFixed(2));
        line.setAttribute("y1", y1.toFixed(2));
        line.setAttribute("x2", x2.toFixed(2));
        line.setAttribute("y2", y2.toFixed(2));
        line.setAttribute("stroke", color);
        line.setAttribute("stroke-width", "1.9");
        line.setAttribute("stroke-linecap", "round");
        line.setAttribute("stroke-opacity", "0.88");
        line.setAttribute("marker-end", `url(#${markerId})`);
        svg.appendChild(line);
      };

      const sameMove = maiaUci && sfUci && maiaUci.slice(0, 4) === sfUci.slice(0, 4);
      if (maiaUci) drawArrow(maiaUci, "#3b82f6", "arrow-head-maia", sameMove ? -0.9 : 0);
      if (sfUci) drawArrow(sfUci, "#ef4444", "arrow-head-sf", sameMove ? 0.9 : 0);

      this.boardEl.appendChild(svg);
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

      this.renderBoardArrows();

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
