const game = new Chess();

const PIECE_PATH = "./assets/visuals/pieces";
const PIECE_EXT = ".png";
const SAVED_GAMES_KEY = "chess_saved_games";

const COLOR_MAP = {
  w: "white",
  b: "black"
};

const TYPE_MAP = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king"
};

let playerColor = "w";
let maiaElo = 250;
let isFlipped = false;
let isGameOver = false;
let maiaThinking = false;
let maiaTurnInFlight = false;
let maiaTurnFailed = false;
let selectedSquare = null;
let legalTargets = [];
let lastMove = null;

// Maia state
let engine = window.engine || null;
let maiaReady = false;
let maiaLoading = false;
let maiaLoadError = null;
let maiaInitPromise = null;

const boardEl = document.getElementById("board");
const moveBarEl = document.getElementById("move-bar");

function getPieceFilename(piece) {
  const colorName = COLOR_MAP[piece.color];
  const typeName = TYPE_MAP[piece.type];
  return `${colorName}_${typeName}${PIECE_EXT}`;
}

function renderBoard() {
  boardEl.innerHTML = "";
  const position = game.board();

  const ranks = isFlipped ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const files = isFlipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const fileLetters = ["a", "b", "c", "d", "e", "f", "g", "h"];

  ranks.forEach((rankIdx, rPos) => {
    files.forEach((fileIdx, fPos) => {
      const squareName = fileLetters[fileIdx] + (rankIdx + 1);
      const isLight = (rankIdx + fileIdx) % 2 !== 0;

      const sq = document.createElement("div");
      sq.className = `sq ${isLight ? "light" : "dark"}`;
      sq.dataset.square = squareName;

      if (lastMove && (lastMove.from === squareName || lastMove.to === squareName)) {
        sq.classList.add("highlight-last");
      }

      if (selectedSquare === squareName) {
        sq.classList.add("selected");
      }

      const piece = position[7 - rankIdx][fileIdx];

      if (legalTargets.includes(squareName)) {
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
        img.src = `${PIECE_PATH}/${getPieceFilename(piece)}`;
        img.alt = `${COLOR_MAP[piece.color]} ${TYPE_MAP[piece.type]}`;
        sq.appendChild(img);
      }

      sq.addEventListener("click", () => handleSquareClick(squareName));
      boardEl.appendChild(sq);
    });
  });
}

function renderMoveBar() {
  const history = game.history();
  moveBarEl.innerHTML = "";

  for (let i = 0; i < history.length; i += 2) {
    const numSpan = document.createElement("span");
    numSpan.className = "move-num";
    numSpan.textContent = `${Math.floor(i / 2) + 1}.`;
    moveBarEl.appendChild(numSpan);

    const whiteSpan = document.createElement("span");
    whiteSpan.className = "move-san";
    whiteSpan.textContent = history[i];
    moveBarEl.appendChild(whiteSpan);

    if (history[i + 1]) {
      const blackSpan = document.createElement("span");
      blackSpan.className = "move-san";
      blackSpan.textContent = history[i + 1];
      moveBarEl.appendChild(blackSpan);
    }
  }
}

function initializeMaiaInBackground() {
  if (maiaReady && engine) return Promise.resolve();
  if (maiaInitPromise) return maiaInitPromise;

  maiaLoading = true;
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
      maiaTurnFailed = false;
      return true;
    } catch (err) {
      maiaReady = false;
      maiaLoadError = err;
      console.error("Maia failed to initialize:", err);
      throw err;
    } finally {
      maiaLoading = false;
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
    isGameOver ||
    game.game_over() ||
    maiaThinking ||
    maiaTurnInFlight ||
    maiaTurnFailed ||
    game.turn() === playerColor
  ) {
    return;
  }

  maiaThinking = true;
  maiaTurnInFlight = true;
  try {
    await waitForMaia();
    if (isGameOver || game.game_over() || game.turn() === playerColor) return;

    const evalResult = await engine.evaluate(game, maiaElo, maiaElo);
    const uci = evalResult?.policy ? Object.keys(evalResult.policy)[0] : null;
    if (!uci || uci.length < 4) {
      throw new Error("Maia returned no valid move.");
    }

    const move = game.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci.slice(4) : "q"
    });

    if (!move) {
      throw new Error("Maia returned an illegal move: " + uci);
    }

    maiaTurnFailed = false;
    lastMove = { from: move.from, to: move.to };
    renderBoard();
    renderMoveBar();
  } catch (err) {
    maiaTurnFailed = true;
    console.error("Maia turn error:", err);
  } finally {
    maiaTurnInFlight = false;
    maiaThinking = false;
  }
}

async function handleSquareClick(square) {
  if (isGameOver || game.game_over() || maiaThinking) return;

  if (selectedSquare && game.turn() === playerColor) {
    const move = game.move({
      from: selectedSquare,
      to: square,
      promotion: "q"
    });

    if (move) {
      maiaTurnFailed = false;
      lastMove = { from: move.from, to: move.to };
      selectedSquare = null;
      legalTargets = [];
      renderBoard();
      renderMoveBar();

      if (!game.game_over() && game.turn() !== playerColor) {
        await runMaiaTurn();
      }
      return;
    }
  }

  const piece = game.get(square);
  if (piece && piece.color === playerColor && game.turn() === playerColor) {
    selectedSquare = square;
    legalTargets = game.moves({ square, verbose: true }).map((m) => m.to);
  } else {
    selectedSquare = null;
    legalTargets = [];
  }

  renderBoard();
}

renderBoard();
renderMoveBar();
initializeMaiaInBackground().catch(() => {});
if (game.turn() !== playerColor) {
  runMaiaTurn();
}

function buttonSettings() {

}

function buttonChess() {

}

function buttonPuzzles() {

}

function buttonOpenings() {

}

function buttonResign() {
  if (isGameOver) return;

  isGameOver = true;
  maiaThinking = false;
  selectedSquare = null;
  legalTargets = [];
  renderBoard();

  const existingGames = JSON.parse(localStorage.getItem(SAVED_GAMES_KEY) || "[]");
  const savedRecord = {
    id: Date.now(),
    date: new Date().toISOString(),
    playerColor,
    maiaElo,
    result: playerColor === "w" ? "0-1" : "1-0",
    reason: "resignation",
    pgn: game.pgn(),
    fen: game.fen(),
    moves: game.history()
  };

  existingGames.push(savedRecord);
  localStorage.setItem(SAVED_GAMES_KEY, JSON.stringify(existingGames));
}

function buttonDraw() {

}

function buttonFlip() {
  isFlipped = !isFlipped;
  renderBoard();
}

function reviewModeButtons() {

}

function chessModeButtons() {

}

function puzzleModeButtons() {

}