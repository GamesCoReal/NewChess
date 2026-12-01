(function () {
  "use strict";

  const TSV_FILES = [
    "./openings_brackets/openings_a.tsv",
    "./openings_brackets/openings_b.tsv",
    "./openings_brackets/openings_c.tsv",
    "./openings_brackets/openings_d.tsv",
    "./openings_brackets/openings_e.tsv"
  ];
  const MASTERY_KEY = "newchess_openings_mastered_v1";

  const PIECE_IMAGES = {
    wp: "../assets/visuals/pieces/white_pawn.png",
    wn: "../assets/visuals/pieces/white_knight.png",
    wb: "../assets/visuals/pieces/white_bishop.png",
    wr: "../assets/visuals/pieces/white_rook.png",
    wq: "../assets/visuals/pieces/white_queen.png",
    wk: "../assets/visuals/pieces/white_king.png",
    bp: "../assets/visuals/pieces/black_pawn.png",
    bn: "../assets/visuals/pieces/black_knight.png",
    bb: "../assets/visuals/pieces/black_bishop.png",
    br: "../assets/visuals/pieces/black_rook.png",
    bq: "../assets/visuals/pieces/black_queen.png",
    bk: "../assets/visuals/pieces/black_king.png"
  };

  let masteredSet = new Set(loadMastery());
  let allLines = [];
  let rootFolder = null;
  let currentPath = [];
  let searchQuery = "";

  let activeLine = null;
  let trainerGame = null;
  let trainerMoves = []; // Array of verbose move objects { from, to, san, promotion }
  let trainerPly = 0;
  let trainerFlipped = false;
  let selectedSq = null;
  let hintStage = 0; // 0: none, 1: highlight `from` square, 2: highlight `to` square + draw arrow
  let hintFromSq = null;
  let hintToSq = null;

  const gridEl = document.getElementById("op-grid");
  const statusEl = document.getElementById("op-status");
  const breadcrumbEl = document.getElementById("op-breadcrumb");
  const searchInputEl = document.getElementById("op-search-input");

  const trainerEl = document.getElementById("op-trainer");
  const boardFrameEl = document.getElementById("op-board-frame");
  const trainerTitleEl = document.getElementById("op-trainer-title");
  const trainerMetaEl = document.getElementById("op-trainer-meta");
  const trainerBoardEl = document.getElementById("op-trainer-board");
  const trainerStatusEl = document.getElementById("op-trainer-status");
  const trainerPgnEl = document.getElementById("op-trainer-pgn");
  const masterBtnEl = document.getElementById("op-master-btn");

  const settingsModalEl = document.getElementById("op-settings-modal");

  function loadMastery() {
    try {
      const raw = JSON.parse(localStorage.getItem(MASTERY_KEY) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function saveMastery() {
    try {
      localStorage.setItem(MASTERY_KEY, JSON.stringify(Array.from(masteredSet)));
    } catch {}
  }

  function lineKey(line) {
    return `${line.fullName}__${line.pgn}`;
  }

  function parseTsvText(text) {
    const rows = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (!raw || !raw.trim()) continue;
      const cols = raw.split("\t");
      if (i === 0 && cols[0]?.trim().toLowerCase() === "eco" && cols[1]?.trim().toLowerCase() === "name") {
        continue;
      }
      // Columns: eco | name | pgn | playercount | win | draw | loss
      // Intentionally ignore cols[0] (eco)
      const name = (cols[1] || "").trim();
      const pgn = (cols[2] || "").trim();
      if (!name || !pgn) continue;

      const players = Math.max(1, Number(cols[3]) || 1);
      const win = Math.max(0, Number(cols[4]) || 0);
      const draw = Math.max(0, Number(cols[5]) || 0);
      const loss = Math.max(0, Number(cols[6]) || 0);

      rows.push({
        name,
        pgn,
        players,
        win,
        draw,
        loss,
        fen: pgnToFen(pgn)
      });
    }
    return rows;
  }

  function extractVerboseMoves(pgn) {
    if (typeof window.Chess !== "function") return [];
    const g = new window.Chess();
    const tokens = pgn
      .replace(/\{[^}]*\}/g, " ")
      .replace(/\d+\.+\s*/g, " ")
      .replace(/(1-0|0-1|1\/2-1\/2|\*)\s*$/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    const verboseList = [];
    for (const tok of tokens) {
      const mv = g.move(tok, { sloppy: true });
      if (!mv) break;
      verboseList.push(mv);
    }
    return verboseList;
  }

  function pgnToFen(pgn) {
    const fallback = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    if (typeof window.Chess !== "function") return fallback;
    const g = new window.Chess();
    const moves = extractVerboseMoves(pgn);
    for (const m of moves) {
      g.move({ from: m.from, to: m.to, promotion: m.promotion || "q" });
    }
    return g.fen();
  }

  function fenToBoardMatrix(fen) {
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const placement = (fen || startFen).split(" ")[0].split("/");
    const matrix = [];
    for (let r = 0; r < 8; r++) {
      const row = [];
      const rankStr = placement[r] || "8";
      for (const ch of rankStr) {
        if (/[1-8]/.test(ch)) {
          const emptyCount = parseInt(ch, 10);
          for (let k = 0; k < emptyCount; k++) row.push(null);
        } else {
          const color = ch === ch.toUpperCase() ? "w" : "b";
          const type = ch.toLowerCase();
          row.push(color + type);
        }
      }
      while (row.length < 8) row.push(null);
      matrix.push(row.slice(0, 8));
    }
    return matrix;
  }

  function splitOpeningHierarchy(fullName) {
    const colonIdx = fullName.indexOf(":");
    if (colonIdx === -1) {
      return { root: fullName.trim(), chain: [] };
    }
    const root = fullName.slice(0, colonIdx).trim();
    const rest = fullName.slice(colonIdx + 1).trim();
    const chain = rest.split(",").map((s) => s.trim()).filter(Boolean);
    return { root, chain };
  }

  function createFolder(title, pathKey) {
    return {
      type: "folder",
      title,
      key: pathKey,
      subfolders: new Map(),
      lines: []
    };
  }

  function buildTree(lines) {
    const root = createFolder("All Openings", "__root__");

    for (const line of lines) {
      const { root: topName, chain } = splitOpeningHierarchy(line.name);
      if (!root.subfolders.has(topName)) {
        root.subfolders.set(topName, createFolder(topName, topName));
      }
      let cursor = root.subfolders.get(topName);

      if (chain.length === 0) {
        cursor.lines.push({
          ...line,
          displayTitle: topName,
          fullName: line.name
        });
        continue;
      }

      for (let i = 0; i < chain.length; i++) {
        const segment = chain[i];
        const nextKey = `${cursor.key} > ${segment}`;
        if (!cursor.subfolders.has(segment)) {
          cursor.subfolders.set(segment, createFolder(segment, nextKey));
        }
        cursor = cursor.subfolders.get(segment);
      }

      cursor.lines.push({
        ...line,
        displayTitle: chain[chain.length - 1],
        fullName: line.name
      });
    }

    return root;
  }

  function collectDescendantLines(folder) {
    const out = [...folder.lines];
    for (const sub of folder.subfolders.values()) {
      out.push(...collectDescendantLines(sub));
    }
    return out;
  }

  function computeFolderStats(folder) {
    const descendants = collectDescendantLines(folder);
    const total = descendants.length;
    let mastered = 0;
    let weightedWin = 0;
    let weightedDraw = 0;
    let weightedLoss = 0;
    let totalPlayers = 0;

    let representative = descendants[0] || null;
    for (const d of descendants) {
      if (masteredSet.has(lineKey(d))) mastered++;
      weightedWin += d.win * d.players;
      weightedDraw += d.draw * d.players;
      weightedLoss += d.loss * d.players;
      totalPlayers += d.players;
      if (!representative || d.players > representative.players) {
        representative = d;
      }
    }

    const denom = totalPlayers > 0 ? totalPlayers : Math.max(1, total);
    return {
      total,
      mastered,
      win: weightedWin / denom,
      draw: weightedDraw / denom,
      loss: weightedLoss / denom,
      fen: representative?.fen || "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    };
  }

  function normalizeWdl(win, draw, loss) {
    const sum = (win || 0) + (draw || 0) + (loss || 0);
    if (sum <= 0) return { w: 34, d: 32, l: 34 };
    return {
      w: (win / sum) * 100,
      d: (draw / sum) * 100,
      l: (loss / sum) * 100
    };
  }

  function renderMiniBoard(fen) {
    const board = document.createElement("div");
    board.className = "op-mini-board";
    const matrix = fenToBoardMatrix(fen);

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const sq = document.createElement("div");
        sq.className = "op-mini-sq " + (((r + c) % 2 === 0) ? "light" : "dark");
        const code = matrix[r][c];
        if (code && PIECE_IMAGES[code]) {
          const img = document.createElement("img");
          img.className = "op-mini-piece";
          img.src = PIECE_IMAGES[code];
          img.alt = "";
          img.loading = "lazy";
          sq.appendChild(img);
        }
        board.appendChild(sq);
      }
    }
    return board;
  }

  function renderWdlBar(win, draw, loss) {
    const { w, d, l } = normalizeWdl(win, draw, loss);
    const bar = document.createElement("div");
    bar.className = "op-wdl-bar";

    const winEl = document.createElement("div");
    winEl.className = "op-wdl-win";
    winEl.style.width = `${w.toFixed(2)}%`;

    const drawEl = document.createElement("div");
    drawEl.className = "op-wdl-draw";
    drawEl.style.width = `${d.toFixed(2)}%`;

    const lossEl = document.createElement("div");
    lossEl.className = "op-wdl-loss";
    lossEl.style.width = `${l.toFixed(2)}%`;

    bar.append(winEl, drawEl, lossEl);
    return bar;
  }

  function renderBreadcrumb() {
    if (!breadcrumbEl) return;
    breadcrumbEl.replaceChildren();
    if (searchQuery.trim() || currentPath.length === 0) {
      breadcrumbEl.hidden = true;
      return;
    }
    breadcrumbEl.hidden = false;

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "op-crumb-btn";
    allBtn.textContent = "All Openings";
    allBtn.addEventListener("click", () => {
      currentPath = [];
      renderView();
    });
    breadcrumbEl.appendChild(allBtn);

    currentPath.forEach((folder, idx) => {
      const sep = document.createElement("span");
      sep.className = "op-crumb-sep";
      sep.textContent = "›";
      breadcrumbEl.appendChild(sep);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "op-crumb-btn";
      btn.textContent = folder.title;
      btn.addEventListener("click", () => {
        currentPath = currentPath.slice(0, idx + 1);
        renderView();
      });
      breadcrumbEl.appendChild(btn);
    });
  }

  function createFolderCard(folder) {
    const stats = computeFolderStats(folder);
    const card = document.createElement("button");
    card.type = "button";
    card.className = "op-card";

    card.appendChild(renderMiniBoard(stats.fen));

    const title = document.createElement("div");
    title.className = "op-card-title";
    title.textContent = folder.title;
    title.title = folder.title;
    card.appendChild(title);

    const sub = document.createElement("div");
    sub.className = "op-card-sub mastery";
    if (stats.mastered > 0 && stats.mastered >= stats.total) sub.classList.add("done");
    else if (stats.mastered > 0) sub.classList.add("some");
    sub.textContent = `${stats.mastered}/${stats.total} mastered`;
    card.appendChild(sub);

    card.appendChild(renderWdlBar(stats.win, stats.draw, stats.loss));

    card.addEventListener("click", () => {
      currentPath.push(folder);
      renderView();
    });
    return card;
  }

  function createLineCard(line) {
    const isMastered = masteredSet.has(lineKey(line));
    const card = document.createElement("button");
    card.type = "button";
    card.className = "op-card";

    card.appendChild(renderMiniBoard(line.fen));

    const title = document.createElement("div");
    title.className = "op-card-title";
    title.textContent = line.displayTitle || line.name;
    title.title = line.name;
    card.appendChild(title);

    const sub = document.createElement("div");
    sub.className = "op-card-sub moves";
    sub.textContent = isMastered ? `Mastered · ${line.pgn}` : line.pgn;
    sub.title = line.pgn;
    card.appendChild(sub);

    card.appendChild(renderWdlBar(line.win, line.draw, line.loss));

    card.addEventListener("click", () => openTrainer(line));
    return card;
  }

  function renderView() {
    if (!gridEl || !rootFolder) return;
    renderBreadcrumb();
    gridEl.replaceChildren();

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const matches = allLines.filter(
        (l) => l.name.toLowerCase().includes(q) || l.pgn.toLowerCase().includes(q)
      );
      statusEl.textContent = `${matches.length} matching lines for "${searchQuery.trim()}"`;
      for (const line of matches.slice(0, 120)) {
        gridEl.appendChild(createLineCard(line));
      }
      return;
    }

    const activeFolder = currentPath.length ? currentPath[currentPath.length - 1] : rootFolder;
    const folders = Array.from(activeFolder.subfolders.values()).sort((a, b) =>
      a.title.localeCompare(b.title)
    );
    const lines = activeFolder.lines.slice();

    statusEl.textContent =
      activeFolder === rootFolder
        ? `${folders.length} opening families · ${allLines.length} lines`
        : `${activeFolder.title} — ${folders.length} sub-folders · ${lines.length} lines`;

    for (const sub of folders) {
      gridEl.appendChild(createFolderCard(sub));
    }
    for (const ln of lines) {
      gridEl.appendChild(createLineCard(ln));
    }
  }

  function sqToCenterPct(sq) {
    const file = sq.charCodeAt(0) - 97;
    const rank = parseInt(sq[1], 10);
    const col = trainerFlipped ? 7 - file : file;
    const row = trainerFlipped ? rank - 1 : 8 - rank;
    return { x: (col + 0.5) * 12.5, y: (row + 0.5) * 12.5 };
  }

  function renderHintArrow() {
    boardFrameEl?.querySelectorAll(".op-hint-overlay").forEach((n) => n.remove());
    if (hintStage < 2 || !hintFromSq || !hintToSq || !boardFrameEl) return;

    const p1 = sqToCenterPct(hintFromSq);
    const p2 = sqToCenterPct(hintToSq);

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "op-hint-overlay");
    svg.setAttribute("viewBox", "0 0 100 100");

    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
    marker.setAttribute("id", "op-hint-arrow");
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
    line.setAttribute("marker-end", "url(#op-hint-arrow)");
    svg.appendChild(line);

    boardFrameEl.appendChild(svg);
  }

  function rebuildTrainerBoard() {
    if (!trainerBoardEl || !trainerGame) return;
    trainerBoardEl.innerHTML = "";
    const board = trainerGame.board();
    const hist = trainerGame.history({ verbose: true });
    const lastMove = hist.length ? hist[hist.length - 1] : null;

    const ranks = trainerFlipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
    const files = trainerFlipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];

    for (const r of ranks) {
      for (const f of files) {
        const sqName = "abcdefgh"[f] + r;
        const cell = document.createElement("div");
        cell.className = "op-sq " + (((r + f) % 2 === 0) ? "light" : "dark");
        if (sqName === selectedSq) cell.classList.add("selected");
        if (lastMove && (lastMove.from === sqName || lastMove.to === sqName)) {
          cell.classList.add("last");
        }
        if (hintStage >= 1 && sqName === hintFromSq) cell.classList.add("hint-from");
        if (hintStage >= 2 && sqName === hintToSq) cell.classList.add("hint-to");

        const piece = board[8 - r][f];
        if (piece) {
          const code = piece.color + piece.type;
          if (PIECE_IMAGES[code]) {
            const img = document.createElement("img");
            img.className = "op-piece";
            img.src = PIECE_IMAGES[code];
            img.alt = "";
            cell.appendChild(img);
          }
        }

        cell.addEventListener("click", () => handleTrainerSquareClick(sqName));
        trainerBoardEl.appendChild(cell);
      }
    }

    renderHintArrow();
  }

  function resetHintState() {
    hintStage = 0;
    hintFromSq = null;
    hintToSq = null;
  }

  function handleTrainerSquareClick(sqName) {
    if (!trainerGame || trainerPly >= trainerMoves.length) return;
    const expected = trainerMoves[trainerPly];
    if (!expected) return;

    if (!selectedSq) {
      const piece = trainerGame.get(sqName);
      if (piece && piece.color === trainerGame.turn()) {
        selectedSq = sqName;
        rebuildTrainerBoard();
      }
      return;
    }

    if (sqName === selectedSq) {
      selectedSq = null;
      rebuildTrainerBoard();
      return;
    }

    const from = selectedSq;
    const to = sqName;
    selectedSq = null;

    if (from === expected.from && to === expected.to) {
      trainerGame.move({ from: expected.from, to: expected.to, promotion: expected.promotion || "q" });
      trainerPly++;
      resetHintState();
      updateTrainerReadout();
      rebuildTrainerBoard();
    } else {
      trainerStatusEl.textContent = `Not that move — try again or press Hint (Move ${trainerPly + 1} of ${trainerMoves.length})`;
      rebuildTrainerBoard();
    }
  }

  function handleHintClick() {
    if (!trainerGame || trainerPly >= trainerMoves.length) return;
    const expected = trainerMoves[trainerPly];
    if (!expected) return;

    if (hintStage === 0) {
      hintStage = 1;
      hintFromSq = expected.from;
      hintToSq = null;
      selectedSq = null;
      trainerStatusEl.textContent = `Hint 1: piece on ${expected.from.toUpperCase()} — press Hint again for target square & arrow.`;
    } else if (hintStage === 1) {
      hintStage = 2;
      hintFromSq = expected.from;
      hintToSq = expected.to;
      trainerStatusEl.textContent = `Hint 2: ${expected.from.toUpperCase()} → ${expected.to.toUpperCase()} (${expected.san})`;
    }
    rebuildTrainerBoard();
  }

  function updateTrainerReadout() {
    if (!activeLine) return;
    const playedSan = trainerMoves.slice(0, trainerPly).map((m, idx) => {
      const numPrefix = idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : "";
      return `${numPrefix}${m.san}`;
    });
    trainerPgnEl.textContent = playedSan.length ? playedSan.join(" ") : "(start position)";

    if (trainerPly >= trainerMoves.length) {
      trainerStatusEl.textContent = `Line completed (${trainerMoves.length} moves) · W ${activeLine.win}% / D ${activeLine.draw}% / L ${activeLine.loss}%`;
    } else {
      trainerStatusEl.textContent = `Move ${trainerPly + 1} of ${trainerMoves.length} · W ${activeLine.win}% / D ${activeLine.draw}% / L ${activeLine.loss}%`;
    }

    const done = masteredSet.has(lineKey(activeLine));
    masterBtnEl.textContent = done ? "Mastered ✓" : "Mark Mastered";
    masterBtnEl.classList.toggle("active", done);
  }

  function syncTrainerStep(targetPly) {
    if (!activeLine || typeof window.Chess !== "function") return;
    trainerPly = Math.max(0, Math.min(trainerMoves.length, targetPly));
    selectedSq = null;
    resetHintState();
    trainerGame = new window.Chess();
    for (let i = 0; i < trainerPly; i++) {
      const m = trainerMoves[i];
      trainerGame.move({ from: m.from, to: m.to, promotion: m.promotion || "q" });
    }
    updateTrainerReadout();
    rebuildTrainerBoard();
  }

  function syncUrlWithOpening(line) {
    try {
      const url = new URL(window.location.href);
      if (line) {
        url.searchParams.set("opening", line.name);
        url.searchParams.set("pgn", line.pgn);
      } else {
        url.searchParams.delete("opening");
        url.searchParams.delete("pgn");
      }
      window.history.replaceState({}, "", url.toString());
    } catch {}
  }

  function openTrainer(line) {
    activeLine = line;
    trainerMoves = extractVerboseMoves(line.pgn);
    trainerFlipped = false;
    trainerTitleEl.textContent = line.name;
    trainerMetaEl.textContent = `Games: ${line.players.toLocaleString()} · Win ${line.win}% · Draw ${line.draw}% · Loss ${line.loss}%`;
    trainerEl.hidden = false;
    syncUrlWithOpening(line);
    syncTrainerStep(0);
    trainerEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function closeTrainer() {
    activeLine = null;
    selectedSq = null;
    resetHintState();
    trainerEl.hidden = true;
    syncUrlWithOpening(null);
  }

  async function init() {
    searchInputEl?.addEventListener("input", () => {
      searchQuery = searchInputEl.value || "";
      renderView();
    });

    document.getElementById("op-flip-btn")?.addEventListener("click", () => {
      trainerFlipped = !trainerFlipped;
      rebuildTrainerBoard();
    });
    document.getElementById("op-hint-btn")?.addEventListener("click", handleHintClick);
    document.getElementById("op-reset-line-btn")?.addEventListener("click", () => syncTrainerStep(0));
    document.getElementById("op-show-line-btn")?.addEventListener("click", () => syncTrainerStep(trainerMoves.length));
    document.getElementById("op-close-trainer-btn")?.addEventListener("click", closeTrainer);

    masterBtnEl?.addEventListener("click", () => {
      if (!activeLine) return;
      const key = lineKey(activeLine);
      if (masteredSet.has(key)) masteredSet.delete(key);
      else masteredSet.add(key);
      saveMastery();
      updateTrainerReadout();
      renderView();
    });

    document.getElementById("op-settings-btn")?.addEventListener("click", () => {
      settingsModalEl.hidden = false;
      settingsModalEl.setAttribute("aria-hidden", "false");
    });
    const closeSettings = () => {
      settingsModalEl.hidden = true;
      settingsModalEl.setAttribute("aria-hidden", "true");
    };
    document.getElementById("op-settings-close")?.addEventListener("click", closeSettings);
    document.getElementById("op-settings-backdrop")?.addEventListener("click", closeSettings);
    document.getElementById("op-settings-save")?.addEventListener("click", closeSettings);
    document.getElementById("op-reset-mastery-btn")?.addEventListener("click", () => {
      masteredSet.clear();
      saveMastery();
      renderView();
      if (activeLine) updateTrainerReadout();
    });

    const loaded = [];
    for (const path of TSV_FILES) {
      try {
        const res = await fetch(path);
        if (!res.ok) continue;
        const txt = await res.text();
        loaded.push(...parseTsvText(txt));
      } catch {}
    }

    allLines = loaded;
    rootFolder = buildTree(allLines);
    renderView();

    try {
      const params = new URLSearchParams(window.location.search);
      const qOpening = params.get("opening");
      const qPgn = params.get("pgn");
      if (qOpening || qPgn) {
        const match = allLines.find(
          (l) => (qOpening && l.name === qOpening) || (qPgn && l.pgn === qPgn)
        );
        if (match) {
          openTrainer(match);
        } else if (qPgn) {
          openTrainer({
            name: qOpening || "Custom Line",
            pgn: qPgn,
            players: 1,
            win: 0,
            draw: 0,
            loss: 0,
            fen: pgnToFen(qPgn)
          });
        }
      }
    } catch {}
  }

  init();
})();