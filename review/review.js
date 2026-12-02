(function () {
  "use strict";

  const app = window.NewChessApp;
  if (!app) return;

  const SAVED_GAMES_KEY = "newchess_saved_games_v1";
  const LEGACY_SAVED_GAMES_KEY = "chess_saved_games";
  const GAMES_UPDATED_EVENT = "newchess:games-updated";

  const NEUTRAL_MOTIF_IDS = new Set([
    "neutral",
    "quiet",
    "normal",
    "book",
    "standard",
    "none"
  ]);

  const NEGATIVE_MOTIF_IDS = new Set([
    "hangs",
    "blunder",
    "mistake",
    "inaccuracy",
    "exposed_king",
    "weak_king",
    "trapped",
    "overloaded",
    "pinned_piece",
    "loose_piece",
    "bad_trade"
  ]);

  const PIECE_VALUES = {
    p: 1,
    n: 3,
    b: 3,
    r: 5,
    q: 9,
    k: 0
  };

  let openingEntries = [];
  let openingExactMap = new Map();
  let openingsLoaded = false;
  let openingsLoadPromise = null;
  let activeReviewedGameId = null;
  let reviewSessionToken = 0;

  let maiaEngine = null;
  let maiaInitPromise = null;
  let stockfishWorker = null;
  let stockfishInitPromise = null;

  app.review = app.review || {
    active: false,
    preparing: false,
    pgn: "",
    fens: [],
    moves: [],
    moveMotifs: [],
    index: 0,
    orientation: "w",
    evals: [],
    maiaByPly: [],
    sfByPly: [],
    prepareReview: null,
    stepTo: null
  };

  function getRootPrefix() {
    const path = window.location.pathname || "";
    if (path.includes("/review/") || path.endsWith("/review")) {
      return "../";
    }
    return "./";
  }

  function pieceAssetUrl(color, type) {
    const root = getRootPrefix();
    const c = color === "w" ? "w" : "b";
    const t = String(type || "p").toLowerCase();
    return `${root}assets/pieces/${c}${t}.png`;
  }

  function squareToCoords(sq, orientation) {
    if (!sq || typeof sq !== "string" || sq.length < 2) return null;
    const fileIdx = "abcdefgh".indexOf(sq[0].toLowerCase());
    const rankIdx = "12345678".indexOf(sq[1]);
    if (fileIdx < 0 || rankIdx < 0) return null;

    if (orientation === "b") {
      return {
        col: 7 - fileIdx,
        row: rankIdx
      };
    }
    return {
      col: fileIdx,
      row: 7 - rankIdx
    };
  }

  function clearArrows() {
    const svg = document.getElementById("arrow-overlay");
    if (!svg) return;
    while (svg.firstChild) {
      svg.removeChild(svg.firstChild);
    }
  }

  function drawMoveArrow(fromSq, toSq, color = "#22c55e", opacity = 0.85) {
    const svg = document.getElementById("arrow-overlay");
    if (!svg || !fromSq || !toSq || fromSq === toSq) return;

    const from = squareToCoords(fromSq, app.review.orientation || "w");
    const to = squareToCoords(toSq, app.review.orientation || "w");
    if (!from || !to) return;

    const cell = 100;
    const x1 = from.col * cell + cell / 2;
    const y1 = from.row * cell + cell / 2;
    const x2 = to.col * cell + cell / 2;
    const y2 = to.row * cell + cell / 2;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;

    const ux = dx / len;
    const uy = dy / len;
    const headLen = 28;
    const shaftEndX = x2 - ux * (headLen * 0.75);
    const shaftEndY = y2 - uy * (headLen * 0.75);

    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("opacity", String(opacity));

    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", String(x1));
    line.setAttribute("y1", String(y1));
    line.setAttribute("x2", String(shaftEndX));
    line.setAttribute("y2", String(shaftEndY));
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", "14");
    line.setAttribute("stroke-linecap", "round");

    const perpX = -uy;
    const perpY = ux;
    const halfWidth = 18;
    const p1x = x2;
    const p1y = y2;
    const p2x = x2 - ux * headLen + perpX * halfWidth;
    const p2y = y2 - uy * headLen + perpY * halfWidth;
    const p3x = x2 - ux * headLen - perpX * halfWidth;
    const p3y = y2 - uy * headLen - perpY * halfWidth;

    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
    poly.setAttribute("points", `${p1x},${p1y} ${p2x},${p2y} ${p3x},${p3y}`);
    poly.setAttribute("fill", color);

    g.appendChild(line);
    g.appendChild(poly);
    svg.appendChild(g);
  }

  function getActiveFen() {
    const idx = app.review.index || 0;
    if (Array.isArray(app.review.fens) && app.review.fens[idx]) {
      return app.review.fens[idx];
    }
    return app.state?.fen || new Chess().fen();
  }

  function getLastMoveForStep(stepIndex) {
    if (!Array.isArray(app.review.moves) || stepIndex <= 0) return null;
    const mv = app.review.moves[stepIndex - 1];
    if (!mv) return null;
    if (typeof mv === "string") {
      if (mv.length >= 4) {
        return {
          from: mv.slice(0, 2),
          to: mv.slice(2, 4),
          promotion: mv[4] || undefined,
          san: mv
        };
      }
      return null;
    }
    return mv;
  }

  function renderCapturedPieces(fen) {
    const topEl = document.getElementById("top-captured");
    const bottomEl = document.getElementById("bottom-captured");
    if (!topEl || !bottomEl) return;

    const startCounts = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    const boardCounts = {
      w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
      b: { p: 0, n: 0, b: 0, r: 0, q: 0 }
    };

    const g = new Chess();
    if (!fen || !g.load(fen)) return;

    const board = g.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const piece = board[r][c];
        if (piece && boardCounts[piece.color] && piece.type in boardCounts[piece.color]) {
          boardCounts[piece.color][piece.type] += 1;
        }
      }
    }

    const missingByWhite = [];
    const missingByBlack = [];
    for (const type of ["q", "r", "b", "n", "p"]) {
      const lostByWhite = Math.max(0, startCounts[type] - boardCounts.w[type]);
      const lostByBlack = Math.max(0, startCounts[type] - boardCounts.b[type]);
      for (let i = 0; i < lostByBlack; i++) missingByWhite.push({ color: "b", type });
      for (let i = 0; i < lostByWhite; i++) missingByBlack.push({ color: "w", type });
    }

    const isFlipped = app.review.orientation === "b";
    const topList = isFlipped ? missingByWhite : missingByBlack;
    const bottomList = isFlipped ? missingByBlack : missingByWhite;

    const fillContainer = (el, list) => {
      el.replaceChildren();
      for (const item of list) {
        const img = document.createElement("img");
        img.className = "cap-piece";
        img.src = pieceAssetUrl(item.color, item.type);
        img.alt = `${item.color === "w" ? "White" : "Black"} ${item.type}`;
        el.appendChild(img);
      }
    };

    fillContainer(topEl, topList);
    fillContainer(bottomEl, bottomList);
  }

  function renderEvalBar(cpOrMate) {
    const barEl = document.getElementById("eval-bar-white");
    const scoreEl = document.getElementById("eval-score");
    if (!barEl || !scoreEl) return;

    let whitePct = 50;
    let label = "0.0";

    if (cpOrMate && typeof cpOrMate === "object") {
      if (cpOrMate.mate != null) {
        const m = Number(cpOrMate.mate);
        whitePct = m > 0 ? 100 : 0;
        label = `M${Math.abs(m)}`;
      } else if (cpOrMate.cp != null) {
        const cp = Number(cpOrMate.cp);
        const clamped = Math.max(-1000, Math.min(1000, cp));
        whitePct = 50 + 50 * (2 / (1 + Math.exp(-0.004 * clamped)) - 1);
        const pawns = cp / 100;
        label = `${pawns > 0 ? "+" : ""}${pawns.toFixed(1)}`;
      }
    } else if (typeof cpOrMate === "number" && Number.isFinite(cpOrMate)) {
      const clamped = Math.max(-1000, Math.min(1000, cpOrMate));
      whitePct = 50 + 50 * (2 / (1 + Math.exp(-0.004 * clamped)) - 1);
      const pawns = cpOrMate / 100;
      label = `${pawns > 0 ? "+" : ""}${pawns.toFixed(1)}`;
    }

    barEl.style.width = `${whitePct.toFixed(1)}%`;
    scoreEl.textContent = label;
  }

  app.renderBoard = function renderBoard() {
    const boardEl = document.getElementById("board");
    if (!boardEl) return;

    const fen = getActiveFen();
    const g = new Chess();
    if (fen) g.load(fen);

    const orientation = app.review.orientation === "b" ? "b" : "w";
    const lastMove = getLastMoveForStep(app.review.index || 0);
    const boardGrid = g.board();

    boardEl.replaceChildren();
    clearArrows();

    const files = orientation === "b" ? "hgfedcba" : "abcdefgh";
    const ranks = orientation === "b" ? "12345678" : "87654321";

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const sqName = `${files[c]}${ranks[r]}`;
        const boardRow = orientation === "b" ? 7 - r : r;
        const boardCol = orientation === "b" ? 7 - c : c;
        const piece = boardGrid[boardRow][boardCol];

        const sqEl = document.createElement("div");
        const isDark = (r + c) % 2 === 1;
        sqEl.className = `square ${isDark ? "dark" : "light"}`;
        sqEl.dataset.square = sqName;

        if (lastMove && (lastMove.from === sqName || lastMove.to === sqName)) {
          sqEl.classList.add("last-move");
        }

        if (c === 0) {
          const rankLbl = document.createElement("span");
          rankLbl.className = "coord-label coord-rank";
          rankLbl.textContent = ranks[r];
          sqEl.appendChild(rankLbl);
        }
        if (r === 7) {
          const fileLbl = document.createElement("span");
          fileLbl.className = "coord-label coord-file";
          fileLbl.textContent = files[c];
          sqEl.appendChild(fileLbl);
        }

        if (piece) {
          const img = document.createElement("img");
          img.className = "piece-img";
          img.src = pieceAssetUrl(piece.color, piece.type);
          img.alt = `${piece.color === "w" ? "White" : "Black"} ${piece.type}`;
          sqEl.appendChild(img);
        }

        boardEl.appendChild(sqEl);
      }
    }

    const topName = document.getElementById("top-name");
    const bottomName = document.getElementById("bottom-name");
    if (topName && bottomName) {
      if (orientation === "b") {
        topName.textContent = "White";
        bottomName.textContent = "Black";
      } else {
        topName.textContent = "Black";
        bottomName.textContent = "White";
      }
    }

    renderCapturedPieces(fen);

    const stepIdx = app.review.index || 0;
    const totalMoves = Array.isArray(app.review.moves) ? app.review.moves.length : 0;
    const stepEl = document.getElementById("step-readout");
    if (stepEl) {
      stepEl.textContent = stepIdx === 0 ? `Start (0 / ${totalMoves})` : `Move ${stepIdx} / ${totalMoves}`;
    }

    const prevBtn = document.getElementById("prev-btn");
    const nextBtn = document.getElementById("next-btn");
    if (prevBtn) prevBtn.disabled = stepIdx <= 0;
    if (nextBtn) nextBtn.disabled = stepIdx >= totalMoves;

    if (Array.isArray(app.review.evals) && app.review.evals[stepIdx] != null) {
      renderEvalBar(app.review.evals[stepIdx]);
    }
  };

  app.renderMoveBar = function renderMoveBar() {
    const barEl = document.getElementById("move-bar");
    if (!barEl) return;

    const moves = Array.isArray(app.review.moves) ? app.review.moves : [];
    const currentIdx = app.review.index || 0;

    barEl.replaceChildren();

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = `mv-token${currentIdx === 0 ? " is-current" : ""}`;
    startBtn.textContent = "Start";
    startBtn.addEventListener("click", () => {
      if (typeof app.review.stepTo === "function") app.review.stepTo(0);
    });
    barEl.appendChild(startBtn);

    moves.forEach((mv, i) => {
      const ply = i + 1;
      const moveNum = Math.floor(i / 2) + 1;
      const isWhite = i % 2 === 0;
      const san =
        typeof mv === "string"
          ? mv
          : mv?.san || `${mv?.from || ""}${mv?.to || ""}`;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mv-token${currentIdx === ply ? " is-current" : ""}`;
      btn.textContent = isWhite ? `${moveNum}. ${san}` : san;
      btn.addEventListener("click", () => {
        if (typeof app.review.stepTo === "function") app.review.stepTo(ply);
      });
      barEl.appendChild(btn);

      if (currentIdx === ply) {
        btn.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
      }
    });
  };

  function uciToMoveObj(uci, fen) {
    if (!uci || typeof uci !== "string" || uci.length < 4) return null;
    const from = uci.slice(0, 2).toLowerCase();
    const to = uci.slice(2, 4).toLowerCase();
    const promotion = uci.length > 4 ? uci[4].toLowerCase() : undefined;

    let san = uci;
    if (fen) {
      const g = new Chess();
      if (g.load(fen)) {
        const mv = g.move({ from, to, ...(promotion ? { promotion } : {}) });
        if (mv && mv.san) san = mv.san;
      }
    }

    return { from, to, promotion, san, uci };
  }

  function renderCandidatePills(containerId, items, arrowColor) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.replaceChildren();

    const fen = getActiveFen();
    (items || []).slice(0, 4).forEach((item, idx) => {
      const uci = typeof item === "string" ? item : item?.uci || item?.move;
      if (!uci) return;
      const moveObj = uciToMoveObj(uci, fen);
      const pctText =
        item && typeof item.prob === "number"
          ? ` ${(item.prob * 100).toFixed(0)}%`
          : "";

      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `cand-pill${idx === 0 ? " is-active" : ""}`;
      pill.textContent = `${moveObj ? moveObj.san : uci}${pctText}`;
      pill.addEventListener("click", () => {
        container.querySelectorAll(".cand-pill").forEach((el) => el.classList.remove("is-active"));
        pill.classList.add("is-active");
        clearArrows();
        if (moveObj) drawMoveArrow(moveObj.from, moveObj.to, arrowColor, 0.9);
      });
      container.appendChild(pill);
    });
  }

  function computeBasicMoveMotifs(beforeFen, afterFen, moveObj) {
    const motifs = [];
    if (!beforeFen || !afterFen || !moveObj) return motifs;

    const beforeG = new Chess();
    const afterG = new Chess();
    if (!beforeG.load(beforeFen) || !afterG.load(afterFen)) return motifs;

    if (moveObj.captured) {
      const capVal = PIECE_VALUES[moveObj.captured] || 0;
      if (capVal >= 3) {
        motifs.push({ id: "good_capture", label: `Wins ${moveObj.captured.toUpperCase()}` });
      } else if (capVal > 0) {
        motifs.push({ id: "capture", label: "Captures pawn" });
      }
    }

    if (afterG.in_check()) {
      motifs.push({ id: "check", label: "Gives check" });
    }

    if (afterG.in_checkmate()) {
      motifs.push({ id: "checkmate", label: "Checkmate" });
    }

    const movedColor = moveObj.color || (beforeG.turn() === "w" ? "w" : "b");
    const enemyColor = movedColor === "w" ? "b" : "w";
    const grid = afterG.board();

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const p = grid[r][c];
        if (!p || p.color !== movedColor || p.type === "k") continue;
        const sq = `${"abcdefgh"[c]}${8 - r}`;
        const attackedByEnemy = afterG.in_check() ? false : isSquareAttackedBy(afterG, sq, enemyColor);
        const defendedByAlly = isSquareAttackedBy(afterG, sq, movedColor);
        if (attackedByEnemy && !defendedByAlly) {
          motifs.push({
            id: "hangs",
            label: `Hangs ${p.type.toUpperCase()} on ${sq}`,
            phrase: `${p.type.toUpperCase()} on ${sq}`
          });
        }
      }
    }

    return motifs;
  }

  function isSquareAttackedBy(chessInstance, targetSq, attackerColor) {
    const origTurn = chessInstance.turn();
    const fenParts = chessInstance.fen().split(" ");
    fenParts[1] = attackerColor;
    fenParts[3] = "-";
    const probe = new Chess();
    if (!probe.load(fenParts.join(" "))) return false;
    const moves = probe.moves({ verbose: true });
    const hit = moves.some((m) => m.to === targetSq);
    if (origTurn) {
      // probe is a scratch instance
    }
    return hit;
  }

  function renderMotifPanel(motifs, statusText = "") {
    const panel = document.getElementById("review-insights-panel");
    if (!panel) return;

    const prosLine = document.createElement("div");
    prosLine.className = "review-insight-pro";
    const consLine = document.createElement("div");
    consLine.className = "review-insight-con";

    const currentStep = app.review?.index || 0;
    const stepMotifs =
      currentStep > 0 && Array.isArray(app.review?.moveMotifs?.[currentStep - 1])
        ? app.review.moveMotifs[currentStep - 1]
        : motifs;

    if (statusText) {
      prosLine.textContent = `Pros: ${statusText}`;
      consLine.textContent = `Cons: ${statusText}`;
    } else if (currentStep === 0) {
      prosLine.textContent = "Pros: None identified";
      consLine.textContent = "Cons: None identified";
    } else if (Array.isArray(stepMotifs) && stepMotifs.length > 0) {
      const pros = [];
      const cons = [];
      for (const motif of stepMotifs) {
        if (!motif || NEUTRAL_MOTIF_IDS.has(motif.id)) continue;
        const label =
          motif.id === "hangs"
            ? (motif.phrase || motif.label || "Hangs").replace(/^Hangs:\s*/i, "")
            : (motif.label || motif.id || "").replace(/:.*/, "").trim();
        if (!label) continue;
        if (NEGATIVE_MOTIF_IDS.has(motif.id)) {
          cons.push(label);
        } else {
          pros.push(label);
        }
      }
      prosLine.textContent = `Pros: ${pros.join(", ") || "None identified"}`;
      consLine.textContent = `Cons: ${cons.join(", ") || "None identified"}`;
    } else {
      prosLine.textContent = "Pros: None identified";
      consLine.textContent = "Cons: None identified";
    }

    const children = [prosLine, consLine];
    const openingNote = evaluateOpeningProgression(currentStep);
    if (openingNote) {
      const opEl = document.createElement("div");
      opEl.className = "review-insight-opening";
      opEl.textContent = openingNote;
      children.push(opEl);
    }

    panel.replaceChildren(...children);
    panel.classList.remove("hidden");
  }

  function tokenizeOpeningUci(pgnOrUci) {
    if (!pgnOrUci) return [];
    const tokens = String(pgnOrUci)
      .replace(/\d+\.(\.\.)?/g, " ")
      .replace(/\{[^}]*\}/g, " ")
      .replace(/[!?+#]+/g, "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const g = new Chess();
    const ucis = [];
    for (const tok of tokens) {
      let mv = null;
      if (/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(tok)) {
        mv = g.move({
          from: tok.slice(0, 2).toLowerCase(),
          to: tok.slice(2, 4).toLowerCase(),
          ...(tok[4] ? { promotion: tok[4].toLowerCase() } : {})
        });
      } else {
        mv = g.move(tok, { sloppy: true });
      }
      if (!mv) return null;
      ucis.push(mv.from + mv.to + (mv.promotion || ""));
    }
    return ucis;
  }

  function parseOpeningsTsvRows(tsvText) {
    const lines = String(tsvText || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
    if (!lines.length) return [];
    const header = lines.shift().split("\t").map((c) => c.trim().toLowerCase());
    const ecoIdx = header.indexOf("eco");
    const nameIdx = header.indexOf("name");
    const pgnIdx = header.indexOf("pgn");
    if (ecoIdx < 0 || nameIdx < 0 || pgnIdx < 0) return [];

    const out = [];
    for (const row of lines) {
      const cols = row.split("\t");
      const eco = (cols[ecoIdx] || "").trim();
      const name = (cols[nameIdx] || "").trim();
      const pgn = (cols[pgnIdx] || "").trim();
      if (!name || !pgn) continue;
      const uciLine = tokenizeOpeningUci(pgn);
      if (!uciLine || !uciLine.length) continue;
      out.push({
        eco,
        name,
        uciLine,
        sig: uciLine.join(" ")
      });
    }
    return out;
  }

  function rebuildOpeningLookup() {
    openingExactMap = new Map();
    for (const entry of openingEntries) {
      if (!openingExactMap.has(entry.sig)) {
        openingExactMap.set(entry.sig, []);
      }
      openingExactMap.get(entry.sig).push(entry);
    }
  }

  function ensureOpeningsCatalogLoaded() {
    if (openingsLoaded) return Promise.resolve(openingEntries);
    if (openingsLoadPromise) return openingsLoadPromise;

    const root = getRootPrefix();
    const files = ["a", "b", "c", "d", "e"].map((ch) => `${root}data/openings_${ch}.tsv`);

    openingsLoadPromise = Promise.all(
      files.map(async (file) => {
        try {
          const resp = await fetch(file);
          if (!resp.ok) return [];
          return parseOpeningsTsvRows(await resp.text());
        } catch {
          return [];
        }
      })
    )
      .then((chunks) => {
        openingEntries = chunks.flat();
        rebuildOpeningLookup();
        openingsLoaded = true;
        return openingEntries;
      })
      .catch(() => {
        openingsLoaded = true;
        return openingEntries;
      })
      .finally(() => {
        openingsLoadPromise = null;
      });

    return openingsLoadPromise;
  }

  function getPlayedUciListUpTo(stepIndex) {
    if (!Array.isArray(app.review?.moves) || stepIndex <= 0) return [];
    const slice = app.review.moves.slice(0, Math.min(stepIndex, app.review.moves.length));
    return slice
      .map((mv) =>
        typeof mv === "string"
          ? mv
          : `${mv.from || ""}${mv.to || ""}${mv.promotion || ""}`
      )
      .filter(Boolean);
  }

  function evaluateOpeningProgression(stepIndex) {
    const ucis = getPlayedUciListUpTo(stepIndex);
    if (!ucis.length) return "";
    if (!openingEntries.length) {
      return openingsLoaded ? "" : "Checking opening...";
    }

    let lockedOpening = null;

    for (let len = 1; len <= ucis.length; len++) {
      const prefix = ucis.slice(0, len);
      const matching = openingEntries.filter(
        (entry) =>
          entry.uciLine.length >= prefix.length &&
          prefix.every((moveUci, idx) => entry.uciLine[idx] === moveUci)
      );

      if (matching.length === 1 && !lockedOpening) {
        lockedOpening = matching[0];
      }

      if (matching.length === 0) {
        const fallback =
          lockedOpening?.name ||
          openingExactMap.get(ucis.slice(0, len - 1).join(" "))?.[0]?.name ||
          "";
        return fallback ? `Branch of ${fallback}` : "";
      }
    }

    const finalSig = ucis.join(" ");
    const exactMatches = openingExactMap.get(finalSig);
    if (exactMatches && exactMatches.length > 0) {
      const chosen = lockedOpening || exactMatches[0];
      return `You played ${chosen.name}`;
    }

    if (lockedOpening) {
      if (ucis.length < lockedOpening.uciLine.length) {
        return `You played ${lockedOpening.name} (branch of ${lockedOpening.name})`;
      }
      return `You played ${lockedOpening.name}`;
    }

    return "";
  }

  function readSavedGamesForReview() {
    const merged = [];
    const seenIds = new Set();

    for (const key of [SAVED_GAMES_KEY, LEGACY_SAVED_GAMES_KEY]) {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "[]");
        if (!Array.isArray(parsed)) continue;
        for (const item of parsed) {
          if (!item || !item.pgn) continue;
          const dedupeKey = item.id != null ? String(item.id) : `${item.date || ""}|${item.pgn}`;
          if (seenIds.has(dedupeKey)) continue;
          seenIds.add(dedupeKey);
          merged.push(item);
        }
      } catch {}
    }

    return merged;
  }

  function renderSavedGamesListInReview() {
    const listEl = document.getElementById("past-games-list");
    const titleEl = document.getElementById("past-games-title");
    if (!listEl) return;

    const games = readSavedGamesForReview();
    if (titleEl) {
      titleEl.textContent = `Past Games (${games.length})`;
    }

    listEl.replaceChildren();
    if (!games.length) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.textContent = "No saved games yet.";
      listEl.appendChild(empty);
      return;
    }

    for (const entry of games) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "history-card";
      if (activeReviewedGameId != null && String(entry.id) === String(activeReviewedGameId)) {
        card.classList.add("is-selected");
      }

      const yourName =
        entry.yourName ||
        (entry.playerColor === "b" ? entry.black || "You" : entry.white || "You");
      const yourElo = entry.yourElo ?? "—";
      const maiaElo = entry.maiaElo ?? "—";
      const statsObj = entry.stats || {};
      const yourAcc = entry.yourAcc ?? "—";
      const maiaAcc = entry.maiaAcc ?? "—";
      const yourBest = entry.yourBest ?? statsObj.youB ?? 0;
      const maiaBest = entry.maiaBest ?? statsObj.maiaB ?? 0;
      const yourMistakes = entry.yourMistakes ?? statsObj.youM ?? 0;
      const maiaMistakes = entry.maiaMistakes ?? statsObj.maiaM ?? 0;
      const yourBlunders = entry.yourBlunders ?? statsObj.youX ?? 0;
      const maiaBlunders = entry.maiaBlunders ?? statsObj.maiaX ?? 0;
      const moveCount = Array.isArray(entry.moves) ? entry.moves.length : 0;
      const moveline =
        entry.moveline ||
        (Array.isArray(entry.moves) && entry.moves.length
          ? `${entry.moves.slice(0, 6).join(" ")}${entry.moves.length > 6 ? "..." : ""}`
          : `${moveCount} moves`);
      const modeLabel =
        entry.mode === "placement"
          ? "Elo Placement"
          : entry.result && entry.result !== "*"
          ? entry.result
          : "Saved Game";
      const resultBadge = entry.delta || entry.result || "Saved";

      card.innerHTML = `
        <div class="hc-head">
          <span class="hc-result">${resultBadge}</span>
          <span class="hc-mode">${modeLabel}</span>
        </div>
        <div class="hc-top">
          <div class="hc-player">
            <h4>${yourName}</h4>
            <div class="hc-stat">${yourElo}</div>
            <div class="hc-stat">${yourAcc}</div>
            <div class="hc-stat">B ${yourBest}</div>
            <div class="hc-stat">M ${yourMistakes}</div>
            <div class="hc-stat">X ${yourBlunders}</div>
          </div>
          <div class="hc-divider"></div>
          <div class="hc-player">
            <h4>Maia</h4>
            <div class="hc-stat">${maiaElo}</div>
            <div class="hc-stat">${maiaAcc}</div>
            <div class="hc-stat">B ${maiaBest}</div>
            <div class="hc-stat">M ${maiaMistakes}</div>
            <div class="hc-stat">X ${maiaBlunders}</div>
          </div>
        </div>
        <div class="hc-moves">${moveline}</div>
      `;

      card.addEventListener("click", () => {
        if (!entry.pgn || app.review?.preparing) return;
        activeReviewedGameId = entry.id ?? entry.date ?? entry.pgn;
        try {
          if (app.REVIEW_HANDOFF_KEY) {
            localStorage.setItem(app.REVIEW_HANDOFF_KEY, JSON.stringify(entry));
          }
        } catch {}
        renderSavedGamesListInReview();
        app.review.prepareReview(entry.pgn, 0, true);
      });

      listEl.appendChild(card);
    }
  }

  async function ensureMaiaReady() {
    const maiaSub = document.getElementById("maia-sub");
    if (maiaEngine) return maiaEngine;
    if (maiaInitPromise) return maiaInitPromise;

    maiaInitPromise = (async () => {
      try {
        if (typeof window.MaiaEngine === "function") {
          maiaEngine = new window.MaiaEngine();
          if (typeof maiaEngine.init === "function") {
            await maiaEngine.init();
          }
        }
        if (maiaSub) maiaSub.textContent = maiaEngine ? "Ready" : "Unavailable";
      } catch (err) {
        if (maiaSub) maiaSub.textContent = "Offline / Unloaded";
        maiaEngine = null;
      } finally {
        maiaInitPromise = null;
      }
      return maiaEngine;
    })();

    return maiaInitPromise;
  }

  async function ensureStockfishReady() {
    const sfSub = document.getElementById("sf-sub");
    if (stockfishWorker) return stockfishWorker;
    if (stockfishInitPromise) return stockfishInitPromise;

    stockfishInitPromise = (async () => {
      try {
        const root = getRootPrefix();
        const candidatePaths = [
          `${root}engines/stockfish/stockfish.js`,
          `${root}src/stockfish.js`
        ];
        for (const p of candidatePaths) {
          try {
            const resp = await fetch(p, { method: "HEAD" });
            if (resp.ok) {
              stockfishWorker = new Worker(p);
              if (sfSub) sfSub.textContent = "Ready";
              break;
            }
          } catch {}
        }
        if (!stockfishWorker && sfSub) {
          sfSub.textContent = "Unavailable";
        }
      } catch {
        if (sfSub) sfSub.textContent = "Unavailable";
      } finally {
        stockfishInitPromise = null;
      }
      return stockfishWorker;
    })();

    return stockfishInitPromise;
  }

  function queryStockfishEval(fen, depth = 12) {
    return new Promise((resolve) => {
      if (!stockfishWorker || !fen) {
        resolve(null);
        return;
      }

      let bestMove = null;
      let evalObj = { cp: 0 };
      const turn = fen.split(" ")[1] === "b" ? -1 : 1;

      const onMessage = (ev) => {
        const line = typeof ev.data === "string" ? ev.data : "";
        if (!line) return;

        const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
        if (scoreMatch) {
          const val = Number(scoreMatch[2]) * turn;
          evalObj = scoreMatch[1] === "mate" ? { mate: val } : { cp: val };
        }

        const bmMatch = line.match(/\bbestmove\s+([a-h][1-8][a-h][1-8][qrbn]?)/);
        if (bmMatch) {
          bestMove = bmMatch[1];
          cleanup();
          resolve({ bestMove, evalObj });
        }
      };

      const timer = setTimeout(() => {
        cleanup();
        resolve(bestMove ? { bestMove, evalObj } : null);
      }, 1500);

      function cleanup() {
        clearTimeout(timer);
        stockfishWorker.removeEventListener("message", onMessage);
      }

      stockfishWorker.addEventListener("message", onMessage);
      stockfishWorker.postMessage(`position fen ${fen}`);
      stockfishWorker.postMessage(`go depth ${depth}`);
    });
  }

  async function queryMaiaCandidates(fen) {
    const eng = await ensureMaiaReady();
    if (!eng || !fen) return [];
    try {
      if (typeof eng.predict === "function") {
        const res = await eng.predict(fen, { elo: 1500 });
        if (Array.isArray(res)) return res;
        if (Array.isArray(res?.moves)) return res.moves;
      } else if (typeof eng.getTopMoves === "function") {
        const res = await eng.getTopMoves(fen, 4);
        if (Array.isArray(res)) return res;
      }
    } catch {}
    return [];
  }

  async function refreshBoardAnalysisForFen(fen, moveForMotifs = null) {
    const stepIdx = app.review.index || 0;
    const beforeFen =
      stepIdx > 0 && Array.isArray(app.review.fens) && app.review.fens[stepIdx - 1]
        ? app.review.fens[stepIdx - 1]
        : null;

    if (stepIdx > 0 && Array.isArray(app.review.moveMotifs) && !app.review.moveMotifs[stepIdx - 1]) {
      app.review.moveMotifs[stepIdx - 1] = computeBasicMoveMotifs(beforeFen, fen, moveForMotifs);
    }

    renderMotifPanel(
      stepIdx > 0 && Array.isArray(app.review.moveMotifs?.[stepIdx - 1])
        ? app.review.moveMotifs[stepIdx - 1]
        : []
    );

    const [maiaMoves, sfRes] = await Promise.all([
      queryMaiaCandidates(fen),
      queryStockfishEval(fen, 12)
    ]);

    renderCandidatePills("maia-moves", maiaMoves, "#38bdf8");

    const sfList = sfRes?.bestMove ? [{ uci: sfRes.bestMove }] : [];
    renderCandidatePills("sf-moves", sfList, "#22c55e");

    if (sfRes?.evalObj) {
      if (!Array.isArray(app.review.evals)) app.review.evals = [];
      app.review.evals[stepIdx] = sfRes.evalObj;
      renderEvalBar(sfRes.evalObj);
    }
  }

  function parsePgnIntoSequence(pgn) {
    const g = new Chess();
    const ok = g.load_pgn(pgn, { sloppy: true });
    if (!ok) {
      return {
        fens: [new Chess().fen()],
        moves: [],
        moveMotifs: []
      };
    }

    const verboseHistory = g.history({ verbose: true });
    const replay = new Chess();
    const fens = [replay.fen()];
    const moves = [];
    const moveMotifs = [];

    for (const mv of verboseHistory) {
      const prevFen = replay.fen();
      const applied = replay.move(mv);
      if (!applied) break;
      const nextFen = replay.fen();
      fens.push(nextFen);
      moves.push(applied);
      moveMotifs.push(computeBasicMoveMotifs(prevFen, nextFen, applied));
    }

    return { fens, moves, moveMotifs };
  }

  app.review.stepTo = function stepTo(targetIndex) {
    const total = Array.isArray(app.review.moves) ? app.review.moves.length : 0;
    const clamped = Math.max(0, Math.min(total, Number(targetIndex) || 0));
    app.review.index = clamped;
    app.renderBoard();
    app.renderMoveBar();

    const fen = getActiveFen();
    const moveObj = getLastMoveForStep(clamped);
    refreshBoardAnalysisForFen(fen, moveObj);
  };

  app.review.prepareReview = async function prepareReview(pgn, startIndex = 0, autoOpen = false) {
    const token = ++reviewSessionToken;
    app.review.active = true;
    app.review.preparing = true;
    app.review.pgn = pgn || "";

    await ensureOpeningsCatalogLoaded();
    if (token !== reviewSessionToken) return;

    const seq = parsePgnIntoSequence(app.review.pgn);
    app.review.fens = seq.fens;
    app.review.moves = seq.moves;
    app.review.moveMotifs = seq.moveMotifs;
    app.review.evals = seq.fens.map(() => ({ cp: 0 }));

    const clampedStart = Math.max(0, Math.min(seq.moves.length, Number(startIndex) || 0));
    app.review.index = clampedStart;
    app.review.preparing = false;

    app.renderBoard();
    app.renderMoveBar();

    const fen = getActiveFen();
    const moveObj = getLastMoveForStep(clampedStart);
    await refreshBoardAnalysisForFen(fen, moveObj);
  };

  function bindControls() {
    document.getElementById("back-btn")?.addEventListener("click", () => {
      const root = getRootPrefix();
      window.location.href = `${root}index.html`;
    });

    document.getElementById("prev-btn")?.addEventListener("click", () => {
      if (typeof app.review.stepTo === "function") {
        app.review.stepTo((app.review.index || 0) - 1);
      }
    });

    document.getElementById("next-btn")?.addEventListener("click", () => {
      if (typeof app.review.stepTo === "function") {
        app.review.stepTo((app.review.index || 0) + 1);
      }
    });

    document.getElementById("flip-btn")?.addEventListener("click", () => {
      app.review.orientation = app.review.orientation === "b" ? "w" : "b";
      app.renderBoard();
      const fen = getActiveFen();
      const moveObj = getLastMoveForStep(app.review.index || 0);
      refreshBoardAnalysisForFen(fen, moveObj);
    });

    document.addEventListener("keydown", (e) => {
      if (e.target && ["INPUT", "TEXTAREA"].includes(e.target.tagName)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        app.review.stepTo((app.review.index || 0) - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        app.review.stepTo((app.review.index || 0) + 1);
      }
    });
  }

  function init() {
    bindControls();

    if (app.mode === "review") {
      app.renderBoard();
      app.renderMoveBar();
      renderSavedGamesListInReview();
      renderMotifPanel([], "");

      ensureOpeningsCatalogLoaded().then(() => {
        renderMotifPanel([], "");
      });
      ensureMaiaReady().catch(() => {});
      ensureStockfishReady().catch(() => {});

      window.addEventListener(GAMES_UPDATED_EVENT, renderSavedGamesListInReview);
      window.addEventListener("storage", (e) => {
        if (!e.key || e.key === SAVED_GAMES_KEY || e.key === LEGACY_SAVED_GAMES_KEY) {
          renderSavedGamesListInReview();
        }
      });

      try {
        const handoffRaw = localStorage.getItem(app.REVIEW_HANDOFF_KEY);
        const savedGames = readSavedGamesForReview();
        let initialGame = null;
        if (handoffRaw) {
          const handoff = JSON.parse(handoffRaw);
          if (handoff?.pgn) initialGame = handoff;
        }
        if (!initialGame && savedGames.length > 0) {
          initialGame = savedGames[0];
        }
        if (initialGame?.pgn) {
          activeReviewedGameId = initialGame.id ?? initialGame.date ?? initialGame.pgn;
          renderSavedGamesListInReview();
          app.review.prepareReview(initialGame.pgn, 0, true);
        }
      } catch (err) {
        console.warn("Could not load review handoff:", err);
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();