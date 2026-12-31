// 저장소 추상화 계층 (현재: localStorage + BroadcastChannel 실시간 탭 동기화)
// 추후 Supabase나 Google Apps Script를 붙일 때 이 파일의 read/write 함수만 교체하면 됩니다.
(function () {
  const STORAGE_KEY = "classquest_eng_v1";
  const CHANNEL_NAME = "classquest_eng_sync_v1";
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL_NAME) : null;
  const listeners = new Set();

  const DEFAULT_GAME_SETTINGS = {
    gameMode: "treasure",
    spicy: true,
    durationSec: 120,
    wrongPenalty: "20G",
    stealPct: 0.15,
    shuffle: true,
  };

  function normalizeGameSettings(gs) {
    const src = gs && typeof gs === "object" ? gs : {};
    return {
      gameMode: src.gameMode === "classic" ? "classic" : "treasure",
      spicy: typeof src.spicy === "boolean" ? src.spicy : DEFAULT_GAME_SETTINGS.spicy,
      durationSec: [120, 180, 300].includes(Number(src.durationSec))
        ? Number(src.durationSec)
        : DEFAULT_GAME_SETTINGS.durationSec,
      wrongPenalty: ["none", "20G", "10%", "20%"].includes(src.wrongPenalty)
        ? src.wrongPenalty
        : DEFAULT_GAME_SETTINGS.wrongPenalty,
      stealPct: [0.1, 0.15, 0.2].includes(Number(src.stealPct))
        ? Number(src.stealPct)
        : DEFAULT_GAME_SETTINGS.stealPct,
      shuffle: typeof src.shuffle === "boolean" ? src.shuffle : DEFAULT_GAME_SETTINGS.shuffle,
    };
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function getEmptySeed() {
    if (window.SEED_DATA) return clone(window.SEED_DATA);
    return {
      gameSettings: clone(DEFAULT_GAME_SETTINGS),
      classes: ["3-1", "3-2"],
      teams: ["1모둠", "2모둠", "3모둠", "4모둠"],
      roster: [],
      units: [],
      submissions: [],
      manualAssignments: {},
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.units) && Array.isArray(parsed.submissions)) {
          parsed.gameSettings = normalizeGameSettings(parsed.gameSettings);
          if (!Array.isArray(parsed.classes) || !parsed.classes.length) parsed.classes = ["3-1", "3-2"];
          if (!Array.isArray(parsed.teams) || !parsed.teams.length) parsed.teams = ["1모둠", "2모둠", "3모둠", "4모둠"];
          if (!Array.isArray(parsed.roster)) parsed.roster = [];
          if (!parsed.manualAssignments || typeof parsed.manualAssignments !== "object") parsed.manualAssignments = {};
          return parsed;
        }
      }
    } catch (e) {
      console.warn("저장 데이터 불러오기 실패, 기본 데이터를 사용합니다.", e);
    }
    const seed = getEmptySeed();
    seed.gameSettings = normalizeGameSettings(seed.gameSettings);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(seed));
    return seed;
  }

  function saveState(state, broadcast = true) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (broadcast && channel) {
      channel.postMessage({ type: "STATE_UPDATED", at: Date.now() });
    }
  }

  function onSync(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
  }

  if (channel) {
    channel.addEventListener("message", (ev) => {
      if (ev.data && ev.data.type === "STATE_UPDATED") {
        listeners.forEach((fn) => fn());
      }
    });
  }

  window.addEventListener("storage", (ev) => {
    if (ev.key === STORAGE_KEY) {
      listeners.forEach((fn) => fn());
    }
  });

  function formatTime(sec) {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m === 0) return `${rem}초`;
    return `${m}분 ${String(rem).padStart(2, "0")}초`;
  }

  function formatClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function getAccuracy(sub) {
    if (!sub.totalCount) return 0;
    return Math.round((sub.correctCount / sub.totalCount) * 100);
  }

  // 종합 점수(선택 모드): 정확도 100점 만점 + 풀이 시간 보너스(빠를수록 높음, 최대 20점)
  function getCompositeScore(sub) {
    const accuracy = sub.totalCount ? (sub.correctCount / sub.totalCount) * 100 : 0;
    const targetSec = (sub.totalCount || 5) * 20; // 문항당 20초 기준
    const speedFactor = Math.max(0, Math.min(1, 1 - sub.elapsedSec / (targetSec * 1.5)));
    return Math.round((accuracy + speedFactor * 20 * (accuracy / 100)) * 10) / 10;
  }

  // 학생별 최고 기록만 남기기 (중복 응시 시 가장 좋은 기록으로 순위 산정)
  function sortSubmissions(list, sortMode) {
    return [...list].sort((a, b) => {
      if (sortMode === "gold") {
        const gDiff = (b.gold || 0) - (a.gold || 0);
        if (gDiff !== 0) return gDiff;
      }
      if (sortMode === "composite") {
        const diff = getCompositeScore(b) - getCompositeScore(a);
        if (Math.abs(diff) > 0.01) return diff;
      }
      const accDiff = getAccuracy(b) - getAccuracy(a);
      if (accDiff !== 0) return accDiff;
      const correctDiff = b.correctCount - a.correctCount;
      if (correctDiff !== 0) return correctDiff;
      if (a.elapsedSec !== b.elapsedSec) return a.elapsedSec - b.elapsedSec;
      return new Date(a.submittedAt) - new Date(b.submittedAt);
    });
  }

  function getBestSubmissions(submissions, sortMode) {
    const map = new Map();
    const sorted = sortSubmissions(submissions, sortMode);
    sorted.forEach((sub) => {
      const key = `${sub.unitId}|${sub.className}|${sub.studentName.trim()}`;
      if (!map.has(key)) map.set(key, sub);
    });
    return sortSubmissions(Array.from(map.values()), sortMode);
  }

  function exportCsv(filename, rows) {
    const escape = (v) => {
      const str = String(v ?? "");
      if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
      return str;
    };
    const csv = "\uFEFF" + rows.map((r) => r.map(escape).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportBackup(state) {
    const today = new Date();
    const dateStr = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-");
    const payload = {
      app: "classquest_eng",
      version: 1,
      exportedAt: today.toISOString(),
      data: state,
    };
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `classquest_backup_${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function validateBackupData(raw) {
    const data = raw && raw.app === "classquest_eng" && raw.data ? raw.data : raw;
    if (!data || typeof data !== "object") {
      throw new Error("올바른 JSON 백업 파일이 아닙니다.");
    }
    if (!Array.isArray(data.units) || !Array.isArray(data.submissions)) {
      throw new Error("필수 데이터(단원·제출 기록)가 누락되어 있습니다.");
    }
    const normalized = {
      gameSettings: normalizeGameSettings(data.gameSettings),
      classes: Array.isArray(data.classes) && data.classes.length ? data.classes : ["3-1", "3-2"],
      teams: Array.isArray(data.teams) && data.teams.length ? data.teams : ["1모둠", "2모둠", "3모둠", "4모둠"],
      roster: Array.isArray(data.roster) ? data.roster : [],
      units: data.units,
      submissions: data.submissions,
      manualAssignments: data.manualAssignments && typeof data.manualAssignments === "object" ? data.manualAssignments : {},
    };
    return normalized;
  }

  function parseBackupFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || ""));
          resolve(validateBackupData(parsed));
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = () => reject(new Error("파일을 읽는 중 오류가 발생했습니다."));
      reader.readAsText(file, "utf-8");
    });
  }

  function resetAll() {
    const seed = clone(window.SEED_DATA);
    saveState(seed, true);
    return seed;
  }

  window.Store = {
    DEFAULT_GAME_SETTINGS,
    normalizeGameSettings,
    loadState,
    saveState,
    onSync,
    resetAll,
    formatTime,
    formatClock,
    getAccuracy,
    getCompositeScore,
    sortSubmissions,
    getBestSubmissions,
    exportCsv,
    exportBackup,
    parseBackupFile,
  };
})();
