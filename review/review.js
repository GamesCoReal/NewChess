(function (app) {
  if (!app) return;

  // =========================================================================
  // REVIEW THRESHOLDS (percentage points of win-chance delta: after - before)
  // =========================================================================
  const REVIEW_THRESHOLDS = {
    blunderPct: -20,
    mistakePct: -10,
    missPct: -4,
    inaccuracyPct: -3,
    greatPct: 3,
    excellentPct: 8,
    brilliantPct: 12,
    lowProbMax: 0.05,
    bookMaxPly: 8,
    sfDepth: 12
  };

  const NEUTRAL_MOTIF_IDS = new Set([
    "stalemate",
    "insufficient_material"
  ]);

  const NEGATIVE_MOTIF_IDS = new Set([
    "hangs",
    "loses_castling",
    "bishop_pair_lost",
    "bad_bishop",
    "knight_on_rim",
    "iqp_self",
    "hanging_pawns_self",
    "color_complex_self",
    "doubled_pawns_self",
    "backward_pawn_self",
    "isolated_pawn",
    "trades_when_behind"
  ]);

  let maiaInitPromise = null;
  let maiaReady = false;
  let maiaDataDir = null;

  let sfWorker = null;
  let sfReady = false;
  let sfInitPromise = null;
  let sfUsingEvaluator = false;
  let sfQueue = Promise.resolve();

  let motifModulePromise = null;
  let motifAnalysisToken = 0;

  function getRootPrefix() {
    if (typeof app.rootPrefix === "string" && app.rootPrefix.length > 0) {
      return app.rootPrefix;
    }
    const path = window.location.pathname || "/";
    if (path.includes("/review/") || path.includes("/play/") || path.includes("/puzzle/") || path.includes("/openings/")) {
      return "../";
    }
    return "./";
  }

  // =========================================================================
  // MAIA INTEGRATION (engines/maia3/data/)
  // =========================================================================
  function getMaiaDataCandidates() {
    const root = getRootPrefix();
    const candidates = [
      `${root}engines/maia3/data/`,
      `./engines/maia3/data/`,
      `../engines/maia3/data/`,
      `/NewChess/engines/maia3/data/`,
      `${root}data/`
    ];
    return Array.from(new Set(candidates));
  }

  async function tryLoadMaiaFromDir(tensorRef, engineRef, dir) {
    const normalizedDir = dir.endsWith("/") ? dir : `${dir}/`;
    const testUrl = `${normalizedDir}all_moves_maia3.json`;
    const probe = await fetch(testUrl, { cache: "no-store" });
    if (!probe.ok) {
      throw new Error(`Missing Maia move table at ${testUrl} (${probe.status})`);
    }
    const contentType = (probe.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/html")) {
      throw new Error(`Received HTML instead of JSON from ${testUrl}`);
    }

    await tensorRef.initMoveTables(normalizedDir);
    if (typeof engineRef.load === "function") {
      try {
        await engineRef.load(normalizedDir);
      } catch {
        await engineRef.load();
      }
    }
    return normalizedDir;
  }

  async function ensureMaiaReady() {
    if (maiaReady && window.engine) return true;
    if (maiaInitPromise) return maiaInitPromise;

    maiaInitPromise = (async () => {
      try {
        const tensorRef =
          window.MaiaTensor || (typeof MaiaTensor !== "undefined" ? MaiaTensor : null);
        const engineRef = window.engine || null;

        if (!tensorRef || typeof tensorRef.initMoveTables !== "function") {
          return false;
        }
        if (!engineRef || typeof engineRef.evaluate !== "function") {
          return false;
        }

        const candidates = getMaiaDataCandidates();
        let lastErr = null;

        for (const dir of candidates) {
          try {
            maiaDataDir = await tryLoadMaiaFromDir(tensorRef, engineRef, dir);
            maiaReady = true;
            return true;
          } catch (err) {
            lastErr = err;
          }
        }

        throw lastErr || new Error("No valid Maia data directory found.");
      } catch (err) {
        console.warn("Maia initialization skipped/failed in review:", err);
        return false;
      } finally {
        maiaInitPromise = null;
      }
    })();

    return maiaInitPromise;
  }

  async function evaluateMaiaFen(fen) {
    const pos = new Chess(fen);
    if (pos.game_over()) {
      const mate = pos.in_checkmate();
      const whiteWinProb = mate ? (pos.turn() === "b" ? 1 : 0) : 0.5;
      const moverWinProb = pos.turn() === "w" ? whiteWinProb : 1 - whiteWinProb;
      return {
        whiteWinProb,
        moverWinProb,
        bestUci: null,
        policy: {}
      };
    }

    const ready = await ensureMaiaReady();
    if (!ready || !window.engine) {
      return {
        whiteWinProb: 0.5,
        moverWinProb: 0.5,
        bestUci: null,
        policy: {}
      };
    }

    const eloSelf = app.yourElo || 1000;
    const eloOppo = app.maiaElo || 1000;
    const res = await window.engine.evaluate(pos, eloSelf, eloOppo);
    const turnWinProb = typeof res?.value === "number" ? res.value : 0.5;
    const whiteWinProb = pos.turn() === "w" ? turnWinProb : 1 - turnWinProb;
    const policy = res?.policy && typeof res.policy === "object" ? res.policy : {};
    const bestUci = Object.keys(policy)[0] || null;

    return {
      whiteWinProb,
      moverWinProb: turnWinProb,
      bestUci,
      policy
    };
  }

  // =========================================================================
  // STOCKFISH 19 INTEGRATION (engines/stockfish19/)
  // =========================================================================
  function getStockfishBaseDirs() {
    const root = getRootPrefix();
    const originRoot = `${window.location.origin}/NewChess/`;
    return Array.from(
      new Set([
        originRoot + "engines/stockfish19/",
        `${root}engines/stockfish19/`,
        "../engines/stockfish19/",
        "./engines/stockfish19/"
      ])
    );
  }

  function loadEvaluatorScriptIfNeeded() {
    return new Promise(async (resolve) => {
      if (
        window.StockfishEvaluator ||
        window.stockfishEvaluator ||
        typeof window.evaluateStockfish === "function" ||
        typeof window.evaluateFen === "function"
      ) {
        resolve(true);
        return;
      }

      const dirs = getStockfishBaseDirs();
      for (const dir of dirs) {
        const srcUrl = `${dir}stockfish-evaluator.js`;
        try {
          const probe = await fetch(srcUrl, { cache: "no-store" });
          if (!probe.ok) continue;
          const ct = (probe.headers.get("content-type") || "").toLowerCase();
          if (ct.includes("text/html")) continue;

          const loaded = await new Promise((r) => {
            const script = document.createElement("script");
            script.src = srcUrl;
            script.onload = () => r(true);
            script.onerror = () => r(false);
            document.head.appendChild(script);
          });
          if (loaded) {
            resolve(true);
            return;
          }
        } catch {
          // Try next path
        }
      }

      resolve(false);
    });
  }

  function createEngineWorker(workerPath) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (worker) => {
        if (settled) return;
        settled = true;
        resolve(worker || null);
      };

      try {
        const w = new Worker(workerPath);
        const timeout = setTimeout(() => {
          try {
            w.terminate();
          } catch {}
          finish(null);
        }, 6000);

        w.onmessage = (e) => {
          const payload = e.data;
          const line =
            typeof payload === "string"
              ? payload
              : payload && typeof payload.line === "string"
              ? payload.line
              : "";
          if (line.includes("uciok") || line.includes("readyok")) {
            clearTimeout(timeout);
            try {
              w.postMessage("isready");
            } catch {}
            finish(w);
          }
        };

        w.onerror = () => {
          clearTimeout(timeout);
          try {
            w.terminate();
          } catch {}
          finish(null);
        };

        w.postMessage("uci");
      } catch {
        finish(null);
      }
    });
  }

  function ensureStockfishReady() {
    if (sfReady && (sfWorker || sfUsingEvaluator)) return Promise.resolve(true);
    if (sfInitPromise) return sfInitPromise;

    sfInitPromise = (async () => {
      await loadEvaluatorScriptIfNeeded();

      const evalObj = window.StockfishEvaluator || window.stockfishEvaluator || null;
      if (evalObj) {
        try {
          if (typeof evalObj.init === "function") await evalObj.init();
          else if (typeof evalObj.load === "function") await evalObj.load();

          if (
            typeof evalObj.evaluate === "function" ||
            typeof evalObj.analyze === "function" ||
            typeof evalObj.evaluateFen === "function"
          ) {
            sfUsingEvaluator = true;
            sfReady = true;
            sfInitPromise = null;
            return true;
          }
        } catch {
          // Fall through to direct Worker initialization
        }
      }

      const dirs = getStockfishBaseDirs();
      const workerNames = [
        "stockfish19-lite-single.js",
        "stockfish19.js"
      ];

      for (const dir of dirs) {
        for (const name of workerNames) {
          const workerPath = `${dir}${name}`;
          try {
            const probe = await fetch(workerPath, { cache: "no-store" });
            if (!probe.ok) continue;
            const ct = (probe.headers.get("content-type") || "").toLowerCase();
            if (ct.includes("text/html")) continue;

            const w = await createEngineWorker(workerPath);
            if (w) {
              sfWorker = w;
              sfUsingEvaluator = false;
              sfReady = true;
              sfInitPromise = null;
              return true;
            }
          } catch {
            // Try next candidate
          }
        }
      }

      sfInitPromise = null;
      return false;
    })();

    return sfInitPromise;
  }

  function formatSfScore(turn, cp, mate) {
    if (mate !== null && mate !== undefined) {
      const whiteMate = turn === "w" ? mate : -mate;
      const whiteWinPct = whiteMate > 0 ? 100 : 0;
      const label = whiteMate > 0 ? `M${whiteMate}` : `-M${Math.abs(whiteMate)}`;
      return { whiteWinPct, label };
    }
    const safeCp = typeof cp === "number" ? cp : 0;
    const whiteCp = turn === "w" ? safeCp : -safeCp;
    const whiteWinPct = 100 / (1 + Math.exp(-0.00368208 * whiteCp));
    const pawns = (whiteCp / 100).toFixed(1);
    const label = whiteCp > 0 ? `+${pawns}` : `${pawns}`;
    return { whiteWinPct, label };
  }

  function normalizeEvaluatorResult(turn, raw) {
    if (!raw || typeof raw !== "object") return null;
    const bestMove = raw.bestMove || raw.bestmove || raw.move || raw.pv?.[0] || null;
    const mate = typeof raw.mate === "number" ? raw.mate : null;

    if (typeof raw.whiteWinPct === "number") {
      const label =
        raw.label ||
        formatSfScore(
          "w",
          typeof raw.whiteCp === "number" ? raw.whiteCp : 0,
          mate
        ).label;
      return { whiteWinPct: raw.whiteWinPct, label, bestMove };
    }

    const cp =
      typeof raw.cp === "number"
        ? raw.cp
        : typeof raw.score === "number"
        ? raw.score
        : typeof raw.eval === "number"
        ? Math.round(raw.eval * 100)
        : 0;
    const formatted = formatSfScore(turn, cp, mate);
    return { ...formatted, bestMove };
  }

  function evaluateStockfishFen(fen, depth = REVIEW_THRESHOLDS.sfDepth) {
    const task = sfQueue.then(
      () =>
        new Promise(async (resolve) => {
          const ok = await ensureStockfishReady();
          if (!ok) {
            resolve(null);
            return;
          }

          const pos = new Chess(fen);
          if (pos.game_over()) {
            if (pos.in_checkmate()) {
              const whiteWins = pos.turn() === "b";
              resolve({
                whiteWinPct: whiteWins ? 100 : 0,
                label: whiteWins ? "M0" : "-M0",
                bestMove: null
              });
            } else {
              resolve({ whiteWinPct: 50, label: "0.0", bestMove: null });
            }
            return;
          }

          const turn = pos.turn();
          const evalObj = window.StockfishEvaluator || window.stockfishEvaluator || null;

          if (sfUsingEvaluator && evalObj) {
            try {
              const raw =
                typeof evalObj.evaluate === "function"
                  ? await evalObj.evaluate(fen, depth)
                  : typeof evalObj.analyze === "function"
                  ? await evalObj.analyze(fen, depth)
                  : typeof evalObj.evaluateFen === "function"
                  ? await evalObj.evaluateFen(fen, depth)
                  : null;

              const normalized = normalizeEvaluatorResult(turn, raw);
              if (normalized) {
                resolve(normalized);
                return;
              }
            } catch {
              // Fall through to worker if evaluator call errors
            }
          }

          if (!sfWorker) {
            resolve(null);
            return;
          }

          let latestCp = 0;
          let latestMate = null;
          let finished = false;

          const done = (result) => {
            if (finished) return;
            finished = true;
            clearTimeout(searchTimeout);
            sfWorker.removeEventListener("message", onMsg);
            resolve(result);
          };

          const searchTimeout = setTimeout(() => {
            const formatted = formatSfScore(turn, latestCp, latestMate);
            done({ ...formatted, bestMove: null });
          }, 8000);

          const onMsg = (e) => {
            const payload = e.data;
            const line =
              typeof payload === "string"
                ? payload
                : payload && typeof payload.line === "string"
                ? payload.line
                : "";
            const mateMatch = line.match(/score mate (-?\d+)/);
            const cpMatch = line.match(/score cp (-?\d+)/);

            if (mateMatch) {
              latestMate = parseInt(mateMatch[1], 10);
              latestCp = null;
            } else if (cpMatch) {
              latestCp = parseInt(cpMatch[1], 10);
              latestMate = null;
            }

            if (line.startsWith("bestmove")) {
              const bestMatch = line.match(/^bestmove\s+([a-h][1-8][a-h][1-8][qrbn]?)/);
              const bestMove = bestMatch ? bestMatch[1] : null;
              const formatted = formatSfScore(turn, latestCp, latestMate);
              done({ ...formatted, bestMove });
            }
          };

          sfWorker.addEventListener("message", onMsg);
          sfWorker.postMessage("ucinewgame");
          sfWorker.postMessage(`position fen ${fen}`);
          sfWorker.postMessage(`go depth ${depth}`);
        })
    );

    sfQueue = task.catch(() => {});
    return task;
  }

  // =========================================================================
  // MOTIF DETECTOR INTEGRATION (engines/motifs/motif-detector.mjs)
  // =========================================================================
  function loadMotifModule() {
    if (!motifModulePromise) {
      const root = getRootPrefix();
      motifModulePromise = import(`${root}engines/motifs/motif-detector.mjs?v=1`).catch((err) => {
        motifModulePromise = null;
        throw err;
      });
    }
    return motifModulePromise;
  }

  async function detectMoveMotifs(fen, uci) {
    if (!fen || !uci) return [];
    try {
      const mod = await loadMotifModule();
      if (typeof mod.analyzeMove === "function") {
        const res = await mod.analyzeMove(fen, uci);
        if (res && !res.error && Array.isArray(res.motifs)) {
          return res.motifs;
        }
      }
      return [];
    } catch (err) {
      console.warn("Motif detection skipped/failed:", err);
      return [];
    }
  }

  function renderMotifPanel(motifs, statusText = "") {
    const panel = document.getElementById("review-insights-panel");
    if (!panel) return;

    const prosLine = document.createElement("div");
    prosLine.className = "review-insight-pro";
    const consLine = document.createElement("div");
    consLine.className = "review-insight-con";

    if (statusText) {
      prosLine.textContent = `Pros: ${statusText}`;
      consLine.textContent = `Cons: ${statusText}`;
    } else if (Array.isArray(motifs) && motifs.length > 0) {
      const pros = [];
      const cons = [];
      for (const motif of motifs) {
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

    panel.replaceChildren(prosLine, consLine);
    panel.classList.remove("hidden");
  }

  // =========================================================================
  // EVAL BAR, ARROWS (RED = STOCKFISH, BLUE = MAIA) & RATING BADGE
  // =========================================================================
  function updateEvalBarsDisplay(maiaWhiteWinProb, sfInfo) {
    const playerIsBottom = app.isFlipped ? app.playerColor === "b" : app.playerColor === "w";
    const bottomSideIsWhite = playerIsBottom;

    const maiaFill = document.getElementById("maia-eval-fill");
    const maiaScore = document.getElementById("maia-eval-score");
    if (maiaFill && maiaScore && typeof maiaWhiteWinProb === "number") {
      const whitePct = Math.max(0, Math.min(100, maiaWhiteWinProb * 100));
      const fillPct = bottomSideIsWhite ? whitePct : 100 - whitePct;
      maiaFill.style.height = `${fillPct.toFixed(1)}%`;
      maiaScore.textContent = `${Math.round(whitePct)}%`;
    }

    const sfFill = document.getElementById("sf-eval-fill");
    const sfScore = document.getElementById("sf-eval-score");
    if (sfFill && sfScore && sfInfo) {
      const fillPct = bottomSideIsWhite ? sfInfo.whiteWinPct : 100 - sfInfo.whiteWinPct;
      sfFill.style.height = `${Math.max(0, Math.min(100, fillPct)).toFixed(1)}%`;
      sfScore.textContent = sfInfo.label;
    }

    const replayBar = document.getElementById("replay-eval-bar");
    const replayScore = document.getElementById("replay-eval-score");
    if (replayBar && sfInfo) {
      const whitePct = Math.round(Math.max(0, Math.min(100, sfInfo.whiteWinPct)));
      const whiteEl = replayBar.querySelector(".eval-bar-white");
      const blackEl = replayBar.querySelector(".eval-bar-black");
      if (whiteEl) whiteEl.style.flexBasis = `${whitePct}%`;
      if (blackEl) blackEl.style.flexBasis = `${100 - whitePct}%`;
      if (replayScore) replayScore.textContent = sfInfo.label;
    }
  }

  function renderRatingBadge(square, ratingKey) {
    app.activeRating = square && ratingKey ? { square, key: ratingKey } : null;

    const rowSlot = document.getElementById("review-move-rating");
    if (rowSlot) {
      rowSlot.innerHTML = "";
      if (ratingKey) {
        const img = document.createElement("img");
        img.src = `${app.RATING_PATH}/${app.getRatingFilename(ratingKey)}`;
        img.alt = ratingKey;
        rowSlot.appendChild(img);
      }
    }
  }

  function injectArrowStylesIfNeeded() {
    if (document.getElementById("newchess-review-arrow-style")) return;
    const style = document.createElement("style");
    style.id = "newchess-review-arrow-style";
    style.textContent = `
      .best-move-arrow.sf-arrow {
        stroke: #e53935;
        fill: #e53935;
        opacity: 0.9;
      }
      .best-move-arrow.maia-arrow {
        stroke: #1e88e5;
        fill: #1e88e5;
        opacity: 0.88;
      }
    `;
    document.head.appendChild(style);
  }

  function clearBoardArrows() {
    const boardEl = document.getElementById("board");
    if (!boardEl) return;
    boardEl.querySelectorAll(".newchess-dual-arrows-svg").forEach((el) => el.remove());
  }

  function applyBestMoveArrows(maiaUci, sfUci) {
    injectArrowStylesIfNeeded();
    // Keep app.bestMoveArrows cleared so app.renderBoard() does not render duplicate arrows
    app.bestMoveArrows = {
      maia: null,
      stockfish: null
    };

    const boardEl = document.getElementById("board");
    if (!boardEl) return;

    clearBoardArrows();

    const arrowsToDraw = [];
    const normMaia = typeof maiaUci === "string" && maiaUci.length >= 4 ? maiaUci.slice(0, 4) : null;
    const normSf = typeof sfUci === "string" && sfUci.length >= 4 ? sfUci.slice(0, 4) : null;

    if (normSf) {
      arrowsToDraw.push({
        from: normSf.slice(0, 2),
        to: normSf.slice(2, 4),
        color: "#e53935",
        id: "sf-arrow-head",
        offset: 0
      });
    }
    if (normMaia) {
      const sameMove = normSf && normMaia === normSf;
      arrowsToDraw.push({
        from: normMaia.slice(0, 2),
        to: normMaia.slice(2, 4),
        color: "#1e88e5",
        id: "maia-arrow-head",
        offset: sameMove ? 1.5 : 0
      });
    }

    if (!arrowsToDraw.length) return;

    const toCenter = (sq) => {
      const file = sq.charCodeAt(0) - 97;
      const rank = parseInt(sq[1], 10);
      const col = app.isFlipped ? 7 - file : file;
      const row = app.isFlipped ? rank - 1 : 8 - rank;
      return {
        x: (col + 0.5) * 12.5,
        y: (row + 0.5) * 12.5
      };
    };

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "newchess-dual-arrows-svg");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.style.position = "absolute";
    svg.style.inset = "0";
    svg.style.width = "100%";
    svg.style.height = "100%";
    svg.style.pointerEvents = "none";
    svg.style.zIndex = "6";

    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    for (const arrow of arrowsToDraw) {
      const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
      marker.setAttribute("id", arrow.id);
      marker.setAttribute("markerWidth", "5");
      marker.setAttribute("markerHeight", "5");
      marker.setAttribute("refX", "3.6");
      marker.setAttribute("refY", "2.5");
      marker.setAttribute("orient", "auto");
      const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      poly.setAttribute("points", "0 0, 5 2.5, 0 5");
      poly.setAttribute("fill", arrow.color);
      marker.appendChild(poly);
      defs.appendChild(marker);
    }
    svg.appendChild(defs);

    for (const arrow of arrowsToDraw) {
      const p1 = toCenter(arrow.from);
      const p2 = toCenter(arrow.to);
      const dx = arrow.offset || 0;
      const dy = arrow.offset || 0;

      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("x1", String(p1.x + dx));
      line.setAttribute("y1", String(p1.y + dy));
      line.setAttribute("x2", String(p2.x + dx));
      line.setAttribute("y2", String(p2.y + dy));
      line.setAttribute("stroke", arrow.color);
      line.setAttribute("stroke-width", "1.6");
      line.setAttribute("stroke-linecap", "round");
      line.setAttribute("opacity", "0.9");
      line.setAttribute("marker-end", `url(#${arrow.id})`);
      svg.appendChild(line);
    }

    boardEl.appendChild(svg);
  }

  function sqToBoardPercent(sq) {
    const file = sq.charCodeAt(0) - 97;
    const rank = parseInt(sq[1], 10);
    const col = app.isFlipped ? 7 - file : file;
    const row = app.isFlipped ? rank - 1 : 8 - rank;
    return {
      leftPct: col * 12.5,
      topPct: row * 12.5
    };
  }

  function animatePieceGlide(fromSq, toSq, durationMs = 190) {
    return new Promise((resolve) => {
      if (!fromSq || !toSq || fromSq === toSq) {
        resolve();
        return;
      }
      const boardEl = document.getElementById("board");
      if (!boardEl) {
        resolve();
        return;
      }

      const boardRect = boardEl.getBoundingClientRect();
      if (!boardRect.width || !boardRect.height) {
        resolve();
        return;
      }

      const toEl = boardEl.querySelector(`[data-square="${toSq}"]`);
      const pieceSource =
        (toEl && (toEl.querySelector("img, svg, .piece, span") || toEl)) || null;

      let ghost = null;
      if (pieceSource) {
        if (pieceSource.tagName === "IMG" || pieceSource.tagName === "SVG") {
          ghost = pieceSource.cloneNode(true);
        } else {
          const innerImg = pieceSource.querySelector("img, svg");
          ghost = innerImg ? innerImg.cloneNode(true) : null;
        }
      }

      if (!ghost) {
        resolve();
        return;
      }

      const startPos = sqToBoardPercent(fromSq);
      const endPos = sqToBoardPercent(toSq);
      const sqSizePx = boardRect.width / 8;

      ghost.classList.add("newchess-glide-piece");
      ghost.style.position = "absolute";
      ghost.style.left = `${startPos.leftPct}%`;
      ghost.style.top = `${startPos.topPct}%`;
      ghost.style.width = `${sqSizePx}px`;
      ghost.style.height = `${sqSizePx}px`;
      ghost.style.pointerEvents = "none";
      ghost.style.zIndex = "20";
      ghost.style.transition = `left ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), top ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      ghost.style.willChange = "left, top";

      const origVisibility = pieceSource.style.visibility;
      pieceSource.style.visibility = "hidden";
      boardEl.appendChild(ghost);

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          ghost.style.left = `${endPos.leftPct}%`;
          ghost.style.top = `${endPos.topPct}%`;
        });
      });

      setTimeout(() => {
        pieceSource.style.visibility = origVisibility || "";
        ghost.remove();
        resolve();
      }, durationMs + 30);
    });
  }

  async function refreshBoardAnalysisForFen(fen, moveForMotifs = null) {
    const token = ++motifAnalysisToken;
    const maiaRes = await evaluateMaiaFen(fen);
    const sfInfo = await evaluateStockfishFen(fen, REVIEW_THRESHOLDS.sfDepth);

    updateEvalBarsDisplay(maiaRes.whiteWinProb, sfInfo);
    applyBestMoveArrows(maiaRes.bestUci, sfInfo?.bestMove || null);

    if (moveForMotifs && moveForMotifs.preFen && moveForMotifs.uci) {
      renderMotifPanel(null, "Analyzing...");
      const motifs = await detectMoveMotifs(moveForMotifs.preFen, moveForMotifs.uci);
      if (token === motifAnalysisToken) {
        renderMotifPanel(motifs, "");
      }
    } else if (token === motifAnalysisToken) {
      renderMotifPanel([], "");
    }
  }

  function updateReviewFraction() {
    const fracEl = document.getElementById("review-fraction");
    if (!fracEl) return;
    const total = app.review?.moves?.length || 0;
    const current = app.review?.index || 0;
    fracEl.textContent = `${current} / ${total}`;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // =========================================================================
  // SIMPLIFIED REVIEW MOVE CLASSIFICATION
  // =========================================================================
  function classifyReviewMove({
    deltaPct,
    moveUci,
    sfBestMove,
    maiaBestMove,
    moveProbability,
    moveNumber,
    wasMate
  }) {
    const isBook =
      typeof moveNumber === "number" &&
      moveNumber <= REVIEW_THRESHOLDS.bookMaxPly &&
      deltaPct > REVIEW_THRESHOLDS.mistakePct;

    if (isBook) return "book";
    if (wasMate) return "best";

    const lowProb = typeof moveProbability === "number" && moveProbability < REVIEW_THRESHOLDS.lowProbMax;

    if (lowProb && deltaPct >= REVIEW_THRESHOLDS.brilliantPct) return "brilliant";
    if (sfBestMove && moveUci === sfBestMove) return "best";
    if (maiaBestMove && moveUci === maiaBestMove && deltaPct >= 0) return "best";

    if (deltaPct <= REVIEW_THRESHOLDS.blunderPct) return "blunder";
    if (deltaPct <= REVIEW_THRESHOLDS.mistakePct) return "mistake";
    if (lowProb && deltaPct <= REVIEW_THRESHOLDS.missPct) return "miss";
    if (deltaPct <= REVIEW_THRESHOLDS.inaccuracyPct) return "inaccuracy";

    if (deltaPct >= REVIEW_THRESHOLDS.excellentPct) return "excellent";
    if (deltaPct >= REVIEW_THRESHOLDS.greatPct) return "great";
    return "good";
  }

  async function evaluateMoveWithStockfish(preFen, postFen, moveObj, moveNumber, showVisuals = true) {
    const moverColor = moveObj.color;
    const uci = moveObj.from + moveObj.to + (moveObj.promotion || "");

    const [preMaia, preSf, postSf] = await Promise.all([
      evaluateMaiaFen(preFen),
      evaluateStockfishFen(preFen, REVIEW_THRESHOLDS.sfDepth),
      evaluateStockfishFen(postFen, REVIEW_THRESHOLDS.sfDepth)
    ]);

    const preMoverWinPct =
      preSf && typeof preSf.whiteWinPct === "number"
        ? (moverColor === "w" ? preSf.whiteWinPct : 100 - preSf.whiteWinPct)
        : preMaia.moverWinProb * 100;

    const postChess = new Chess(postFen);
    const wasMate = postChess.in_checkmate();

    const postMoverWinPct = wasMate
      ? 100
      : postSf && typeof postSf.whiteWinPct === "number"
      ? (moverColor === "w" ? postSf.whiteWinPct : 100 - postSf.whiteWinPct)
      : (1 - preMaia.moverWinProb) * 100;

    const deltaPct = postMoverWinPct - preMoverWinPct;
    const moveProbability =
      preMaia.policy && typeof preMaia.policy[uci] === "number"
        ? preMaia.policy[uci]
        : 0;

    const ratingLabel = classifyReviewMove({
      deltaPct,
      moveUci: uci,
      sfBestMove: preSf?.bestMove || null,
      maiaBestMove: preMaia.bestUci || null,
      moveProbability,
      moveNumber,
      wasMate
    });

    const motifs = await detectMoveMotifs(preFen, uci);

    if (showVisuals) {
      renderRatingBadge(moveObj.to, ratingLabel);
      await refreshBoardAnalysisForFen(postFen, { preFen, uci });
    }

    return {
      ratingLabel,
      badgeKey: ratingLabel,
      deltaPct,
      motifs
    };
  }

  function createEmptyStats() {
    return {
      B: 0,
      M: 0,
      X: 0,
      totalDeltaPct: 0,
      moveCount: 0
    };
  }

  function recordSideStat(stats, evalInfo) {
    stats.moveCount += 1;
    stats.totalDeltaPct += evalInfo.deltaPct;

    if (evalInfo.ratingLabel === "book") stats.B += 1;
    if (evalInfo.ratingLabel === "miss" || evalInfo.ratingLabel === "mistake") stats.M += 1;
    if (evalInfo.ratingLabel === "blunder") stats.X += 1;
  }

  app.review = {
    game: null,
    moves: [],
    moveFens: [],
    moveBadges: [],
    moveMotifs: [],
    index: 0,
    preparing: false,
    showBoard: true,
    stats: {
      you: createEmptyStats(),
      maia: createEmptyStats()
    },

    async prepareReview(pgn, moveIntervalMs = 0, show = true) {
      if (!pgn || typeof pgn !== "string" || this.preparing) return;
      this.preparing = true;
      this.showBoard = Boolean(show);
      this.stats = {
        you: createEmptyStats(),
        maia: createEmptyStats()
      };

      const prevMode = app.mode;

      try {
        await Promise.all([ensureMaiaReady(), ensureStockfishReady()]);

        const parser = new Chess();
        const loaded =
          typeof parser.load_pgn === "function"
            ? parser.load_pgn(pgn)
            : parser.loadPgn(pgn);

        if (!loaded) {
          throw new Error("Could not parse PGN for review.");
        }

        const parsedMoves = parser.history({ verbose: true });
        const sweepGame = new Chess();
        const validatedMoves = [];
        const preMoveFens = [];
        const computedBadges = [];
        const computedMotifs = [];

        if (this.showBoard) {
          app.mode = "review";
          this.game = sweepGame;
          this.moves = [];
          this.moveFens = [];
          this.moveBadges = [];
          this.moveMotifs = [];
          this.index = 0;
          app.selectedSquare = null;
          app.legalTargets = [];
          app.lastMove = null;
          app.bestMoveArrows = { maia: null, stockfish: null };
          renderRatingBadge(null, null);
          renderMotifPanel([], "");

          updateReviewFraction();
          app.renderBoard();
          app.renderMoveBar();
        }

        for (let i = 0; i < parsedMoves.length; i++) {
          const mv = parsedMoves[i];
          const fenBefore = sweepGame.fen();
          const applied = sweepGame.move({
            from: mv.from,
            to: mv.to,
            promotion: mv.promotion || "q"
          });

          if (!applied) {
            throw new Error(`Illegal move encountered while preparing review: ${mv.san || mv.from + mv.to}`);
          }

          const fenAfter = sweepGame.fen();
          validatedMoves.push(applied);
          preMoveFens.push(fenBefore);

          const evalInfo = await evaluateMoveWithStockfish(
            fenBefore,
            fenAfter,
            applied,
            i + 1,
            this.showBoard
          );
          computedBadges.push(evalInfo.badgeKey);
          computedMotifs.push(evalInfo.motifs);

          if (applied.color === app.playerColor) {
            recordSideStat(this.stats.you, evalInfo);
          } else {
            recordSideStat(this.stats.maia, evalInfo);
          }

          if (this.showBoard) {
            this.moves = validatedMoves.slice();
            this.moveFens = preMoveFens.slice();
            this.moveBadges = computedBadges.slice();
            this.moveMotifs = computedMotifs.slice();
            this.index = validatedMoves.length;
            app.lastMove = { from: applied.from, to: applied.to };
            updateReviewFraction();
            app.renderBoard();
            app.renderMoveBar();
            await animatePieceGlide(applied.from, applied.to, 150);

            if (moveIntervalMs > 0) {
              await sleep(moveIntervalMs);
            }
          }
        }

        while (sweepGame.history().length > 0) {
          sweepGame.undo();

          if (this.showBoard) {
            this.index = sweepGame.history().length;
            const prevMove = this.index > 0 ? validatedMoves[this.index - 1] : null;
            const prevBadge = this.index > 0 ? computedBadges[this.index - 1] : null;
            const prevMotifs = this.index > 0 ? computedMotifs[this.index - 1] : [];
            app.lastMove = prevMove ? { from: prevMove.from, to: prevMove.to } : null;
            renderRatingBadge(prevMove?.to || null, prevBadge);
            renderMotifPanel(prevMotifs, "");
            updateReviewFraction();
            app.renderBoard();
            app.renderMoveBar();
            if (prevMove) {
              await animatePieceGlide(prevMove.to, prevMove.from, 150);
            }

            if (moveIntervalMs > 0) {
              await sleep(moveIntervalMs);
            }
          }
        }

        if (this.showBoard) {
          sweepGame.reset();
          this.game = sweepGame;
          this.moves = validatedMoves;
          this.moveFens = preMoveFens;
          this.moveBadges = computedBadges;
          this.moveMotifs = computedMotifs;
          this.index = 0;
          app.lastMove = null;
          renderRatingBadge(null, null);
          renderMotifPanel([], "");
          updateReviewFraction();
          app.renderBoard();
          app.renderMoveBar();
          await refreshBoardAnalysisForFen(sweepGame.fen(), null);
        } else {
          app.mode = prevMode;
        }

        return this.stats;
      } catch (err) {
        console.error("prepareReview failed:", err);
        if (!this.showBoard) {
          app.mode = prevMode;
        }
        return this.stats;
      } finally {
        this.preparing = false;
      }
    },

    async stepBackward() {
      if (!this.game || this.preparing || this.index <= 0) return;
      this.game.undo();
      this.index--;

      const prevMove = this.index > 0 ? this.moves[this.index - 1] : null;
      const prevBadge = this.index > 0 ? this.moveBadges[this.index - 1] : null;
      const prevMotifs = this.index > 0 ? this.moveMotifs[this.index - 1] : [];
      app.lastMove = prevMove ? { from: prevMove.from, to: prevMove.to } : null;
      renderRatingBadge(prevMove?.to || null, prevBadge);
      renderMotifPanel(prevMotifs, "");

      updateReviewFraction();
      app.renderBoard();
      app.renderMoveBar();
      if (prevMove) {
        await animatePieceGlide(prevMove.to, prevMove.from, 180);
      }
      await refreshBoardAnalysisForFen(this.game.fen(), null);
    },

    async stepForward() {
      if (!this.game || this.preparing || this.index >= this.moves.length) return;

      const moveNumber = this.index + 1;
      const preFen = this.moveFens[this.index] || this.game.fen();
      const moveObj = this.moves[this.index];
      const applied = this.game.move(moveObj);
      if (!applied) return;

      const postFen = this.game.fen();
      const uci = applied.from + applied.to + (applied.promotion || "");
      this.index++;
      app.lastMove = { from: applied.from, to: applied.to };

      const cachedBadge = this.moveBadges[this.index - 1];
      if (cachedBadge) {
        renderRatingBadge(applied.to, cachedBadge);
      }

      updateReviewFraction();
      app.renderBoard();
      app.renderMoveBar();
      await animatePieceGlide(applied.from, applied.to, 180);

      const evalInfo = await evaluateMoveWithStockfish(preFen, postFen, applied, moveNumber, true);
      this.moveBadges[this.index - 1] = evalInfo.badgeKey;
      this.moveMotifs[this.index - 1] = evalInfo.motifs;
      renderMotifPanel(evalInfo.motifs, "");
      app.renderBoard();

      if (applied.color === app.playerColor) {
        recordSideStat(this.stats.you, evalInfo);
      } else {
        recordSideStat(this.stats.maia, evalInfo);
      }
    }
  };

  window.buttonChess = function () {
    window.location.href = `${getRootPrefix()}play/`;
  };
  window.buttonPuzzles = function () {
    window.location.href = `${getRootPrefix()}puzzle/`;
  };
  window.buttonOpenings = function () {
    window.location.href = `${getRootPrefix()}openings/`;
  };
  window.buttonSettings = function () {};

  if (app.mode === "review") {
    document.getElementById("review-back-btn")?.addEventListener("click", () => {
      app.review.stepBackward();
    });
    document.getElementById("review-forward-btn")?.addEventListener("click", () => {
      app.review.stepForward();
    });
    document.getElementById("review-flip-btn")?.addEventListener("click", async () => {
      app.isFlipped = !app.isFlipped;
      app.renderBoard();
      const activeFen = app.review.game ? app.review.game.fen() : app.game.fen();
      const currentMove = app.review.index > 0 ? app.review.moves[app.review.index - 1] : null;
      const currentPreFen = app.review.index > 0 ? app.review.moveFens[app.review.index - 1] : null;
      const motifArg =
        currentMove && currentPreFen
          ? {
              preFen: currentPreFen,
              uci: currentMove.from + currentMove.to + (currentMove.promotion || "")
            }
          : null;
      await refreshBoardAnalysisForFen(activeFen, motifArg);
    });

    app.renderBoard();
    app.renderMoveBar();
    ensureMaiaReady().catch(() => {});
    ensureStockfishReady().catch(() => {});

    try {
      const handoffRaw = localStorage.getItem(app.REVIEW_HANDOFF_KEY);
      if (handoffRaw) {
        const handoff = JSON.parse(handoffRaw);
        if (handoff?.pgn) {
          app.review.prepareReview(handoff.pgn, 0, true);
        }
      }
    } catch (err) {
      console.warn("Could not load review handoff:", err);
    }
  }
})(window.ChessApp);
