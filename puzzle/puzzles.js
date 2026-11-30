(function () {
  "use strict";

  const RATING_KEY = "chess_puzzle_rating";
  const MAIA_RATING_KEY = "chess_maia_puzzle_rating";
  const HISTORY_KEY = "chess_puzzle_history";
  const RECENT_KEY = "chess_recent_puzzle_fens";
  const PREFS_KEY = "chess_puzzle_prefs";
  const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];

  // Elo-style rating tuning: faster solves score higher, slower solves drop,
  // and each hint or wrong attempt lowers your score.
  const RATING_K = 60;
  const BASE_SECS_PER_MOVE = 8;
  const TIME_WINDOW_MULT = 3;
  const HINT_PENALTY = 0.22;
  const WRONG_PENALTY = 0.22;

  const NEGATIVE_MOTIFS = new Set([
    "hangs", "loses_castling", "bishop_pair_lost", "bad_bishop", "knight_on_rim",
    "iqp_self", "hanging_pawns_self", "color_complex_self", "doubled_pawns_self",
    "backward_pawn_self", "isolated_pawn", "trades_when_behind"
  ]);
  const NEUTRAL_MOTIFS = new Set(["stalemate", "insufficient_material"]);

  const UNICODE_PIECES = {
    wp: "♙", wn: "♘", wb: "♗", wr: "♖", wq: "♕", wk: "♔",
    bp: "♟", bn: "♞", bb: "♝", br: "♜", bq: "♛", bk: "♚"
  };

  let puzzleRating = Math.max(399, parseInt(localStorage.getItem(RATING_KEY) || "399", 10) || 399);
  let maiaRating = Math.max(399, parseInt(localStorage.getItem(MAIA_RATING_KEY) || String(puzzleRating), 10) || puzzleRating);
  let recentFens = loadJson(RECENT_KEY, []);
  let puzzleHistory = loadJson(HISTORY_KEY, []);
  let prefs = Object.assign({ reverseSolver: true, showMotifs: true }, loadJson(PREFS_KEY, {}));

  let pzGame = null;
  let pzSolution = [];
  let pzIndex = 0;
  let pzPlayerColor = "w";
  let pzFlipped = false; // True = Black on bottom, False = White on bottom
  let pzLocked = false;
  let pzBusy = false;
  let selectedSq = null;
  let lastFrom = null;
  let lastTo = null;
  let reverseMove = null;
  let hintStage = 0; // 0: none, 1: highlight `from` square, 2: draw arrow/line `from` -> `to`
  let hintFromSq = null;
  let hintToSq = null;
  let hintsUsed = 0;
  let wrongTries = 0;
  let puzzleStartedAt = 0;
  let ratingBeforePuzzle = puzzleRating;
  let currentPuzzle = null;

  let analysisToken = 0;
  let reverseToken = 0;
  let motifModulePromise = null;

  const boardEl = document.getElementById("pz-board");
  const boardFrameEl = document.getElementById("pz-board-frame");
  const statusEl = document.getElementById("pz-status");
  const prosEl = document.getElementById("pz-pros");
  const consEl = document.getElementById("pz-cons");
  const sideBoxEl = document.getElementById("pz-side-indicator");
  const topPlayerEl = document.getElementById("pz-top-player");
  const bottomPlayerEl = document.getElementById("pz-bottom-player");
  const topSideTagEl = document.getElementById("pz-top-side-tag");
  const bottomSideTagEl = document.getElementById("pz-bottom-side-tag");
  const moveListEl = document.getElementById("pz-move-list");
  const historyEl = document.getElementById("pz-history");
  const yourRatingEl = document.getElementById("pz-your-rating");
  const maiaRatingEl = document.getElementById("pz-maia-rating");
  const pzRatingEl = document.getElementById("pz-puzzle-rating");
  const dbBadgeEl = document.getElementById("pz-db-badge");

  const settingsModalEl = document.getElementById("pz-settings-modal");
  const ratingInputEl = document.getElementById("pz-rating-input");
  const reverseToggleEl = document.getElementById("pz-reverse-toggle");
  const motifsToggleEl = document.getElementById("pz-motifs-toggle");

  function loadJson(key, fallback) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || "null");
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function sqId(fileIdx, rank) {
    return FILES[fileIdx] + rank;
  }

  function sqToCenterPct(sq) {
    const file = sq.charCodeAt(0) - 97;
    const rank = parseInt(sq[1], 10);
    const col = pzFlipped ? 7 - file : file;
    const row = pzFlipped ? rank - 1 : 8 - rank;
    return { x: (col + 0.5) * 12.5, y: (row + 0.5) * 12.5 };
  }

  function sqToTopLeftPct(sq) {
    const file = sq.charCodeAt(0) - 97;
    const rank = parseInt(sq[1], 10);
    const col = pzFlipped ? 7 - file : file;
    const row = pzFlipped ? rank - 1 : 8 - rank;
    return { leftPct: col * 12.5, topPct: row * 12.5 };
  }

  function pieceImgSrc(piece) {
    const color = piece.color === "w" ? "white" : "black";
    const names = {
      p: "pawn",
      n: "knight",
      b: "bishop",
      r: "rook",
      q: "queen",
      k: "king"
    };
    return `../assets/visuals/pieces/${color}_${names[piece.type]}.png`;
  }

  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }

  function updateRatingLabels(puzzleElo = null) {
    if (yourRatingEl) yourRatingEl.textContent = String(puzzleRating);
    if (maiaRatingEl) maiaRatingEl.textContent = String(maiaRating);
    if (pzRatingEl && puzzleElo !== null) pzRatingEl.textContent = String(puzzleElo);
    if (dbBadgeEl && window.PuzzleDB?.ranges) {
      const match = window.PuzzleDB.ranges.find((r) => puzzleRating >= r.min && puzzleRating <= r.max);
      dbBadgeEl.textContent = match ? match.file.replace(/^puzzles_/, "").replace(/\\.sqlite$/, "") : "DB";
    }
  }

  function updatePlayerRows() {
    const oppColor = pzPlayerColor === "w" ? "b" : "w";
    const bottomColor = pzFlipped ? "b" : "w";
    const topColor = bottomColor === "w" ? "b" : "w";

    const bottomIsMe = bottomColor === pzPlayerColor;
    const topIsMe = topColor === pzPlayerColor;

    if (bottomPlayerEl) {
      bottomPlayerEl.textContent = bottomIsMe
        ? `You (${puzzleRating})`
        : `Maia (${maiaRating})`;
    }
    if (topPlayerEl) {
      topPlayerEl.textContent = topIsMe
        ? `You (${puzzleRating})`
        : `Maia (${maiaRating})`;
    }
    if (bottomSideTagEl) {
      bottomSideTagEl.textContent = bottomColor === "w" ? "White" : "Black";
    }
    if (topSideTagEl) {
      topSideTagEl.textContent = topColor === "w" ? "White" : "Black";
    }
    void oppColor;
  }

  function updateSideIndicator() {
    if (!sideBoxEl) return;
    const activeTurn = pzGame?.turn() || pzPlayerColor;
    const isMe = activeTurn === pzPlayerColor;
    sideBoxEl.classList.toggle("w", activeTurn === "w");
    sideBoxEl.classList.toggle("b", activeTurn === "b");
    const sideName = activeTurn === "w" ? "White" : "Black";
    const label = isMe ? `You (${sideName})` : `Maia (${sideName})`;
    sideBoxEl.title = label;
    sideBoxEl.setAttribute("aria-label", label);
  }

  function setInsights(prosText, consText) {
    if (prosEl) prosEl.textContent = `Pros: ${prosText}`;
    if (consEl) consEl.textContent = `Cons: ${consText}`;
  }

  function loadMotifAnalyzer() {
    if (!motifModulePromise) {
      motifModulePromise = import("../engines/motifs/motif-detector.mjs?v=1").catch(() => null);
    }
    return motifModulePromise;
  }

  function formatMoveForDisplay(gameObj, uci) {
    if (!gameObj || !uci || uci.length < 4) return uci || "";
    const copy = new Chess(gameObj.fen());
    const mv = copy.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4] || "q"
    });
    return mv ? mv.san : uci;
  }

  async function analyzeTargetMoveMotifs() {
    const token = ++analysisToken;
    updateSideIndicator();

    if (!prefs.showMotifs || !pzGame || pzLocked || pzBusy || pzGame.turn() !== pzPlayerColor) {
      setInsights("—", "—");
      return;
    }

    const uci = pzSolution[pzIndex];
    if (!uci) {
      setInsights("—", "—");
      return;
    }

    const fen = pzGame.fen();
    const moveLabel = formatMoveForDisplay(pzGame, uci);
    setInsights(`Target (${moveLabel}): analyzing...`, `Target (${moveLabel}): analyzing...`);

    const mod = await loadMotifAnalyzer();
    if (token !== analysisToken) return;

    if (!mod || typeof mod.analyzeMove !== "function") {
      setInsights(`Target (${moveLabel}): None identified`, `Target (${moveLabel}): None identified`);
      return;
    }

    try {
      const res = await mod.analyzeMove(fen, uci);
      if (token !== analysisToken) return;
      const motifs = Array.isArray(res?.motifs) ? res.motifs : [];
      const pros = [];
      const cons = [];
      for (const m of motifs) {
        if (!m || NEUTRAL_MOTIFS.has(m.id)) continue;
        const label = m.id === "hangs"
          ? String(m.phrase || m.label || "Hangs").replace(/^Hangs:\\s*/i, "")
          : String(m.label || m.id || "").replace(/:.*/, "").trim();
        if (!label) continue;
        if (NEGATIVE_MOTIFS.has(m.id)) cons.push(label);
        else pros.push(label);
      }
      setInsights(
        `Target (${moveLabel}) — ${pros.join(", ") || "None identified"}`,
        `Target (${moveLabel}) — ${cons.join(", ") || "None identified"}`
      );
    } catch {
      if (token === analysisToken) {
        setInsights(`Target (${moveLabel}): None identified`, `Target (${moveLabel}): None identified`);
      }
    }
  }

  async function runReverseFenSolver() {
    const token = ++reverseToken;
    reverseMove = null;
    if (!prefs.reverseSolver || !pzGame || typeof window.ReverseFenSolver?.findLikelyLastMove !== "function") return;
    const targetFen = pzGame.fen();

    try {
      if (typeof window.waitForMaia === "function") {
        await window.waitForMaia().catch(() => {});
      }
      if (token !== reverseToken || !pzGame || pzGame.fen() !== targetFen) return;

      const res = await window.ReverseFenSolver.findLikelyLastMove(
        targetFen,
        Math.max(399, Number(maiaRating) || 1000)
      );
      if (token !== reverseToken || !pzGame || pzGame.fen() !== targetFen) return;

      if (res?.best?.move?.from && res?.best?.move?.to) {
        reverseMove = { from: res.best.move.from, to: res.best.move.to };
        renderBoard();
      }
    } catch {
      // Optional reverse-move highlight; fail quietly
    }
  }

  function animateGlide(fromSq, toSq, durationMs = 170) {
    return new Promise((resolve) => {
      if (!fromSq || !toSq || fromSq === toSq || !boardEl || !boardFrameEl) {
        resolve();
        return;
      }
      const rect = boardEl.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        resolve();
        return;
      }

      const targetCell = boardEl.querySelector(`[data-square="${toSq}"]`);
      const pieceNode = targetCell?.querySelector(".pz-piece, .pz-piece-fallback");
      if (!pieceNode) {
        resolve();
        return;
      }

      const ghost = pieceNode.cloneNode(true);
      const start = sqToTopLeftPct(fromSq);
      const end = sqToTopLeftPct(toSq);
      const sqSize = rect.width / 8;

      ghost.classList.add("pz-glide");
      ghost.style.left = `${start.leftPct}%`;
      ghost.style.top = `${start.topPct}%`;
      ghost.style.width = `${sqSize}px`;
      ghost.style.height = `${sqSize}px`;
      ghost.style.transition = `left ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), top ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;

      const prevVis = pieceNode.style.visibility;
      pieceNode.style.visibility = "hidden";
      boardFrameEl.appendChild(ghost);

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          ghost.style.left = `${end.leftPct}%`;
          ghost.style.top = `${end.topPct}%`;
        });
      });

      setTimeout(() => {
        pieceNode.style.visibility = prevVis || "";
        ghost.remove();
        resolve();
      }, durationMs + 25);
    });
  }

  function renderHintOverlay() {
    boardFrameEl?.querySelectorAll(".pz-hint-overlay").forEach((n) => n.remove());
    if (hintStage < 2 || !hintFromSq || !hintToSq || !boardFrameEl) return;

    const p1 = sqToCenterPct(hintFromSq);
    const p2 = sqToCenterPct(hintToSq);

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "pz-hint-overlay");
    svg.setAttribute("viewBox", "0 0 100 100");

    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
    marker.setAttribute("id", "pz-hint-arrow");
    marker.setAttribute("markerWidth", "4.5");
    marker.setAttribute("markerHeight", "4.5");
    marker.setAttribute("refX", "3.4");
    marker.setAttribute("refY", "2.25");
    marker.setAttribute("orient", "auto");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
    poly.setAttribute("points", "0 0, 4.5 2.25, 0 4.5");
    poly.setAttribute("fill", "#ffd43b");
    marker.appendChild(poly);
    defs.appendChild(marker);
    svg.appendChild(defs);

    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", String(p1.x));
    line.setAttribute("y1", String(p1.y));
    line.setAttribute("x2", String(p2.x));
    line.setAttribute("y2", String(p2.y));
    line.setAttribute("stroke", "#ffd43b");
    line.setAttribute("stroke-width", "1.7");
    line.setAttribute("stroke-linecap", "round");
    line.setAttribute("opacity", "0.95");
    line.setAttribute("marker-end", "url(#pz-hint-arrow)");
    svg.appendChild(line);

    boardFrameEl.appendChild(svg);
  }

  function renderBoard() {
    if (!boardEl || !pzGame) return;
    updatePlayerRows();
    boardEl.innerHTML = "";

    const boardData = pzGame.board();
    const legalTo = selectedSq && !pzLocked && !pzBusy
      ? pzGame.moves({ square: selectedSq, verbose: true }).map((m) => m.to)
      : [];

    const ranks = pzFlipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
    const files = pzFlipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];

    for (const r of ranks) {
      for (const f of files) {
        const sq = sqId(f, r);
        const piece = boardData[8 - r][f];
        const cell = document.createElement("div");
        cell.className = "pz-sq " + (((f + r) % 2 === 0) ? "light" : "dark");
        cell.dataset.square = sq;

        if (f === files[0]) {
          const rl = document.createElement("span");
          rl.className = "pz-coord rank";
          rl.textContent = String(r);
          cell.appendChild(rl);
        }
        if (r === ranks[ranks.length - 1]) {
          const fl = document.createElement("span");
          fl.className = "pz-coord file";
          fl.textContent = sq[0];
          cell.appendChild(fl);
        }

        if (sq === selectedSq) cell.classList.add("selected");
        if (sq === lastFrom || sq === lastTo) cell.classList.add("last-move");
        if (reverseMove && (sq === reverseMove.from || sq === reverseMove.to)) cell.classList.add("reverse-move");
        if (hintStage >= 1 && sq === hintFromSq) cell.classList.add("hint-from");
        if (hintStage >= 2 && sq === hintToSq) cell.classList.add("hint-to");
        if (legalTo.includes(sq)) {
          cell.classList.add("legal");
          if (piece) cell.classList.add("has-piece");
        }

        if (piece) {
          const img = document.createElement("img");
          img.className = "pz-piece";
          img.src = pieceImgSrc(piece);
          img.alt = `${piece.color === "w" ? "White" : "Black"} ${piece.type}`;
          img.draggable = false;
          img.onerror = () => {
            if (img.dataset.fallbackApplied) return;
            img.dataset.fallbackApplied = "1";
            const span = document.createElement("span");
            span.className = `pz-piece-fallback ${piece.color}`;
            span.textContent = UNICODE_PIECES[piece.color + piece.type] || piece.type.toUpperCase();
            img.replaceWith(span);
          };
          cell.appendChild(img);
        }

        cell.addEventListener("click", () => onSquareClick(sq));
        boardEl.appendChild(cell);
      }
    }

    renderHintOverlay();
  }

  function renderMoveList() {
    if (!moveListEl || !pzGame) return;
    moveListEl.replaceChildren();
    const sans = pzGame.history();
    sans.forEach((san, idx) => {
      if (idx % 2 === 0) {
        const num = document.createElement("span");
        num.className = "pz-movenum";
        num.textContent = `${Math.floor(idx / 2) + 1}.`;
        moveListEl.appendChild(num);
      }
      const sp = document.createElement("span");
      sp.className = "pz-move";
      sp.textContent = san;
      moveListEl.appendChild(sp);
    });
    moveListEl.parentElement.scrollLeft = moveListEl.parentElement.scrollWidth;
  }

  function classifyOutcome(rawResult, usedHints) {
    if (rawResult === "gave-up" || rawResult === "failed" || usedHints >= 2) {
      return { tier: "failed", label: "Failed" };
    }
    if (usedHints === 1) {
      return { tier: "assisted", label: "Assisted" };
    }
    return { tier: "solved", label: "Solved" };
  }

  function renderHistory() {
    if (!historyEl) return;
    historyEl.replaceChildren();
    if (!puzzleHistory.length) {
      const empty = document.createElement("div");
      empty.className = "pz-empty";
      empty.textContent = "No puzzles solved yet.";
      historyEl.appendChild(empty);
      return;
    }

    for (const item of puzzleHistory.slice(0, 24)) {
      const outcome = classifyOutcome(item.result, item.hintsUsed ?? 0);
      const card = document.createElement("div");
      card.className = "pz-hcard";

      const top = document.createElement("div");
      top.className = "pz-hcard-top";

      const res = document.createElement("span");
      res.className = `pz-hcard-res ${outcome.tier}`;
      res.textContent = outcome.label;

      const elo = document.createElement("span");
      elo.className = "pz-hcard-meta";
      elo.textContent = `${item.rating ?? "—"}`;

      top.append(res, elo);

      const deltaStr = `${item.ratingDelta >= 0 ? "+" : ""}${item.ratingDelta}`;
      const secStr = Number.isFinite(item.seconds) ? `${item.seconds.toFixed(1)}s` : "";
      const meta = document.createElement("div");
      meta.className = "pz-hcard-meta";
      meta.textContent = `${item.ratingBefore}→${item.ratingAfter} (${deltaStr})${secStr ? ` · ${secStr}` : ""}`;

      const moves = document.createElement("div");
      moves.className = "pz-hcard-moves";
      moves.textContent = item.moveline || "(no moves)";

      card.append(top, meta, moves);
      historyEl.appendChild(card);
    }
  }

  function computeRatingDelta(gaveUp = false) {
    const puzzleElo = Number(currentPuzzle?.rating) || puzzleRating;
    const expected = 1 / (1 + Math.pow(10, (puzzleElo - puzzleRating) / 399));

    if (gaveUp || hintsUsed >= 2) {
      return Math.round(RATING_K * (-1 - expected));
    }

    const playerMoves = Math.max(1, Math.ceil(Math.max(1, pzSolution.length - 1) / 2));
    const targetSecs = playerMoves * BASE_SECS_PER_MOVE;
    const elapsedSecs = Math.max(0, (performance.now() - puzzleStartedAt) / 1000);

    const timeScore = clamp(
      1 - Math.max(0, elapsedSecs - targetSecs) / (targetSecs * TIME_WINDOW_MULT),
      0,
      1
    );

    const perf = clamp(
      timeScore - HINT_PENALTY * hintsUsed - WRONG_PENALTY * wrongTries,
      -1,
      1
    );

    return Math.round(RATING_K * (perf - expected));
  }

  function finishPuzzle(rawResult) {
    pzLocked = true;
    hintStage = 0;
    hintFromSq = null;
    hintToSq = null;
    renderHintOverlay();

    const outcome = classifyOutcome(rawResult, hintsUsed);
    const delta = computeRatingDelta(outcome.tier === "failed");
    ratingBeforePuzzle = puzzleRating;
    puzzleRating = clamp(puzzleRating + delta, 399, 3000);
    localStorage.setItem(RATING_KEY, String(puzzleRating));

    const oppElo = Number(currentPuzzle?.rating) || maiaRating;
    maiaRating = clamp(Math.round((maiaRating + oppElo) / 2), 399, 3000);
    localStorage.setItem(MAIA_RATING_KEY, String(maiaRating));

    updateRatingLabels(currentPuzzle?.rating ?? null);
    updatePlayerRows();

    const elapsedSecs = Math.max(0, (performance.now() - puzzleStartedAt) / 1000);
    puzzleHistory.unshift({
      id: currentPuzzle?.id || currentPuzzle?.fen || String(Date.now()),
      result: outcome.tier,
      hintsUsed,
      rating: currentPuzzle?.rating,
      ratingBefore: ratingBeforePuzzle,
      ratingAfter: puzzleRating,
      ratingDelta: delta,
      seconds: elapsedSecs,
      moveline: pzGame ? pzGame.history().join(" ") : "",
      date: Date.now()
    });
    puzzleHistory = puzzleHistory.slice(0, 100);
    saveJson(HISTORY_KEY, puzzleHistory);
    renderHistory();
    analyzeTargetMoveMotifs();

    return { delta, elapsedSecs, outcome };
  }

  function applyUciMove(uci) {
    if (!pzGame || !uci || uci.length < 4) return null;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci.slice(4) : "q";
    const res = pzGame.move({ from, to, promotion });
    if (!res) return null;
    lastFrom = from;
    lastTo = to;
    return res;
  }

  async function loadPuzzleForCurrentRating() {
    if (!window.PuzzleDB || typeof window.PuzzleDB.getRandomPuzzle !== "function") {
      setStatus("PuzzleDB is unavailable.");
      return;
    }

    pzBusy = true;
    pzLocked = false;
    selectedSq = null;
    hintStage = 0;
    hintFromSq = null;
    hintToSq = null;
    hintsUsed = 0;
    wrongTries = 0;
    reverseMove = null;
    reverseToken++;

    updateRatingLabels(null);
    setStatus(`Loading puzzle DB for rating ${puzzleRating}...`);

    try {
      await window.PuzzleDB.manageForRating(puzzleRating);
      const puzzle = await window.PuzzleDB.getRandomPuzzle(puzzleRating, recentFens);
      if (!puzzle || !puzzle.fen || !Array.isArray(puzzle.solution) || !puzzle.solution.length) {
        setStatus("No puzzle found in database.");
        pzBusy = false;
        return;
      }

      currentPuzzle = puzzle;
      recentFens.push(puzzle.fen);
      if (recentFens.length > 30) recentFens.shift();
      saveJson(RECENT_KEY, recentFens);

      pzGame = new Chess(puzzle.fen);
      pzSolution = puzzle.solution.slice();
      pzIndex = 0;
      lastFrom = null;
      lastTo = null;

      // Puzzle DB starts before Maia's setup move at solution[0]
      if (pzSolution.length > 0) {
        const setupMove = applyUciMove(pzSolution[0]);
        if (setupMove) pzIndex = 1;
      }

      pzPlayerColor = pzGame.turn();
      pzFlipped = pzPlayerColor === "b";
      ratingBeforePuzzle = puzzleRating;
      puzzleStartedAt = performance.now();
      pzBusy = false;

      updateRatingLabels(puzzle.rating);
      updateSideIndicator();
      renderBoard();
      renderMoveList();
      setStatus(`You (${pzPlayerColor === "w" ? "White" : "Black"}) vs Maia — find the best move.`);
      analyzeTargetMoveMotifs();
      runReverseFenSolver();
    } catch (err) {
      pzBusy = false;
      setStatus(`Could not load puzzle: ${err?.message || err}`);
    }
  }

  async function onSquareClick(sq) {
    if (!pzGame || pzLocked || pzBusy || pzGame.turn() !== pzPlayerColor) return;

    if (!selectedSq) {
      const piece = pzGame.get(sq);
      if (piece && piece.color === pzPlayerColor) {
        selectedSq = sq;
        renderBoard();
      }
      return;
    }

    if (sq === selectedSq) {
      selectedSq = null;
      renderBoard();
      return;
    }

    const from = selectedSq;
    const to = sq;
    selectedSq = null;

    const preFen = pzGame.fen();
    const moved = pzGame.move({ from, to, promotion: "q" });
    if (!moved) {
      const piece = pzGame.get(sq);
      if (piece && piece.color === pzPlayerColor) selectedSq = sq;
      renderBoard();
      return;
    }

    const playedUci = from + to + (moved.promotion || "");
    const expectedUci = pzSolution[pzIndex] || "";

    if (playedUci !== expectedUci) {
      wrongTries++;
      pzGame.load(preFen);
      renderBoard();
      setStatus("Not quite — try again (fewer Elo / slower time reduces your gain).");
      return;
    }

    lastFrom = from;
    lastTo = to;
    pzIndex++;
    hintStage = 0;
    hintFromSq = null;
    hintToSq = null;
    reverseMove = null;
    reverseToken++;

    renderBoard();
    renderMoveList();
    await animateGlide(from, to, 170);

    if (pzIndex >= pzSolution.length) {
      const { delta, elapsedSecs, outcome } = finishPuzzle("solved");
      setStatus(`${outcome.label} in ${elapsedSecs.toFixed(1)}s (${delta >= 0 ? "+" : ""}${delta} Elo → ${puzzleRating})`);
      setTimeout(() => {
        if (pzLocked) loadPuzzleForCurrentRating();
      }, 800);
      return;
    }

    pzBusy = true;
    updateSideIndicator();
    setInsights("—", "—");
    setStatus("Maia is replying...");
    await new Promise((r) => setTimeout(r, 350));

    const replyUci = pzSolution[pzIndex];
    const replyMove = applyUciMove(replyUci);
    pzIndex++;
    renderBoard();
    renderMoveList();
    if (replyMove) {
      await animateGlide(replyMove.from, replyMove.to, 170);
    }

    pzBusy = false;

    if (pzIndex >= pzSolution.length) {
      const { delta, elapsedSecs, outcome } = finishPuzzle("solved");
      setStatus(`${outcome.label} in ${elapsedSecs.toFixed(1)}s (${delta >= 0 ? "+" : ""}${delta} Elo → ${puzzleRating})`);
      setTimeout(() => {
        if (pzLocked) loadPuzzleForCurrentRating();
      }, 800);
      return;
    }

    updateSideIndicator();
    setStatus(`You (${pzPlayerColor === "w" ? "White" : "Black"}) vs Maia — find the best move.`);
    analyzeTargetMoveMotifs();
  }

  function handleHintClick() {
    if (!pzGame || pzLocked || pzBusy || pzGame.turn() !== pzPlayerColor) return;
    if (hintsUsed >= 2) return;
    const uci = pzSolution[pzIndex];
    if (!uci || uci.length < 4) return;

    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);

    if (hintStage === 0) {
      hintsUsed++;
      hintFromSq = from;
      hintToSq = null;
      hintStage = 1;
      selectedSq = null;
      setStatus(`Hint 1 (Assisted): piece on ${from.toUpperCase()} — click Hint again for the target square.`);
    } else if (hintStage === 1) {
      hintsUsed++;
      hintFromSq = from;
      hintToSq = to;
      hintStage = 2;
      setStatus(`Hint 2 (Failed if used): ${from.toUpperCase()} → ${to.toUpperCase()}`);
    }

    renderBoard();
  }

  async function handleGiveUpClick() {
    if (!pzGame || pzLocked) return;
    pzBusy = true;

    const remainingSan = [];
    while (pzIndex < pzSolution.length) {
      const uci = pzSolution[pzIndex++];
      const mv = applyUciMove(uci);
      if (mv) {
        remainingSan.push(mv.san);
        renderBoard();
        renderMoveList();
        await animateGlide(mv.from, mv.to, 150);
      }
    }

    pzBusy = false;
    const { delta } = finishPuzzle("failed");
    setStatus(`Failed — Solution: ${remainingSan.join(" ")} (${delta >= 0 ? "+" : ""}${delta} Elo → ${puzzleRating})`);
  }

  function openSettingsModal() {
    if (!settingsModalEl) return;
    if (ratingInputEl) ratingInputEl.value = String(puzzleRating);
    if (reverseToggleEl) reverseToggleEl.checked = Boolean(prefs.reverseSolver);
    if (motifsToggleEl) motifsToggleEl.checked = Boolean(prefs.showMotifs);
    settingsModalEl.hidden = false;
    settingsModalEl.setAttribute("aria-hidden", "false");
  }

  function closeSettingsModal() {
    if (!settingsModalEl) return;
    settingsModalEl.hidden = true;
    settingsModalEl.setAttribute("aria-hidden", "true");
  }

  function saveSettingsModal() {
    const nextRating = clamp(parseInt(ratingInputEl?.value || String(puzzleRating), 10) || puzzleRating, 399, 3000);
    const ratingChanged = nextRating !== puzzleRating;
    puzzleRating = nextRating;
    localStorage.setItem(RATING_KEY, String(puzzleRating));

    prefs = {
      reverseSolver: Boolean(reverseToggleEl?.checked),
      showMotifs: Boolean(motifsToggleEl?.checked)
    };
    saveJson(PREFS_KEY, prefs);
    updateRatingLabels(currentPuzzle?.rating ?? null);
    updatePlayerRows();
    closeSettingsModal();

    if (ratingChanged) {
      loadPuzzleForCurrentRating();
    } else {
      analyzeTargetMoveMotifs();
      if (prefs.reverseSolver) runReverseFenSolver();
      else {
        reverseMove = null;
        renderBoard();
      }
    }
  }

  window.buttonSettings = openSettingsModal;
  window.buttonChess = function () { window.location.href = "../index.html"; };
  window.buttonPuzzles = function () { window.location.href = "./index.html"; };
  window.buttonOpenings = function () { window.location.href = "../openings/index.html"; };
  window.buttonFlip = function () {
    pzFlipped = !pzFlipped;
    renderBoard();
  };

  document.getElementById("pz-hint-btn")?.addEventListener("click", handleHintClick);
  document.getElementById("pz-giveup-btn")?.addEventListener("click", handleGiveUpClick);
  document.getElementById("pz-settings-close")?.addEventListener("click", closeSettingsModal);
  document.getElementById("pz-settings-backdrop")?.addEventListener("click", closeSettingsModal);
  document.getElementById("pz-save-settings-btn")?.addEventListener("click", saveSettingsModal);
  document.getElementById("pz-reset-history-btn")?.addEventListener("click", () => {
    puzzleHistory = [];
    saveJson(HISTORY_KEY, puzzleHistory);
    renderHistory();
  });

  renderHistory();
  updateRatingLabels(null);
  updatePlayerRows();
  loadPuzzleForCurrentRating();
})();