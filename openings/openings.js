(function (app) {
  const MASTERED_KEY = "chess_openings_mastered";

  const RAW_OPENINGS_TSV = `eco\tname\tpgn\tplayercount\twin\tdraw\tloss
A00\tAmar Opening: Paris Gambit\t1. Nh3 d5 2. g3 e5 3. f4\t20227\t46.7\t3.7\t49.6
A00\tAmar Opening: Paris Gambit, Gent Gambit\t1. Nh3 d5 2. g3 e5 3. f4 Bxh3 4. Bxh3 exf4 5. O-O fxg3 6. hxg3\t309\t45.31\t7.44\t47.25
A00\tAmsterdam Attack\t1. e3 e5 2. c4 d6 3. Nc3 Nc6 4. b3 Nf6\t5820\t50.4\t3.28\t46.32
A00\tAnderssen's Opening: Polish Gambit\t1. a3 a5 2. b4\t13773\t48.62\t6.91\t44.46
A00\tBarnes Opening: Fool's Mate\t1. f3 e5 2. g4 Qh4#\t48440\t0.0\t0.0\t100.0
A00\tBarnes Opening: Gedult Gambit\t1. f3 d5 2. e4 g6 3. d4 dxe4 4. c3\t373\t49.87\t1.61\t48.53
A00\tBarnes Opening: Gedult Gambit\t1. f3 f5 2. e4 fxe4 3. Nc3\t1346\t50.15\t2.45\t47.4
A00\tBarnes Opening: Hammerschlag\t1. f3 e5 2. Kf2\t417545\t47.37\t3.44\t49.19
A00\tClemenz Opening: Spike Lee Gambit\t1. h3 h5 2. g4\t7690\t39.3\t10.57\t50.13
A00\tCreepy Crawly Formation: Classical Defense\t1. h3 d5 2. a3 e5\t263123\t46.42\t3.59\t49.99
A00\tFormation: Hippopotamus Attack\t1. a3 e5 2. b3 d5 3. c3 Nf6 4. d3 Nc6 5. e3 Bd6 6. f3 O-O 7. g3\t3210\t37.76\t2.71\t59.53
A00\tFormation: Shy Attack\t1. a3 e5 2. g3 d5 3. Bg2 Nf6 4. d3 Nc6 5. Nd2 Bd6 6. e3 O-O 7. h3\t58\t46.55\t6.9\t46.55
A00\tGlobal Opening\t1. h3 e5 2. a3\t491022\t46.57\t3.59\t49.84
A00\tGrob Opening: Double Grob, Coca-Cola Gambit\t1. g4 g5 2. f4\t6280\t27.83\t21.43\t50.73
A00\tGrob Opening: Grob Gambit\t1. g4 d5 2. Bg2\t5835916\t51.93\t3.23\t44.84
A00\tGrob Opening: Grob Gambit Declined\t1. g4 d5 2. Bg2 c6\t1056939\t47.2\t3.82\t48.98
A00\tGrob Opening: Grob Gambit, Basman Gambit\t1. g4 d5 2. Bg2 h5 3. gxh5\t6055\t49.45\t3.55\t47.0`;

  function parseSanMoves(pgnStr = "") {
    return pgnStr
      .replace(/\d+\.(\.\.)?/g, " ")
      .replace(/\b(1-0|0-1|1\/2-1\/2|\*)\b/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  function parseTsvOpenings(tsvText) {
    const lines = tsvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (!lines.length) return [];

    const hasHeader = lines[0].toLowerCase().startsWith("eco\t");
    const dataLines = hasHeader ? lines.slice(1) : lines;

    const groupsMap = new Map();

    dataLines.forEach((line, idx) => {
      const cols = line.split("\t");
      if (cols.length < 3) return;

      const eco = (cols[0] || "A00").trim();
      const name = (cols[1] || "Unnamed Opening").trim();
      const pgn = (cols[2] || "").trim();
      const playercount = Number(cols[3] || 0);
      const win = Number(cols[4] || 0);
      const draw = Number(cols[5] || 0);
      const loss = Number(cols[6] || 0);

      const moves = parseSanMoves(pgn);
      const colonIdx = name.indexOf(":");
      const familyName = colonIdx > -1 ? name.slice(0, colonIdx).trim() : name;
      const variationName = colonIdx > -1 ? name.slice(colonIdx + 1).trim() : name;

      if (!groupsMap.has(familyName)) {
        groupsMap.set(familyName, {
          id: `group-${familyName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
          title: familyName,
          subtitle: `${eco} Opening Family`,
          eco,
          moves: moves.slice(0, 2),
          totalLines: 0,
          children: []
        });
      }

      const group = groupsMap.get(familyName);
      group.totalLines += 1;
      if (group.moves.length === 0 && moves.length > 0) {
        group.moves = moves.slice(0, 2);
      }

      group.children.push({
        id: `var-${eco}-${idx}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        title: variationName,
        fullName: name,
        subtitle: `${eco} · ${playercount.toLocaleString()} games (${win}% W / ${draw}% D / ${loss}% L)`,
        eco,
        pgn,
        moves,
        playercount,
        win,
        draw,
        loss,
        totalLines: 1
      });
    });

    return Array.from(groupsMap.values());
  }

  const OPENINGS_TREE = parseTsvOpenings(RAW_OPENINGS_TSV);

  const gridEl = document.getElementById("openings-grid");
  const searchEl = document.getElementById("openings-search");
  const toolbarEl = document.getElementById("openings-toolbar");
  const backBtnEl = document.getElementById("openings-back-btn");
  const breadcrumbEl = document.getElementById("openings-breadcrumb");
  const boardSectionEl = document.getElementById("openings-board-section");
  const activeTitleEl = document.getElementById("openings-active-title");
  const flipBtnEl = document.getElementById("openings-flip-btn");

  let navStack = [];
  let searchQuery = "";

  function getMasteredMap() {
    try {
      return JSON.parse(localStorage.getItem(MASTERED_KEY) || "{}");
    } catch (_) {
      return {};
    }
  }

  function buildMiniBoard(moves = []) {
    const posGame = new Chess();
    let last = null;

    for (const san of moves) {
      const applied = posGame.move(san);
      if (!applied) break;
      last = { from: applied.from, to: applied.to };
    }

    const miniEl = document.createElement("div");
    miniEl.className = "mini-board";

    const boardMatrix = posGame.board();
    const fileLetters = ["a", "b", "c", "d", "e", "f", "g", "h"];

    for (let rPos = 0; rPos < 8; rPos++) {
      const rankIdx = 7 - rPos;
      for (let fPos = 0; fPos < 8; fPos++) {
        const squareName = fileLetters[fPos] + (rankIdx + 1);
        const isLight = (rankIdx + fPos) % 2 !== 0;

        const sqEl = document.createElement("div");
        sqEl.className = `mini-sq ${isLight ? "light" : "dark"}`;

        if (last && (last.from === squareName || last.to === squareName)) {
          sqEl.classList.add("mini-last");
        }

        const piece = boardMatrix[rPos][fPos];
        if (piece) {
          const img = document.createElement("img");
          img.className = "mini-piece";
          img.src = `${app.PIECE_PATH}/${app.getPieceFilename(piece)}`;
          img.alt = `${app.COLOR_MAP[piece.color]} ${app.TYPE_MAP[piece.type]}`;
          sqEl.appendChild(img);
        }

        miniEl.appendChild(sqEl);
      }
    }

    return miniEl;
  }

  function getTotalCount(node) {
    if (Array.isArray(node.children) && node.children.length) {
      return node.children.reduce((sum, child) => sum + getTotalCount(child), 0);
    }
    return typeof node.totalLines === "number" ? node.totalLines : 1;
  }

  function getMasteredCount(node) {
    const masteredMap = getMasteredMap();
    if (Array.isArray(node.children) && node.children.length) {
      return node.children.reduce((sum, child) => sum + getMasteredCount(child), 0);
    }
    return masteredMap[node.id] ? 1 : 0;
  }

  function collectMatchingNodes(nodes, q) {
    const results = [];
    for (const node of nodes) {
      const hay = `${node.title} ${node.fullName || ""} ${node.eco || ""} ${node.subtitle || ""} ${(node.moves || []).join(" ")}`.toLowerCase();
      if (hay.includes(q)) {
        results.push(node);
      }
      if (Array.isArray(node.children) && node.children.length) {
        results.push(...collectMatchingNodes(node.children, q));
      }
    }
    return results;
  }

  function loadLineOnBoard(node) {
    app.openings.game.reset();
    app.lastMove = null;
    app.selectedSquare = null;
    app.legalTargets = [];

    for (const san of node.moves || []) {
      const applied = app.openings.game.move(san);
      if (!applied) break;
      app.lastMove = { from: applied.from, to: applied.to };
    }

    const label = node.fullName || node.title;
    activeTitleEl.textContent = `${label} — ${node.pgn || (node.moves || []).join(" ")}`;
    boardSectionEl.classList.remove("hidden");
    app.renderBoard();
    app.renderMoveBar();
  }

  function handleCardClick(node) {
    if (Array.isArray(node.children) && node.children.length > 0) {
      navStack.push(node);
      searchQuery = "";
      if (searchEl) searchEl.value = "";
      renderCards();
    } else {
      loadLineOnBoard(node);
    }
  }

  function renderCards() {
    if (!gridEl) return;
    gridEl.innerHTML = "";

    const q = searchQuery.trim().toLowerCase();
    let itemsToShow = [];

    if (q) {
      toolbarEl.classList.remove("hidden");
      breadcrumbEl.textContent = `Search results for "${searchQuery.trim()}"`;
      itemsToShow = collectMatchingNodes(OPENINGS_TREE, q);
    } else if (navStack.length > 0) {
      const currentParent = navStack[navStack.length - 1];
      toolbarEl.classList.remove("hidden");
      breadcrumbEl.textContent = navStack.map((n) => n.title).join(" › ");
      itemsToShow = currentParent.children || [];
    } else {
      toolbarEl.classList.add("hidden");
      breadcrumbEl.textContent = "";
      itemsToShow = OPENINGS_TREE;
    }

    if (!itemsToShow.length) {
      gridEl.innerHTML = `<p style="color:#aeb4bd;grid-column:1/-1;">No openings matched.</p>`;
      return;
    }

    for (const node of itemsToShow) {
      const card = document.createElement("div");
      card.className = "opening-card";

      const miniBoard = buildMiniBoard(node.moves || []);
      card.appendChild(miniBoard);

      if (node.subtitle) {
        const subEl = document.createElement("div");
        subEl.className = "opening-card-sub";
        subEl.textContent = node.subtitle;
        card.appendChild(subEl);
      }

      const titleEl = document.createElement("div");
      titleEl.className = "opening-card-title";
      titleEl.textContent = node.title;
      card.appendChild(titleEl);

      const mastered = getMasteredCount(node);
      const total = getTotalCount(node);
      const pct = total > 0 ? Math.min(100, Math.round((mastered / total) * 100)) : 0;

      const countEl = document.createElement("div");
      countEl.className = "opening-card-sub";
      countEl.textContent = `${mastered}/${total} mastered`;
      card.appendChild(countEl);

      const trackEl = document.createElement("div");
      trackEl.className = "opening-progress-track";
      const fillEl = document.createElement("div");
      fillEl.className = "opening-progress-fill";
      fillEl.style.width = `${pct}%`;
      trackEl.appendChild(fillEl);
      card.appendChild(trackEl);

      card.addEventListener("click", () => handleCardClick(node));
      gridEl.appendChild(card);
    }
  }

  app.openings = {
    game: new Chess(),

    enterOpeningsMode() {
      app.mode = "openings";
      navStack = [];
      searchQuery = "";
      if (searchEl) searchEl.value = "";
      boardSectionEl?.classList.add("hidden");
      renderCards();
    },

    goBack() {
      if (searchQuery.trim()) {
        searchQuery = "";
        if (searchEl) searchEl.value = "";
        renderCards();
        return;
      }
      if (navStack.length > 0) {
        navStack.pop();
        renderCards();
      }
    }
  };

  backBtnEl?.addEventListener("click", () => app.openings.goBack());
  searchEl?.addEventListener("input", (e) => {
    searchQuery = e.target.value || "";
    renderCards();
  });
  flipBtnEl?.addEventListener("click", () => {
    app.isFlipped = !app.isFlipped;
    app.renderBoard();
  });

  window.buttonOpenings = function () {
    if (window.location.pathname.includes("/openings/")) {
      app.openings.enterOpeningsMode();
    } else {
      window.location.href = `${app.rootPrefix}openings/index.html`;
    }
  };

  window.buttonChess = function () {
    window.location.href = `${app.rootPrefix}chess/index.html`;
  };

  window.buttonPuzzles = function () {
    window.location.href = `${app.rootPrefix}puzzles/index.html`;
  };

  window.buttonSettings = function () {};
  window.buttonResign = function () {};
  window.buttonDraw = function () {};
  window.buttonFlip = function () {
    app.isFlipped = !app.isFlipped;
    app.renderBoard();
  };
  window.openingsModeButtons = function () {};

  renderCards();
})(window.ChessApp);