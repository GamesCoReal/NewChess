(function () {
  "use strict";

  const MIN_ELO = 300;
  const MAX_ELO = 2599;
  const STEP = 100;
  const THRESHOLD_OFFSET = 50; // Switch to next bucket at xx50 (e.g., 350 -> 0400_0499, 450 -> 0500_0599, ...)
  const DB_DIR = "./elo_brackets/";
  
  let sqlPromise = null;
  let activeDb = null;
  let activeBucket = null; // { min, max, file }
  let activeDbPromise = null;

  function pad4(n) {
    return String(Math.max(0, Math.min(9999, Math.trunc(n)))).padStart(4, "0");
  }

  function buildRanges() {
    const ranges = [];
    for (let start = MIN_ELO; start <= MAX_ELO; start += STEP) {
      const min = start;
      const max = Math.min(MAX_ELO, start + STEP - 1);
      ranges.push({
        min,
        max,
        file: `puzzles_${pad4(min)}_${pad4(max)}.db`
      });
    }
    return ranges;
  }

  const RANGES = buildRanges();

  // At xx50 (e.g., 350, 450, 550... up to 2450), advance to the next 100-point file.
  // For example:
  // - 300..349 -> puzzles_0300_0399.db
  // - 350..449 -> puzzles_0400_0499.db
  // - 450..549 -> puzzles_0500_0599.db
  // - 2450..2599 -> puzzles_2500_2599.db
  function getBucketForRating(rating) {
    const r = Math.max(MIN_ELO, Math.min(MAX_ELO, Number(rating) || MIN_ELO));
    const shifted = Math.max(MIN_ELO, r + THRESHOLD_OFFSET);
    const bucketStart = Math.min(
      Math.floor((MAX_ELO - MIN_ELO) / STEP) * STEP + MIN_ELO,
      Math.floor((shifted - MIN_ELO) / STEP) * STEP + MIN_ELO
    );
    const match = RANGES.find((b) => b.min === bucketStart);
    return match || RANGES[0];
  }

  async function initSqlJsEngine() {
    if (sqlPromise) return sqlPromise;
    if (typeof window.initSqlJs !== "function") {
      throw new Error("sql.js (initSqlJs) is not loaded.");
    }
    sqlPromise = window.initSqlJs({
      locateFile: (file) => `../engines/sql/${file}`
    });
    return sqlPromise;
  }

  function closeActiveDb() {
    if (activeDb) {
      try {
        activeDb.close();
      } catch {}
      activeDb = null;
      activeBucket = null;
    }
  }

  async function loadSingleDb(bucket) {
    const SQL = await initSqlJsEngine();
    const url = `${DB_DIR}${bucket.file}`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${bucket.file} (HTTP ${resp.status})`);
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    closeActiveDb();
    activeDb = new SQL.Database(buf);
    activeBucket = bucket;
    return activeDb;
  }

  async function manageForRating(rating) {
    const targetBucket = getBucketForRating(rating);
    if (activeDb && activeBucket && activeBucket.file === targetBucket.file) {
      return activeDb;
    }
    if (!activeDbPromise) {
      activeDbPromise = loadSingleDb(targetBucket).finally(() => {
        activeDbPromise = null;
      });
    }
    const db = await activeDbPromise;
    if (activeBucket && activeBucket.file !== targetBucket.file) {
      return loadSingleDb(targetBucket);
    }
    return db;
  }

  function detectSchema(db) {
    const tablesRes = db.exec("SELECT name FROM sqlite_master WHERE type='table'");
    const tables = tablesRes?.[0]?.values?.flat() || [];
    const tableName = tables.includes("puzzles") ? "puzzles" : tables[0];
    if (!tableName) {
      throw new Error("No tables found in puzzle database.");
    }
    const colsRes = db.exec(`PRAGMA table_info(${tableName})`);
    const cols = new Set((colsRes?.[0]?.values || []).map((row) => String(row[1]).toLowerCase()));
    return { tableName, cols };
  }

  function parseSolution(raw) {
    if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
    if (typeof raw !== "string") return [];
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const arr = JSON.parse(trimmed);
        if (Array.isArray(arr)) return arr.filter(Boolean).map(String);
      } catch {}
    }
    return trimmed.split(/[\s,]+/).filter(Boolean);
  }

  function rowToPuzzle(cols, row, fallbackRating) {
    const obj = {};
    const colList = Array.from(cols);
    colList.forEach((c, idx) => {
      obj[c] = row[idx];
    });

    const fen = obj.fen || obj.board_fen || obj.position || "";
    const solRaw = obj.moves || obj.solution || obj.uci || obj.line || "";
    const rating = Number(obj.rating ?? obj.elo ?? fallbackRating) || fallbackRating;
    const id = obj.id ?? obj.puzzleid ?? obj.puzzle_id ?? `${fen}:${rating}`;

    return {
      id: String(id),
      fen: String(fen),
      solution: parseSolution(solRaw),
      rating,
      themes: obj.themes ? String(obj.themes).split(/[\s,]+/).filter(Boolean) : []
    };
  }

  async function getClosestPuzzle(rating, recentFens = []) {
    const targetElo = Math.max(MIN_ELO, Math.min(MAX_ELO, Number(rating) || MIN_ELO));
    const db = await manageForRating(targetElo);
    const { tableName, cols } = detectSchema(db);

    const ratingCol = cols.has("rating") ? "rating" : (cols.has("elo") ? "elo" : null);
    const fenCol = cols.has("fen") ? "fen" : (cols.has("board_fen") ? "board_fen" : null);
    if (!fenCol) {
      throw new Error(`Table '${tableName}' has no FEN column.`);
    }

    const recentSet = new Set(Array.isArray(recentFens) ? recentFens : []);
    const orderClause = ratingCol
      ? `ORDER BY ABS(CAST(${ratingCol} AS INTEGER) - ?) ASC, RANDOM() LIMIT 25`
      : `ORDER BY RANDOM() LIMIT 25`;
    const params = ratingCol ? [targetElo] : [];

    const stmt = db.prepare(`SELECT * FROM ${tableName} ${orderClause}`);
    stmt.bind(params);

    const candidates = [];
    while (stmt.step()) {
      const row = stmt.get();
      const pz = rowToPuzzle(cols, row, targetElo);
      if (pz.fen && pz.solution.length > 0) {
        candidates.push(pz);
      }
    }
    stmt.free();

    if (!candidates.length) return null;

    const fresh = candidates.filter((c) => !recentSet.has(c.fen));
    return fresh[0] || candidates[0];
  }

  window.PuzzleDB = {
    minElo: MIN_ELO,
    maxElo: MAX_ELO,
    ranges: RANGES,
    getBucketForRating,
    manageForRating,
    getClosestPuzzle,
    getRandomPuzzle: getClosestPuzzle,
    getActiveBucket: () => activeBucket
  };
})();