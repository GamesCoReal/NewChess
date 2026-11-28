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
            <div class="endgame-stat-row"><span>Book:</span><span id="endgame-you-book"></span></div>
            <div class="endgame-stat-row"><span>Excellent:</span><span id="endgame-you-excellent"></span></div>
          </div>
          <div class="endgame-col">
            <div class="endgame-col-title">Maia</div>
            <div class="endgame-stat-row"><span>-%</span></div>
            <div class="endgame-stat-row"><span>moves:</span><span id="endgame-maia-moves">0</span></div>
            <div class="endgame-stat-row"><span>Book:</span><span id="endgame-maia-book"></span></div>
            <div class="endgame-stat-row"><span>Excellent:</span><span id="endgame-maia-excellent"></span></div>
          </div>
        </div>
        <button type="button" class="endgame-close-btn" id="endgame-close-btn">Close</button>
      </div>
    `;

    popup.querySelector("#endgame-close-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      popup.classList.add("hidden");
    });

    app.boardEl.appendChild(popup);
    return popup;
  }

  // winnerColor: "w" | "b" | "draw"
  // how: "resign" | "checkmate" | "stalemate" | "draw"
  function endGame(winnerColor, how) {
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
    popup.querySelector("#endgame-you-book").textContent = "";
    popup.querySelector("#endgame-you-excellent").textContent = "";
    popup.querySelector("#endgame-maia-book").textContent = "";
    popup.querySelector("#endgame-maia-excellent").textContent = "";

    popup.classList.remove("hidden");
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

  app.endgame = { endGame, checkAndHandleGameOver };
  window.endGame = endGame;
})(window.ChessApp);