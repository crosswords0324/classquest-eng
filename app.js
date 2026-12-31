(function () {
  const appEl = document.getElementById("app");
  const toastEl = document.getElementById("toast");
  const urlMode = new URLSearchParams(window.location.search).get("mode");
  const isStudentOnly = window.APP_MODE === "student" || urlMode === "student";

  if (isStudentOnly) {
    document.body.classList.add("student-only-mode");
  }

  let state = Store.loadState();
  let timerHandle = null;
  let liveUnsub = null;
  const hasCloud = Boolean(window.Cloud && window.Cloud.enabled);

  const ui = {
    view: isStudentOnly ? "student" : "home", // home | student | teacher
    studentStep: "entry", // entry | quiz | chest | retry | result
    studentDraft: {
      className: state.classes[0] || "3-1",
      name: "",
      team: state.teams[0] || "1모둠",
      unitId: state.units[0]?.id || "u1",
    },
    soundOn: true,
    quiz: null,
    retryQuiz: null,
    lastResult: null,
    projectorOpen: false,
    projectorTab: "individual", // individual | teams
    teacherTab: "leaderboard", // leaderboard | teams | progress | quizzes | settings
    filters: {
      unitId: state.units[0]?.id || "u1",
      className: "all",
      sortMode: "accuracy_first", // accuracy_first | composite | gold
    },
    editorUnitId: state.units[0]?.id || "u1",
    auth: {
      checking: hasCloud,
      user: null,
      isTeacher: false,
      hasAnyTeacher: false,
      mode: "login", // login | signup
      error: "",
      busy: false,
    },
    cloudReady: false,
  };

  function cloudSyncSafe(promise, errLabel) {
    if (!hasCloud || !ui.auth.isTeacher) return;
    promise.catch((err) => {
      console.error(errLabel, err);
      showToast(`클라우드 저장 오류: ${err.message || errLabel}`);
    });
  }

  async function refreshCloudData(showNotify = false) {
    if (!hasCloud) return;
    try {
      if (ui.auth.isTeacher && !isStudentOnly) {
        const next = await Cloud.fetchTeacherState();
        if (next) {
          state = next;
          Store.saveState(state, false);
          if (!state.units.some((u) => u.id === ui.filters.unitId) && ui.filters.unitId !== "all") {
            ui.filters.unitId = state.units[0]?.id || "all";
          }
          if (!state.units.some((u) => u.id === ui.editorUnitId)) {
            ui.editorUnitId = state.units[0]?.id || "u1";
          }
          if (showNotify) showToast("실시간 데이터가 업데이트되었습니다!");
          render();
        }
      } else {
        const pub = await Cloud.fetchPublicBootstrap();
        if (pub) {
          state.gameSettings = pub.gameSettings;
          state.classes = pub.classes;
          state.teams = pub.teams;
          state.units = pub.units;
          if (ui.view === "student" && ui.studentStep === "entry") {
            render();
          } else if (ui.view === "home") {
            render();
          }
        }
      }
    } catch (err) {
      console.warn("클라우드 동기화 경고:", err);
    }
  }

  async function initCloud() {
    if (!hasCloud) {
      ui.auth.checking = false;
      render();
      return;
    }
    try {
      const status = await Cloud.getAuthStatus();
      ui.auth.user = status.user;
      ui.auth.isTeacher = status.isTeacher;
      ui.auth.hasAnyTeacher = status.hasAnyTeacher;
      ui.auth.mode = status.hasAnyTeacher ? "login" : "signup";
      ui.auth.checking = false;
      ui.cloudReady = true;

      Cloud.unsubscribeAll();
      await refreshCloudData(false);

      if (ui.auth.isTeacher && !isStudentOnly) {
        Cloud.subscribeTeacherRealtime(() => refreshCloudData(true));
      } else {
        Cloud.subscribeStudentSettings(() => refreshCloudData(false));
      }
    } catch (err) {
      console.warn("클라우드 초기화 실패(로컬 모드로 동작):", err);
      ui.auth.checking = false;
      ui.cloudReady = false;
    }
    render();
  }

  function getGameSettings() {
    state.gameSettings = Store.normalizeGameSettings(state.gameSettings);
    return state.gameSettings;
  }

  function renderRuleSummaryBar(showEditBtn = false) {
    const gs = getGameSettings();
    const isTreasure = gs.gameMode === "treasure";
    const penaltyText =
      gs.wrongPenalty === "none" ? "오답 차감 없음" : `오답 -${gs.wrongPenalty}`;
    const chips = isTreasure
      ? [
          "💎 보물상자 게임",
          gs.spicy ? "🌶 매운맛" : "🍯 순한맛",
          `⏱ ${Math.round(gs.durationSec / 60)}분`,
          penaltyText,
          ...(gs.spicy ? [`🕵️ 훔치기 ${Math.round(gs.stealPct * 100)}%`] : []),
          gs.shuffle ? "🔀 문제·보기 섞기" : "고정 순서",
        ]
      : ["🎯 기본 퀴즈 (정확도·속도)", gs.shuffle ? "🔀 문제·보기 섞기" : "고정 순서"];

    return `
      <div class="rule-summary-bar ${isTreasure ? "" : "classic"}">
        <div class="rule-chip-list">
          <strong style="margin-right:4px;">적용 규칙:</strong>
          ${chips.map((c) => `<span class="rule-chip">${esc(c)}</span>`).join("")}
        </div>
        ${
          showEditBtn
            ? `<button type="button" class="btn btn-secondary btn-sm" data-tab="settings">규칙 변경 →</button>`
            : ""
        }
      </div>
    `;
  }

  // 간단한 효과음 합성기 (외부 오디오 파일 불필요)
  let audioCtx = null;
  function playSfx(type) {
    if (!ui.soundOn) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const tone = (freq, start, dur, wave = "triangle", gainVal = 0.08) => {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now + start);
        g.gain.setValueAtTime(gainVal, now + start);
        g.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
        osc.connect(g);
        g.connect(audioCtx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur);
      };
      if (type === "correct") {
        tone(523, 0, 0.12);
        tone(659, 0.08, 0.16);
      } else if (type === "wrong") {
        tone(240, 0, 0.18, "sawtooth", 0.05);
        tone(190, 0.12, 0.22, "sawtooth", 0.05);
      } else if (type === "chest") {
        tone(587, 0, 0.1);
        tone(784, 0.07, 0.12);
        tone(1046, 0.14, 0.22);
      } else if (type === "jackpot") {
        tone(523, 0, 0.09);
        tone(659, 0.07, 0.09);
        tone(784, 0.14, 0.09);
        tone(1046, 0.21, 0.28);
      } else if (type === "steal") {
        tone(392, 0, 0.1, "square", 0.05);
        tone(523, 0.08, 0.12, "square", 0.05);
        tone(659, 0.16, 0.18, "square", 0.05);
      } else if (type === "bad") {
        tone(330, 0, 0.16, "sawtooth", 0.05);
        tone(220, 0.14, 0.28, "sawtooth", 0.05);
      } else if (type === "finish") {
        tone(523, 0, 0.12);
        tone(659, 0.1, 0.12);
        tone(784, 0.2, 0.12);
        tone(1046, 0.3, 0.35);
      } else if (type === "tick") {
        tone(880, 0, 0.05, "sine", 0.04);
      }
    } catch (_) {
      // 오디오 재생 불가 환경 무시
    }
  }

  function getFxLayer() {
    let layer = document.getElementById("fx-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "fx-layer";
      layer.className = "fx-layer";
      document.body.appendChild(layer);
    }
    return layer;
  }

  function spawnFloatPop(text, tone = "good") {
    const layer = getFxLayer();
    const el = document.createElement("div");
    el.className = `float-pop ${tone}`;
    el.textContent = text;
    layer.appendChild(el);
    setTimeout(() => el.remove(), 1200);
  }

  function spawnConfetti(count = 26) {
    const layer = getFxLayer();
    const colors = ["#f59e0b", "#4f46e5", "#14b8a6", "#ec4899", "#22c55e", "#facc15"];
    for (let i = 0; i < count; i++) {
      const piece = document.createElement("div");
      piece.className = "confetti-piece";
      piece.style.left = `${8 + Math.random() * 84}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.setProperty("--dx", `${Math.round((Math.random() - 0.5) * 220)}px`);
      piece.style.setProperty("--rot", `${Math.round(320 + Math.random() * 480)}deg`);
      piece.style.setProperty("--dur", `${(1.1 + Math.random() * 0.8).toFixed(2)}s`);
      piece.style.animationDelay = `${(Math.random() * 0.18).toFixed(2)}s`;
      layer.appendChild(piece);
      setTimeout(() => piece.remove(), 2200);
    }
  }

  function chestSvg(opened) {
    if (opened) {
      return `
        <svg class="chest-svg" viewBox="0 0 96 78" aria-hidden="true">
          <path d="M12 34 L20 12 Q48 4 76 12 L84 34 Z" fill="#b45309" stroke="#78350f" stroke-width="3"/>
          <path d="M18 32 L24 15 Q48 8 72 15 L78 32 Z" fill="#f59e0b"/>
          <circle cx="34" cy="36" r="8" fill="#fde047"/>
          <circle cx="49" cy="33" r="9" fill="#facc15"/>
          <circle cx="63" cy="37" r="7" fill="#fef08a"/>
          <rect x="10" y="38" width="76" height="34" rx="7" fill="#d97706" stroke="#78350f" stroke-width="3"/>
          <rect x="10" y="38" width="76" height="10" rx="4" fill="#fbbf24" stroke="#78350f" stroke-width="2"/>
          <rect x="41" y="42" width="14" height="14" rx="3" fill="#fde047" stroke="#78350f" stroke-width="2.5"/>
          <circle cx="48" cy="49" r="2.5" fill="#78350f"/>
        </svg>`;
    }
    return `
      <svg class="chest-svg" viewBox="0 0 96 78" aria-hidden="true">
        <path d="M12 36 Q14 14 48 14 Q82 14 84 36 Z" fill="#d97706" stroke="#78350f" stroke-width="3"/>
        <rect x="10" y="34" width="76" height="36" rx="8" fill="#b45309" stroke="#78350f" stroke-width="3"/>
        <rect x="10" y="32" width="76" height="10" rx="4" fill="#fbbf24" stroke="#78350f" stroke-width="2.5"/>
        <rect x="26" y="16" width="8" height="54" fill="#f59e0b" opacity="0.8"/>
        <rect x="62" y="16" width="8" height="54" fill="#f59e0b" opacity="0.8"/>
        <rect x="40" y="36" width="16" height="18" rx="4" fill="#fde047" stroke="#78350f" stroke-width="2.5"/>
        <circle cx="48" cy="45" r="3" fill="#78350f"/>
      </svg>`;
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toastEl.classList.remove("show"), 2600);
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function updateNavHighlight() {
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.nav === ui.view);
    });
  }

  function navigate(nextView) {
    const allowedView = isStudentOnly ? "student" : nextView;
    if (allowedView !== "student" || ui.studentStep !== "quiz") {
      stopTimer();
    }
    ui.view = allowedView;
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // 다른 탭(학생용 <-> 교사용)에서 데이터가 바뀌면 교사용 화면 자동 갱신
  Store.onSync(() => {
    state = Store.loadState();
    if (ui.view === "teacher") {
      render();
      showToast("새로운 퀴즈 제출/변경 사항이 실시간 반영되었습니다!");
    } else if (ui.view === "student" && ui.studentStep === "entry") {
      render();
    }
  });

  // ------------------------------
  // Render Helpers
  // ------------------------------
  function getUnitById(id) {
    return state.units.find((u) => u.id === id) || state.units[0];
  }

  function unitShortLabel(unit) {
    if (!unit || !unit.title) return "";
    return unit.title.split("·")[0].trim();
  }

  function statusLabel(status) {
    if (status === "done") return "완료";
    if (status === "in_progress") return "진행 중";
    return "예정";
  }

  function manualLabel(code) {
    if (code === "manual") return "수동 완료";
    if (code === "late") return "지각 제출";
    if (code === "missing") return "미제출";
    return "미제출";
  }

  function getFilteredSubmissions(unitId, className) {
    return state.submissions.filter((s) => {
      const okUnit = unitId === "all" || s.unitId === unitId;
      const okClass = className === "all" || s.className === className;
      return okUnit && okClass;
    });
  }

  function buildRankList(unitId, className, sortMode) {
    const filtered = getFilteredSubmissions(unitId, className);
    if (unitId === "all") return Store.sortSubmissions(filtered, sortMode);
    return Store.getBestSubmissions(filtered, sortMode);
  }

  // ------------------------------
  // HOME VIEW
  // ------------------------------
  function renderHome() {
    const openUnits = state.units.filter((u) => u.isOpen).length;
    appEl.innerHTML = `
      <section class="hero">
        <div class="hero-pill">중3 영어 수업용 프로토타입 · MVP</div>
        <h1>빠르고 정확하게 푸는 영어 퀴즈와<br/>과제·진도 관리를 한 곳에서</h1>
        <p>
          학생은 각자 기기에서 단원별 복습 퀴즈를 풀고, 선생님은 <strong>정확도 + 풀이 속도 순위표</strong>,
          <strong>오답률 높은 문항</strong>, <strong>진도·과제 체크</strong>를 실시간으로 확인합니다.
        </p>
      </section>

      <section class="role-grid">
        <article class="role-card student-card">
          <div class="role-icon student">🎯</div>
          <div>
            <h2>학생용 퀴즈</h2>
            <p>이름·반·모둠을 선택하고 열린 단원 퀴즈에 바로 도전하세요.</p>
          </div>
          <ul class="feature-list">
            <li>문제/보기 섞기 지원 (찍기·베끼기 방지)</li>
            <li>실시간 타이머 + 문제별 즉각 문법 해설</li>
            <li>완료 후 내 정확도·풀이 시간·순위 및 오답 노트 확인</li>
          </ul>
          <div class="mt-12">
            <button type="button" class="btn btn-teal btn-lg" data-nav="student">
              학생용 화면 열기 (${openUnits}개 단원 공개 중) →
            </button>
          </div>
        </article>

        <article class="role-card teacher-card">
          <div class="role-icon teacher">📊</div>
          <div>
            <h2>교사용 관리 대시보드</h2>
            <p>가장 빨리 정확하게 푼 학생 확인부터 과제·진도·문항 관리까지 한눈에 보세요.</p>
          </div>
          <ul class="feature-list">
            <li><strong>정확도 우선 / 종합 점수</strong> 순위표 &amp; Top 3 시상대</li>
            <li><strong>모둠별 집계</strong> 미리보기 (추후 모둠 대결 앱으로 확장)</li>
            <li>단원별 진도 보드 · 과제 제출 체크 · CSV 엑셀 내보내기</li>
          </ul>
          <div class="mt-12">
            <button type="button" class="btn btn-primary btn-lg" data-nav="teacher">
              교사용 대시보드 열기 →
            </button>
          </div>
        </article>
      </section>

      <section class="tip-banner">
        <div>
          <strong>💡 지금 바로 실시간 연동 체험하는 법</strong>
          <p>
            현재 브라우저 창에서 <strong>새 탭을 하나 더 열어</strong> 이 파일을 열고, 한쪽은 <strong>교사용 관리</strong>,
            다른 한쪽은 <strong>학생용 퀴즈</strong>로 둔 뒤 문제를 제출해 보세요. 순위표가 자동으로 갱신됩니다.
          </p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-demo">
          샘플 데이터 초기화
        </button>
      </section>
    `;
  }

  // ------------------------------
  // STUDENT VIEW
  // ------------------------------
  function renderStudent() {
    if (ui.studentStep === "quiz" && ui.quiz) {
      renderStudentQuiz();
      return;
    }
    if (ui.studentStep === "chest" && ui.quiz) {
      renderChestStage();
      return;
    }
    if (ui.studentStep === "retry" && ui.retryQuiz) {
      renderRetryQuiz();
      return;
    }
    if (ui.studentStep === "result" && ui.lastResult) {
      renderStudentResult();
      return;
    }
    renderStudentEntry();
  }

  function renderStudentEntry() {
    const gs = getGameSettings();
    const isTreasure = gs.gameMode === "treasure";
    if (!state.classes.includes(ui.studentDraft.className)) {
      ui.studentDraft.className = state.classes[0] || "3-1";
    }
    if (!state.teams.includes(ui.studentDraft.team)) {
      ui.studentDraft.team = state.teams[0] || "1모둠";
    }

    const classOptions = state.classes
      .map(
        (c) =>
          `<option value="${esc(c)}" ${ui.studentDraft.className === c ? "selected" : ""}>${esc(c)}</option>`
      )
      .join("");
    const teamOptions = state.teams
      .map(
        (t) =>
          `<option value="${esc(t)}" ${ui.studentDraft.team === t ? "selected" : ""}>${esc(t)}</option>`
      )
      .join("");

    const selectedUnit = state.units.find((u) => u.id === ui.studentDraft.unitId);
    if (!selectedUnit || !selectedUnit.isOpen) {
      const firstOpen = state.units.find((u) => u.isOpen);
      if (firstOpen) ui.studentDraft.unitId = firstOpen.id;
    }

    const unitsHtml = state.units
      .map((u) => {
        const isSel = ui.studentDraft.unitId === u.id && u.isOpen;
        return `
          <button type="button" class="unit-choice ${isSel ? "selected" : ""}" data-select-unit="${esc(u.id)}" ${
            u.isOpen ? "" : "disabled"
          }>
            <div class="flex-row" style="justify-content: space-between; width: 100%;">
              <span class="badge ${u.isOpen ? "badge-teal" : "badge-muted"}">
                ${u.isOpen ? "공개 중" : "비공개 (예정)"}
              </span>
              <span style="font-size:12px; font-weight:700;">${u.questionCount ?? u.questions.length}문항</span>
            </div>
            <strong>${esc(u.title)}</strong>
            <span>${esc(u.description)}</span>
          </button>
        `;
      })
      .join("");

    appEl.innerHTML = `
      <div class="student-entry">
        <div class="card">
          <div class="card-header">
            <div>
              <h1 class="card-title">${isTreasure ? "💎 영어 보물상자 퀴즈" : "🎯 학생용 영어 퀴즈"}</h1>
              <p class="card-subtitle">반·모둠·이름을 입력하고 열린 단원을 선택해 바로 시작하세요.</p>
            </div>
            <span class="badge badge-primary">중3 영어</span>
          </div>

          <div class="mb-16">${renderRuleSummaryBar(false)}</div>

          <div class="form-grid-3">
            <div class="field">
              <label for="st-class">반 선택</label>
              <select id="st-class" class="select">${classOptions}</select>
            </div>
            <div class="field">
              <label for="st-team">모둠 선택</label>
              <select id="st-team" class="select">${teamOptions}</select>
            </div>
            <div class="field">
              <label for="st-name">이름</label>
              <input id="st-name" class="input" type="text" placeholder="예: 홍길동" value="${esc(ui.studentDraft.name)}" />
            </div>
          </div>

          <div class="mt-20">
            <label style="display:block; font-size:13px; font-weight:700; color:var(--text-secondary); margin-bottom:10px;">
              풀 단원 퀴즈 선택
            </label>
            <div class="unit-select-grid">${unitsHtml}</div>
          </div>

          <div class="mt-20 flex-row" style="justify-content: space-between;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-sound">
              ${ui.soundOn ? "🔊 효과음 ON" : "🔇 효과음 OFF"}
            </button>
            <button type="button" class="btn ${isTreasure ? "btn-primary" : "btn-teal"} btn-lg" id="btn-start-quiz">
              ${isTreasure ? "💎 보물상자 게임 시작 →" : "타이머 시작하고 퀴즈 풀기 →"}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function createDemoRivals(myName) {
    const pool = state.roster
      .map((r) => r.name)
      .filter((n) => n && n !== myName);
    const fallback = ["민서", "도윤", "서연", "우진", "지우"];
    const names = (pool.length >= 4 ? shuffleArray(pool) : fallback).slice(0, 4);
    return names.map((name, idx) => ({
      id: "rv-" + idx,
      name,
      gold: 40 + Math.floor(Math.random() * 50),
    }));
  }

  function calcWrongPenalty(currentGold, penaltyRule) {
    if (!penaltyRule || penaltyRule === "none" || currentGold <= 0) return 0;
    if (penaltyRule === "20G") return Math.min(currentGold, 20);
    if (penaltyRule === "10%") return Math.min(currentGold, Math.max(5, Math.round(currentGold * 0.1)));
    if (penaltyRule === "20%") return Math.min(currentGold, Math.max(10, Math.round(currentGold * 0.2)));
    return 0;
  }

  function buildChestEvents(spicy, roundCount, stealPct) {
    const pct = stealPct || 0.15;
    const pctLabel = Math.round(pct * 100);
    const pool = [
      { kind: "add", amount: 30, title: "+30G", sub: "골드 획득", tone: "event-good" },
      { kind: "add", amount: 50, title: "+50G", sub: "골드 획득", tone: "event-good" },
      { kind: "add", amount: 80, title: "+80G", sub: "골드 획득", tone: "event-good" },
      { kind: "add", amount: 120, title: "+120G", sub: "보물 주머니!", tone: "event-jackpot" },
      { kind: "mul", factor: 2, title: "×2 배!", sub: "내 골드 2배", tone: "event-jackpot" },
    ];
    if (roundCount >= 2) {
      pool.push({ kind: "mul", factor: 3, title: "×3 배!", sub: "대박 찬스!", tone: "event-jackpot" });
    }
    if (spicy) {
      // 체험/수업에서 자주 만나도록 첫 상자부터 훔치기 카드 포함
      pool.push({
        kind: "steal",
        pct,
        title: "훔치기!",
        sub: `친구 골드 ${pctLabel}%`,
        tone: "event-action",
      });
      if (roundCount >= 2) {
        pool.push(
          {
            kind: "steal",
            pct,
            title: "훔치기!",
            sub: `친구 골드 ${pctLabel}%`,
            tone: "event-action",
          },
          { kind: "swap", title: "맞바꾸기!", sub: "골드 스왑", tone: "event-action" },
          { kind: "lose", pct: 0.2, title: "-20%", sub: "앗, 구멍 난 주머니", tone: "event-bad" }
        );
      }
      pool.push({ kind: "nothing", title: "빈 상자", sub: "다음 기회에!", tone: "event-bad" });
    }
    return shuffleArray(pool).slice(0, 3);
  }

  function getLiveStandings(qz) {
    const list = [
      { id: "me", name: qz.studentName, gold: qz.gold, isMe: true },
      ...qz.rivals.map((r) => ({ ...r, isMe: false })),
    ];
    return list.sort((a, b) => b.gold - a.gold);
  }

  function tickRivals(qz) {
    qz.rivals.forEach((r) => {
      if (Math.random() < 0.55) {
        const gain = [15, 25, 40, 55][Math.floor(Math.random() * 4)];
        r.gold += gain;
      }
    });
  }

  function shuffleQuestionOptions(q, prevAnswerIdx) {
    if (!Array.isArray(q.options) || q.options.length < 2) {
      return {
        ...q,
        origIndices: (q.options || []).map((_, i) => i),
      };
    }
    const tagged = q.options.map((text, idx) => ({
      text,
      origIdx: idx,
      isCorrect: idx === q.answer,
    }));
    let shuffled = shuffleArray(tagged);
    // 반복 출제 시 정답 보기 번호가 이전과 똑같지 않도록 재셔플 (최대 6회)
    if (prevAnswerIdx !== undefined && q.answer >= 0) {
      let tries = 0;
      while (shuffled.findIndex((o) => o.isCorrect) === prevAnswerIdx && tries < 6) {
        shuffled = shuffleArray(tagged);
        tries += 1;
      }
    }
    return {
      ...q,
      options: shuffled.map((o) => o.text),
      origIndices: shuffled.map((o) => o.origIdx),
      answer: q.answer >= 0 ? shuffled.findIndex((o) => o.isCorrect) : -1,
    };
  }

  async function syncLiveRivals(qz) {
    if (!hasCloud || !ui.cloudReady || !qz || qz.mode !== "treasure") return;
    const players = await Cloud.fetchLivePlayers(qz.unitId);
    const others = players.filter((p) => p.id !== qz.playerId);
    const meRow = players.find((p) => p.id === qz.playerId);

    // 다른 친구가 내 골드를 훔치거나 스왑했을 때 내 화면 골드 즉시 동기화!
    if (meRow && meRow.gold !== qz.gold && !qz.chestState?.pendingAction) {
      const diff = meRow.gold - qz.gold;
      qz.gold = meRow.gold;
      if (meRow.lastEvent && meRow.lastEvent !== qz.lastNotifiedEvent) {
        qz.lastNotifiedEvent = meRow.lastEvent;
        if (diff < 0) {
          spawnFloatPop(`😱 ${meRow.lastEvent}`, "bad");
          playSfx("bad");
        } else if (diff > 0) {
          spawnFloatPop(`✨ ${meRow.lastEvent}`, "good");
        }
      }
    }

    if (others.length > 0) {
      qz.hasRealRivals = true;
      qz.rivals = others.map((o) => ({
        id: o.id,
        name: `${o.name}${o.className ? `(${o.className})` : ""}`,
        rawName: o.name,
        gold: o.gold,
        isReal: true,
      }));
    } else if (!qz.hasRealRivals) {
      // 혼자 테스트 중일 때는 가상 라이벌 유지
    }
    if (ui.view === "student" && (ui.studentStep === "quiz" || ui.studentStep === "chest")) {
      render();
    }
  }

  async function startQuiz() {
    const name = ui.studentDraft.name.trim();
    if (!name) {
      showToast("이름을 입력해 주세요!");
      document.getElementById("st-name")?.focus();
      return;
    }
    const unit = state.units.find((u) => u.id === ui.studentDraft.unitId);
    const qCount = unit ? (unit.questionCount ?? unit.questions.length) : 0;
    if (!unit || !unit.isOpen || qCount === 0) {
      showToast("응시 가능한 단원을 선택해 주세요.");
      return;
    }

    let sourceQuestions = unit.questions;
    if (hasCloud && ui.cloudReady) {
      try {
        showToast("문항을 불러오는 중...");
        sourceQuestions = await Cloud.fetchStudentQuestions(unit.id);
      } catch (err) {
        showToast(`문항 불러오기 실패: ${err.message}`);
        return;
      }
    }
    if (!sourceQuestions || sourceQuestions.length === 0) {
      showToast("등록된 문항이 없습니다.");
      return;
    }

    const gs = getGameSettings();
    const isTreasure = gs.gameMode === "treasure";
    const baseList = gs.shuffle ? shuffleArray(sourceQuestions) : [...sourceQuestions];
    const qList = baseList.map((q) =>
      gs.shuffle
        ? shuffleQuestionOptions(q)
        : { ...q, options: [...q.options], origIndices: q.options.map((_, i) => i) }
    );
    const lastAnswerByQid = {};
    qList.forEach((q) => {
      lastAnswerByQid[q.id] = q.answer;
    });

    const playerId = `lp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    ui.quiz = {
      playerId,
      mode: isTreasure ? "treasure" : "classic",
      unitId: unit.id,
      unitTitle: unit.title,
      className: ui.studentDraft.className,
      team: ui.studentDraft.team,
      studentName: name,
      pool: sourceQuestions,
      questions: qList,
      lastAnswerByQid,
      index: 0,
      selectedOption: null,
      locked: false,
      checkingAnswer: false,
      answers: [],
      startedAt: Date.now(),
      elapsedSec: 0,
      durationSec: gs.durationSec,
      remainingSec: gs.durationSec,
      spicy: gs.spicy,
      wrongPenalty: gs.wrongPenalty,
      stealPct: gs.stealPct,
      gold: 0,
      streak: 0,
      maxStreak: 0,
      chestsOpened: 0,
      hasRealRivals: false,
      rivals: isTreasure ? createDemoRivals(name) : [],
      chestState: null,
      lastGoldBump: false,
      lastGoldLost: null,
      lastNotifiedEvent: "",
    };

    if (liveUnsub) {
      liveUnsub();
      liveUnsub = null;
    }
    if (isTreasure && hasCloud && ui.cloudReady) {
      try {
        await Cloud.joinLiveGame({
          id: playerId,
          unitId: unit.id,
          className: ui.studentDraft.className,
          studentName: name,
          team: ui.studentDraft.team,
        });
        await syncLiveRivals(ui.quiz);
        liveUnsub = Cloud.subscribeLivePlayers(unit.id, () => {
          if (ui.quiz) syncLiveRivals(ui.quiz);
        });
      } catch (err) {
        console.warn("실시간 로비 접속 실패(가상 라이벌 모드로 진행):", err);
      }
    }

    stopTimer();
    timerHandle = setInterval(() => {
      if (!ui.quiz) return;
      const elapsed = Math.floor((Date.now() - ui.quiz.startedAt) / 1000);
      ui.quiz.elapsedSec = elapsed;

      if (ui.quiz.mode === "treasure") {
        const prevRem = ui.quiz.remainingSec;
        const rem = Math.max(0, ui.quiz.durationSec - elapsed);
        ui.quiz.remainingSec = rem;
        const clock = document.getElementById("quiz-clock");
        if (clock) {
          clock.textContent = Store.formatClock(rem);
          clock.classList.toggle("urgent", rem <= 20);
        }
        if (rem !== prevRem && rem > 0 && rem <= 10) {
          playSfx("tick");
          if (prevRem > 10) render();
        }
        if (rem <= 0) {
          playSfx("finish");
          finishQuiz();
        }
      } else {
        const clock = document.getElementById("quiz-clock");
        if (clock) clock.textContent = Store.formatClock(elapsed);
      }
    }, 300);

    ui.studentStep = "quiz";
    render();
  }

  function renderTreasureHud(qz) {
    const standings = getLiveStandings(qz);
    const myRank = standings.findIndex((s) => s.isMe) + 1;
    const isUrgent = qz.remainingSec <= 20;
    const chipsHtml = standings
      .map(
        (s, i) =>
          `<span class="mini-chip ${s.isMe ? "me" : ""}">${i + 1}위 ${esc(s.name)} ${s.gold}G</span>`
      )
      .join("");

    return `
      <div class="treasure-hud">
        <div class="flex-row">
          <div class="hud-stat timer ${isUrgent ? "urgent" : ""}" id="quiz-clock">
            ${Store.formatClock(qz.remainingSec)}
          </div>
          <div class="hud-stat gold ${qz.lastGoldBump ? "bump" : ""}">
            💎 ${qz.gold.toLocaleString()}G
          </div>
          <div class="hud-stat">
            🏆 ${myRank}위 / ${standings.length}명
          </div>
          ${qz.streak >= 2 ? `<div class="hud-stat streak">🔥 ${qz.streak}연속</div>` : ""}
        </div>
        <div class="flex-row">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-sound">
            ${ui.soundOn ? "🔊" : "🔇"}
          </button>
          <button type="button" class="btn btn-danger-soft btn-sm" id="btn-finish-early">
            게임 종료
          </button>
        </div>
      </div>
      <div class="mini-board">
        <span style="font-weight:800; color:var(--text-secondary);">
          ${qz.hasRealRivals ? "🌐 실시간 접속 친구 골드:" : "실시간 골드 (접속 친구 대기 중 · 가상 라이벌):"}
        </span>
        ${chipsHtml}
      </div>
      ${
        qz.remainingSec > 0 && qz.remainingSec <= 10
          ? `<div class="final-spurt-bar">⚡ 막판 10초! 마지막 스퍼트!</div>`
          : ""
      }
    `;
  }

  function renderStudentQuiz() {
    const qz = ui.quiz;
    const isTreasure = qz.mode === "treasure";
    const total = qz.questions.length;
    const cur = qz.questions[qz.index];
    const progressPct = Math.round(((qz.index + (qz.locked ? 1 : 0)) / total) * 100);
    const isLast = !isTreasure && qz.index === total - 1;

    const optsHtml = cur.options
      .map((opt, idx) => {
        let cls = "option-btn";
        if (qz.locked) {
          if (idx === cur.answer) cls += " correct";
          else if (idx === qz.selectedOption) cls += " wrong";
        } else if (idx === qz.selectedOption) {
          cls += " selected";
        }
        return `
          <button type="button" class="${cls}" data-pick-opt="${idx}" ${qz.locked ? "disabled" : ""}>
            <span class="option-index">${idx + 1}</span>
            <span>${esc(opt)}</span>
          </button>
        `;
      })
      .join("");

    let feedbackHtml = "";
    if (qz.locked) {
      const ok = qz.selectedOption === cur.answer;
      let penaltyText = "";
      if (isTreasure && !ok && qz.wrongPenalty !== "none") {
        penaltyText =
          qz.lastGoldLost > 0
            ? ` · 💸 -${qz.lastGoldLost.toLocaleString()}G 차감! (남은 골드: ${qz.gold.toLocaleString()}G)`
            : " · (보유 골드가 0G라 더 깎이지 않았어요)";
      }
      feedbackHtml = `
        <div class="feedback-box ${ok ? "ok" : "bad"}">
          <div class="flex-row" style="justify-content:space-between; margin-bottom:4px;">
            <strong>${
              ok
                ? isTreasure
                  ? "정답입니다! 보물상자를 열 수 있어요!"
                  : "정답입니다! 잘했어요."
                : `아쉬워요! 정답은 ${cur.answer + 1}번 (${esc(cur.options[cur.answer])})입니다.${penaltyText}`
            }</strong>
            ${cur.tag ? `<span class="badge badge-primary">${esc(cur.tag)}</span>` : ""}
          </div>
          <div>${esc(cur.explanation)}</div>
        </div>
      `;
    }

    const topBar = isTreasure
      ? renderTreasureHud(qz)
      : `<div class="quiz-status-bar">
          <div>
            <strong style="font-size:14px;">${esc(qz.className)} ${esc(qz.studentName)}</strong>
            <div style="font-size:12px; color:var(--text-muted);">${esc(qz.unitTitle)}</div>
          </div>
          <div class="progress-track" aria-label="진행률">
            <div class="progress-fill" style="width:${progressPct}%"></div>
          </div>
          <span class="badge badge-muted tabular">${qz.index + 1} / ${total}</span>
          <span class="timer-pill" id="quiz-clock">${Store.formatClock(qz.elapsedSec)}</span>
        </div>`;

    const nextLabel = isTreasure
      ? qz.selectedOption === cur.answer
        ? "💎 보물상자 3개 중 고르기 →"
        : "다음 문제 계속 풀기 →"
      : isLast
        ? "결과 제출하고 순위 보기 →"
        : "다음 문제 →";

    appEl.innerHTML = `
      <div class="quiz-shell">
        ${topBar}

        <div class="question-card">
          <div class="question-meta">
            <div class="flex-row">
              <span class="badge badge-muted">문제 ${isTreasure ? qz.answers.length + (qz.locked ? 0 : 1) : qz.index + 1}</span>
              ${isTreasure ? `<span class="badge badge-warning tabular">${qz.answers.length}문항 완료</span>` : ""}
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-quit-quiz">그만두기</button>
          </div>
          <h2 class="question-prompt">${esc(cur.prompt)}</h2>
          ${cur.sentence ? `<p class="question-sub">${esc(cur.sentence)}</p>` : ""}

          <div class="options-list">${optsHtml}</div>
          ${feedbackHtml}

          <div class="quiz-actions">
            ${
              qz.locked
                ? `<button type="button" class="btn ${isTreasure && qz.selectedOption === cur.answer ? "btn-primary" : "btn-teal"} btn-lg" id="btn-next-q">
                     ${nextLabel} <span class="kbd-hint">Enter ↵</span>
                   </button>`
                : `<span style="font-size:13px; color:var(--text-muted); align-self:center;">보기 클릭 또는 키보드 <span class="kbd-hint dark">1</span>~<span class="kbd-hint dark">4</span> 로 바로 선택할 수 있어요.</span>`
            }
          </div>
        </div>
      </div>
    `;
  }

  function advanceToNextQuestion(qz) {
    if (qz.index < qz.questions.length - 1) {
      qz.index += 1;
    } else if (qz.mode === "treasure") {
      // 문제 세트 반복 시 문제 순서 + 보기 순서 모두 섞기 (직전 정답 번호와 다르게 배치)
      const nextQuestions = shuffleArray(qz.pool).map((q) => {
        const shuffledQ = shuffleQuestionOptions(q, qz.lastAnswerByQid?.[q.id]);
        if (qz.lastAnswerByQid) qz.lastAnswerByQid[q.id] = shuffledQ.answer;
        return shuffledQ;
      });
      qz.questions = nextQuestions;
      qz.index = 0;
    }
    qz.selectedOption = null;
    qz.locked = false;
    qz.chestState = null;
    qz.lastGoldBump = false;
    ui.studentStep = "quiz";
    render();
  }

  function renderChestStage() {
    const qz = ui.quiz;
    const cs = qz.chestState;
    const revealed = cs.pickedIndex !== null;

    const cardsHtml = cs.options
      .map((ev, idx) => {
        const isPicked = cs.pickedIndex === idx;
        const extraCls = revealed
          ? `${isPicked ? "picked" : "unpicked"} ${ev.tone}`
          : "";
        return `
          <button type="button" class="chest-card ${extraCls}" data-pick-chest="${idx}" ${revealed ? "disabled" : ""}>
            ${!revealed ? `<span class="chest-key-badge">${idx + 1}</span>` : ""}
            ${chestSvg(revealed)}
            ${
              revealed
                ? `<div class="chest-result-title">${esc(ev.title)}</div>
                   <div class="chest-result-sub">${esc(ev.sub)}${isPicked ? " (선택!)" : ""}</div>`
                : `<div class="chest-label">${idx + 1}번 보물상자</div>`
            }
          </button>
        `;
      })
      .join("");

    let actionHtml = "";
    if (cs.pendingAction) {
      const stealPctLabel = Math.round((cs.pendingAction.pct || 0.15) * 100);
      const myRank = getLiveStandings(qz).findIndex((s) => s.isMe) + 1;
      const canSkipSwap = cs.pendingAction.kind === "swap" && myRank <= 3;
      const actionTitle =
        cs.pendingAction.kind === "steal"
          ? `🕵️ 골드를 ${stealPctLabel}% 훔쳐 올 친구를 선택하세요!`
          : canSkipSwap
            ? `🔄 현재 상위권(${myRank}위)! 친구와 바꾸거나 내 골드를 지킬 수 있어요.`
            : "🔄 골드를 맞바꿀 친구를 선택하세요!";
      const rivalBtns = qz.rivals
        .map((r) => {
          const preview =
            cs.pendingAction.kind === "steal"
              ? Math.min(r.gold, Math.max(10, Math.round(r.gold * cs.pendingAction.pct)))
              : 0;
          return `
            <button type="button" class="rival-btn" data-pick-rival="${esc(r.id)}">
              <strong>${esc(r.name)}</strong>
              <span>💎 ${r.gold.toLocaleString()}G</span>
              ${
                cs.pendingAction.kind === "steal"
                  ? `<small style="font-size:12px; color:#4f46e5; font-weight:700;">가져올 골드: +${preview.toLocaleString()}G</small>`
                  : `<small style="font-size:12px; color:#4f46e5; font-weight:700;">내 ${qz.gold.toLocaleString()}G와 교체</small>`
              }
            </button>
          `;
        })
        .join("");
      const skipSwapHtml = canSkipSwap
        ? `<div class="mt-16">
            <button type="button" class="btn btn-teal" id="btn-skip-swap">
              🛡️ 안 바꾸기 (내 ${qz.gold.toLocaleString()}G 지키기 · ${myRank}위 유지)
            </button>
          </div>`
        : "";
      actionHtml = `
        <div class="event-banner">
          <div>${actionTitle}</div>
          <div class="rival-grid">${rivalBtns}</div>
          ${skipSwapHtml}
        </div>
      `;
    } else if (revealed) {
      actionHtml = `
        <div class="event-banner">${esc(cs.message)}</div>
        <div class="mt-20">
          <button type="button" class="btn btn-teal btn-lg" id="btn-chest-next">
            다음 문제 도전 → <span class="kbd-hint">Enter ↵</span>
          </button>
        </div>
      `;
    }

    appEl.innerHTML = `
      <div class="quiz-shell">
        ${renderTreasureHud(qz)}

        <div class="chest-stage">
          <h2>${revealed ? "보물상자 결과!" : "🎉 정답! 보물상자 1개를 고르세요"}</h2>
          <p>${
            revealed
              ? "선택하지 않은 나머지 상자에 무엇이 들었는지도 확인해 보세요."
              : "보너스 골드, ×2/×3 배수, 또는 친구 골드 이벤트가 숨어 있습니다!"
          }</p>
          <div class="chest-grid">${cardsHtml}</div>
          ${actionHtml}
        </div>
      </div>
    `;
  }

  function applyChestChoice(idx) {
    const qz = ui.quiz;
    const cs = qz.chestState;
    if (!cs || cs.pickedIndex !== null) return;

    cs.pickedIndex = idx;
    const ev = cs.options[idx];
    qz.chestsOpened += 1;
    if (!qz.hasRealRivals) tickRivals(qz);

    if (ev.kind === "add") {
      qz.gold += ev.amount;
      qz.lastGoldBump = true;
      cs.message = `💎 +${ev.amount}G 획득! 현재 보유 골드: ${qz.gold.toLocaleString()}G`;
      playSfx(ev.amount >= 100 ? "jackpot" : "chest");
      spawnFloatPop(`+${ev.amount}G!`, ev.amount >= 100 ? "jackpot" : "good");
      if (ev.amount >= 100) spawnConfetti(22);
      if (hasCloud && ui.cloudReady) Cloud.updateLiveGold(qz.playerId, qz.gold, qz.streak, `+${ev.amount}G`);
    } else if (ev.kind === "mul") {
      const before = qz.gold;
      qz.gold = before === 0 ? 50 * ev.factor : before * ev.factor;
      qz.lastGoldBump = true;
      cs.message = `✨ 대박! 골드 ${ev.factor}배 발동! (${before}G → ${qz.gold.toLocaleString()}G)`;
      playSfx("jackpot");
      spawnFloatPop(`✨ ×${ev.factor} 잭팟!`, "jackpot");
      spawnConfetti(30);
      if (hasCloud && ui.cloudReady) Cloud.updateLiveGold(qz.playerId, qz.gold, qz.streak, `×${ev.factor} 잭팟!`);
    } else if (ev.kind === "lose") {
      const lost = Math.round(qz.gold * ev.pct);
      qz.gold = Math.max(0, qz.gold - lost);
      qz.lastGoldBump = false;
      cs.message = `😢 앗! ${lost}G를 잃었습니다. 현재 보유 골드: ${qz.gold.toLocaleString()}G`;
      playSfx("bad");
      if (lost > 0) spawnFloatPop(`-${lost}G`, "bad");
      if (hasCloud && ui.cloudReady) Cloud.updateLiveGold(qz.playerId, qz.gold, qz.streak, `-${lost}G`);
    } else if (ev.kind === "nothing") {
      qz.lastGoldBump = false;
      cs.message = `📦 아쉽게도 빈 상자였어요! 다음 문제에서 노려보세요.`;
      playSfx("bad");
    } else if (ev.kind === "steal" || ev.kind === "swap") {
      cs.pendingAction = ev;
      playSfx("steal");
      spawnFloatPop(ev.kind === "steal" ? "🕵️ 훔치기 찬스!" : "🔄 골드 스왑!", "jackpot");
    }
    render();
  }

  async function applyRivalAction(rivalId) {
    const qz = ui.quiz;
    const cs = qz.chestState;
    const rival = qz.rivals.find((r) => r.id === rivalId);
    if (!cs || !cs.pendingAction || !rival) return;

    const act = cs.pendingAction;
    if (rival.isReal && hasCloud && ui.cloudReady) {
      try {
        if (act.kind === "steal") {
          const res = await Cloud.stealLiveGold(qz.playerId, rival.id, act.pct);
          if (res) {
            qz.gold = res.actorGold;
            rival.gold = res.targetGold;
            cs.message = `🕵️ ${res.targetName}에게서 ${res.stolenAmount.toLocaleString()}G를 실시간으로 가져왔습니다! (내 골드: ${qz.gold.toLocaleString()}G)`;
            spawnFloatPop(`+${res.stolenAmount.toLocaleString()}G 훔치기 성공!`, "jackpot");
            spawnConfetti(22);
          }
        } else if (act.kind === "swap") {
          const myBefore = qz.gold;
          const res = await Cloud.swapLiveGold(qz.playerId, rival.id);
          if (res) {
            qz.gold = res.actorGold;
            rival.gold = res.targetGold;
            cs.message = `🔄 ${res.targetName}와 골드를 실시간 맞바꿨습니다! (${myBefore.toLocaleString()}G → ${qz.gold.toLocaleString()}G)`;
            const diff = qz.gold - myBefore;
            spawnFloatPop(diff >= 0 ? `🔄 +${diff.toLocaleString()}G 역전!` : `🔄 골드 교체 완료`, diff >= 0 ? "jackpot" : "good");
            if (diff > 0) spawnConfetti(26);
          }
        }
      } catch (err) {
        showToast(`실시간 처리 오류: ${err.message}`);
      }
    } else if (act.kind === "steal") {
      const stolen = Math.max(10, Math.round(rival.gold * act.pct));
      const actual = Math.min(rival.gold, stolen);
      rival.gold -= actual;
      qz.gold += actual;
      cs.message = `🕵️ ${rival.name}에게서 ${actual.toLocaleString()}G를 가져왔습니다! (내 골드: ${qz.gold.toLocaleString()}G)`;
      spawnFloatPop(`+${actual.toLocaleString()}G 훔치기 성공!`, "jackpot");
      spawnConfetti(22);
      if (hasCloud && ui.cloudReady) Cloud.updateLiveGold(qz.playerId, qz.gold, qz.streak, `+${actual}G`);
    } else if (act.kind === "swap") {
      const myBefore = qz.gold;
      const rvBefore = rival.gold;
      qz.gold = rvBefore;
      rival.gold = myBefore;
      cs.message = `🔄 ${rival.name}와 골드를 맞바꿨습니다! (${myBefore.toLocaleString()}G → ${qz.gold.toLocaleString()}G)`;
      const diff = qz.gold - myBefore;
      spawnFloatPop(diff >= 0 ? `🔄 +${diff.toLocaleString()}G 역전!` : `🔄 골드 교체 완료`, diff >= 0 ? "jackpot" : "good");
      if (diff > 0) spawnConfetti(26);
      if (hasCloud && ui.cloudReady) Cloud.updateLiveGold(qz.playerId, qz.gold, qz.streak, `골드 스왑`);
    }
    qz.lastGoldBump = true;
    cs.pendingAction = null;
    playSfx("jackpot");
    render();
  }

  async function finishQuiz() {
    const qz = ui.quiz;
    stopTimer();
    if (liveUnsub) {
      liveUnsub();
      liveUnsub = null;
    }
    const elapsedSec = Math.max(1, Math.round((Date.now() - qz.startedAt) / 1000));
    const totalAnswered = qz.answers.length;
    const wrongQuestionIds = qz.answers.filter((a) => !a.isCorrect).map((a) => a.questionId);
    const correctCount = qz.answers.filter((a) => a.isCorrect).length;

    const gameStandings = qz.mode === "treasure" ? getLiveStandings(qz) : [];
    const gameRank = qz.mode === "treasure" ? gameStandings.findIndex((s) => s.isMe) + 1 : 0;

    const submission = {
      id: "sub-" + Date.now(),
      unitId: qz.unitId,
      className: qz.className,
      studentName: qz.studentName,
      team: qz.team,
      mode: qz.mode,
      gold: qz.mode === "treasure" ? qz.gold : 0,
      correctCount,
      totalCount: qz.mode === "treasure" ? totalAnswered : qz.questions.length,
      elapsedSec,
      wrongQuestionIds,
      submittedAt: new Date().toISOString(),
    };

    let myRank = 1;
    let totalStudents = 1;

    if (totalAnswered > 0) {
      if (hasCloud && ui.cloudReady) {
        try {
          const res = await Cloud.submitQuizResult(submission);
          if (res) {
            myRank = res.myRank;
            totalStudents = res.totalStudents;
          }
        } catch (err) {
          console.warn("클라우드 제출 실패:", err);
          showToast("서버 제출 중 오류가 발생해 로컬에 임시 저장했습니다.");
        }
      }

      const existsInRoster = state.roster.some(
        (r) => r.className === submission.className && r.name === submission.studentName
      );
      if (!existsInRoster) {
        const nextNum =
          state.roster.filter((r) => r.className === submission.className).length + 1;
        state.roster.push({
          id: "st-" + Date.now(),
          className: submission.className,
          number: nextNum,
          name: submission.studentName,
          team: submission.team,
        });
      }

      state.submissions.push(submission);
      Store.saveState(state, true);

      if (!hasCloud || !ui.cloudReady) {
        const ranked = buildRankList(submission.unitId, "all", "accuracy_first");
        myRank =
          ranked.findIndex(
            (s) => s.className === submission.className && s.studentName === submission.studentName
          ) + 1 || ranked.length;
        totalStudents = ranked.length;
      }
    }

    if (qz.mode === "treasure" && hasCloud && ui.cloudReady && qz.playerId) {
      setTimeout(() => Cloud.leaveLiveGame(qz.playerId), 8000);
    }

    ui.lastResult = {
      submission,
      unitTitle: qz.unitTitle,
      reviewRows: qz.answers,
      myRank,
      totalStudents,
      mode: qz.mode,
      gameStandings,
      gameRank,
      chestsOpened: qz.chestsOpened || 0,
      maxStreak: qz.maxStreak || 0,
    };
    ui.quiz = null;
    ui.studentStep = "result";
    if (totalAnswered > 0 && ((qz.mode === "treasure" && gameRank <= 3) || (qz.mode === "classic" && myRank <= 3))) {
      spawnConfetti(32);
    }
    showToast(
      totalAnswered > 0
        ? "제출 완료! 교사용 순위표에 실시간 반영되었습니다."
        : "게임을 종료했습니다."
    );
    render();
  }

  function startWrongRetry() {
    if (!ui.lastResult) return;
    const seen = new Set();
    const missed = [];
    ui.lastResult.reviewRows.forEach((row) => {
      if (!row.isCorrect && !seen.has(row.questionId)) {
        seen.add(row.questionId);
        // 원본 단원 문항이 있으면 그걸 쓰고, 없으면 기록된 문항 사용 후 보기 재셔플
        const unit = getUnitById(ui.lastResult.submission.unitId);
        const orig = unit?.questions?.find((q) => q.id === row.questionId) || row;
        missed.push(shuffleQuestionOptions(orig));
      }
    });
    if (!missed.length) {
      showToast("틀린 문항이 없습니다! 완벽해요!");
      return;
    }
    ui.retryQuiz = {
      unitTitle: ui.lastResult.unitTitle,
      questions: missed,
      index: 0,
      selectedOption: null,
      locked: false,
      clearedCount: 0,
      done: false,
    };
    ui.studentStep = "retry";
    render();
  }

  function renderRetryQuiz() {
    const rq = ui.retryQuiz;
    if (!rq) {
      ui.studentStep = "result";
      render();
      return;
    }

    if (rq.done) {
      appEl.innerHTML = `
        <div class="quiz-shell">
          <div class="result-hero">
            <div class="result-rank">🎉 오답 집중 복습 완료!</div>
            <p class="result-score">${rq.clearedCount} / ${rq.questions.length}</p>
            <p style="margin:8px 0 0; color:var(--text-secondary); font-size:15px;">
              ${esc(rq.unitTitle)} · 틀렸던 문항들을 다시 풀어봤어요. (공식 순위 기록은 변경되지 않습니다)
            </p>
            <div class="mt-20 flex-row" style="justify-content:center;">
              <button type="button" class="btn btn-teal btn-lg" id="btn-retry-back-result">결과 화면으로 돌아가기</button>
              <button type="button" class="btn btn-secondary btn-lg" id="btn-retry-entry">다른 단원 풀기</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const total = rq.questions.length;
    const cur = rq.questions[rq.index];
    const progressPct = Math.round(((rq.index + (rq.locked ? 1 : 0)) / total) * 100);
    const isLast = rq.index === total - 1;

    const optsHtml = cur.options
      .map((opt, idx) => {
        let cls = "option-btn";
        if (rq.locked) {
          if (idx === cur.answer) cls += " correct";
          else if (idx === rq.selectedOption) cls += " wrong";
        }
        return `
          <button type="button" class="${cls}" data-retry-opt="${idx}" ${rq.locked ? "disabled" : ""}>
            <span class="option-index">${idx + 1}</span>
            <span>${esc(opt)}</span>
          </button>
        `;
      })
      .join("");

    let feedbackHtml = "";
    if (rq.locked) {
      const ok = rq.selectedOption === cur.answer;
      feedbackHtml = `
        <div class="feedback-box ${ok ? "ok" : "bad"}">
          <div class="flex-row" style="justify-content:space-between; margin-bottom:4px;">
            <strong>${ok ? "정복 성공! 이제 확실히 알겠지?" : `한 번 더 확인! 정답은 ${cur.answer + 1}번 (${esc(cur.options[cur.answer])})입니다.`}</strong>
            ${cur.tag ? `<span class="badge badge-primary">${esc(cur.tag)}</span>` : ""}
          </div>
          <div>${esc(cur.explanation)}</div>
        </div>
      `;
    }

    appEl.innerHTML = `
      <div class="quiz-shell">
        <div class="quiz-status-bar">
          <div>
            <strong style="font-size:14px;">🔁 오답 집중 복습</strong>
            <div style="font-size:12px; color:var(--text-muted);">${esc(rq.unitTitle)}</div>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${progressPct}%"></div></div>
          <span class="badge badge-warning tabular">${rq.index + 1} / ${total}</span>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-retry-back-result">결과로 돌아가기</button>
        </div>

        <div class="question-card">
          <div class="question-meta">
            <span class="badge badge-danger">오답 복습 ${rq.index + 1}</span>
            <span style="font-size:12.5px; color:var(--text-muted);">보기 순서가 새로 섞였습니다</span>
          </div>
          <h2 class="question-prompt">${esc(cur.prompt)}</h2>
          ${cur.sentence ? `<p class="question-sub">${esc(cur.sentence)}</p>` : ""}
          <div class="options-list">${optsHtml}</div>
          ${feedbackHtml}
          <div class="quiz-actions">
            ${
              rq.locked
                ? `<button type="button" class="btn btn-teal btn-lg" id="btn-retry-next">
                     ${isLast ? "오답 복습 마침 →" : "다음 오답 문제 →"} <span class="kbd-hint">Enter ↵</span>
                   </button>`
                : `<span style="font-size:13px; color:var(--text-muted); align-self:center;">키보드 <span class="kbd-hint dark">1</span>~<span class="kbd-hint dark">4</span> 로도 선택할 수 있어요.</span>`
            }
          </div>
        </div>
      </div>
    `;
  }

  function renderStudentResult() {
    const res = ui.lastResult;
    const sub = res.submission;
    const acc = Store.getAccuracy(sub);
    const isTreasure = res.mode === "treasure";

    // 오답 문법 태그별 요약 & 중복 제거 오답 수 계산
    const wrongByTag = new Map();
    const uniqueWrongIds = new Set();
    res.reviewRows.forEach((row) => {
      if (!row.isCorrect) {
        uniqueWrongIds.add(row.questionId);
        const tagKey = row.tag || "핵심 문항";
        wrongByTag.set(tagKey, (wrongByTag.get(tagKey) || 0) + 1);
      }
    });
    const weaknessEntries = Array.from(wrongByTag.entries()).sort((a, b) => b[1] - a[1]);
    const weaknessHtml = weaknessEntries.length
      ? `<div class="weakness-box">
          <div class="flex-row" style="justify-content:space-between;">
            <div>
              <strong style="font-size:15px; color:#9a3412;">📌 내 취약 문법 요약</strong>
              <div style="font-size:13px; color:#9a3412; opacity:0.85;">아래 영역을 한 번 더 복습하면 다음 판에서 훨씬 유리해요!</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="btn-start-retry">
              🔁 틀린 문제만 다시 풀기 (${uniqueWrongIds.size}문항)
            </button>
          </div>
          <div class="weakness-chips">
            ${weaknessEntries
              .map(([tag, cnt]) => `<span class="weakness-chip">${esc(tag)} · ${cnt}회 오답</span>`)
              .join("")}
          </div>
        </div>`
      : res.reviewRows.length
        ? `<div class="tip-banner">
            <div>
              <strong>🌟 완벽한 정확도! 틀린 문항이 하나도 없어요.</strong>
              <p>모든 개념을 정확히 이해했습니다. 다른 단원에도 도전해 보세요!</p>
            </div>
          </div>`
        : "";

    const reviewHtml = res.reviewRows.length
      ? res.reviewRows
          .map((row, idx) => {
            const ok = row.isCorrect;
            return `
              <div class="review-item ${ok ? "is-right" : "is-wrong"}">
                <div class="flex-row" style="justify-content: space-between;">
                  <strong>Q${idx + 1}. ${esc(row.tag || "")}</strong>
                  <span class="badge ${ok ? "badge-success" : "badge-danger"}">${ok ? "정답" : "오답"}</span>
                </div>
                <div style="font-size:14.5px; font-weight:700;">${esc(row.sentence || row.prompt)}</div>
                <div style="font-size:13.5px; color:var(--text-secondary);">
                  내 답: <strong>${esc(row.options[row.picked] ?? "-")}</strong> · 정답:
                  <strong>${esc(row.options[row.answer])}</strong>
                </div>
                <div style="font-size:13px; color:var(--text-muted);">${esc(row.explanation)}</div>
              </div>
            `;
          })
          .join("")
      : `<div class="empty-state">푼 문항이 없습니다.</div>`;

    const gameBoardHtml = isTreasure
      ? `<div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">💎 보물상자 최종 골드 순위</h2>
              <p class="card-subtitle">체험 모드에서는 가상 라이벌과 대결하며, 실제 배포 시 반 친구들과 실시간으로 겨룹니다.</p>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>순위</th><th>이름</th><th>최종 골드</th></tr></thead>
              <tbody>
                ${res.gameStandings
                  .map(
                    (s, i) => `
                      <tr style="${s.isMe ? "background:#fffbeb;" : ""}">
                        <td><span class="rank-num ${i < 3 ? `top-${i + 1}` : ""}">${i + 1}</span></td>
                        <td><strong>${esc(s.name)}${s.isMe ? " (나)" : " (가상)"}</strong></td>
                        <td class="tabular"><strong>💎 ${s.gold.toLocaleString()}G</strong></td>
                      </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>`
      : "";

    appEl.innerHTML = `
      <div class="quiz-shell">
        <div class="result-hero">
          <div class="result-rank">
            ${
              isTreasure
                ? `💎 보물상자 게임 <strong>${res.gameRank}위</strong> · 교실 정확도 기준 ${res.myRank}위`
                : `🏆 전체 ${res.totalStudents}명 중 <strong>${res.myRank}위</strong> (정확도 우선 기준)`
            }
          </div>
          <p class="result-score">${isTreasure ? `${sub.gold.toLocaleString()}G` : `${sub.correctCount} / ${sub.totalCount}`}</p>
          <p style="margin:6px 0 0; color:var(--text-secondary); font-size:15px;">
            ${esc(sub.className)} ${esc(sub.studentName)} (${esc(sub.team)}) · ${esc(res.unitTitle)}
          </p>

          <div class="result-stats">
            <div class="result-stat-box">
              <small>학습 정확도</small>
              <strong>${acc}% (${sub.correctCount}/${sub.totalCount})</strong>
            </div>
            <div class="result-stat-box">
              <small>${isTreasure ? "열어본 상자 수" : "풀이 시간"}</small>
              <strong>${isTreasure ? `${res.chestsOpened}개` : Store.formatTime(sub.elapsedSec)}</strong>
            </div>
            <div class="result-stat-box">
              <small>${isTreasure ? "최고 연속 정답" : "종합 점수"}</small>
              <strong>${isTreasure ? `${res.maxStreak}연속` : `${Store.getCompositeScore(sub)}점`}</strong>
            </div>
          </div>
        </div>

        ${gameBoardHtml}
        ${weaknessHtml}

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">문항별 오답 복습</h2>
              <p class="card-subtitle">게임 중 틀렸던 문항도 바로 해설로 복습하세요.</p>
            </div>
          </div>
          <div class="q-list">${reviewHtml}</div>

          <div class="mt-20 flex-row" style="justify-content: space-between;">
            <button type="button" class="btn btn-secondary" id="btn-retry-entry">다른 단원 풀기 / 다시 도전</button>
            ${
              isStudentOnly
                ? ""
                : `<button type="button" class="btn btn-primary teacher-only-el" data-nav="teacher">교사용 순위표에서 확인 →</button>`
            }
          </div>
        </div>
      </div>
    `;
  }

  // ------------------------------
  // TEACHER VIEW
  // ------------------------------
  function renderTeacherAuthGate() {
    const isSignup = !ui.auth.hasAnyTeacher || ui.auth.mode === "signup";
    const loggedNonTeacher = ui.auth.user && !ui.auth.isTeacher;

    appEl.innerHTML = `
      <div class="auth-card">
        <div class="flex-row" style="justify-content:space-between; margin-bottom:12px;">
          <span class="badge badge-primary">🔐 교사용 보안 인증</span>
          <span class="cloud-pill">Supabase 연결됨</span>
        </div>
        ${
          ui.auth.checking
            ? `<h1>인증 상태 확인 중...</h1><p>잠시만 기다려 주세요.</p>`
            : loggedNonTeacher
              ? `<h1>교사 권한이 없는 계정입니다</h1>
                 <p>현재 로그인된 계정(<strong>${esc(ui.auth.user.email)}</strong>)에는 교사 권한이 없습니다. 등록된 교사 계정으로 다시 로그인해 주세요.</p>
                 <button type="button" class="btn btn-secondary" id="btn-teacher-logout">로그아웃</button>`
              : `<h1>${!ui.auth.hasAnyTeacher ? "최초 교사 계정 등록 (1회)" : isSignup ? "교사 계정 만들기" : "교사용 로그인"}</h1>
                 <p>${
                   !ui.auth.hasAnyTeacher
                     ? "가장 먼저 가입하는 선생님 계정 1개만 교사 권한을 갖게 됩니다. 이후 다른 사람이 가입해도 교사 화면에 들어올 수 없습니다."
                     : "문항 관리, 게임 규칙 설정, 학생 순위표 확인은 로그인한 교사만 접근할 수 있습니다."
                 }</p>
                 ${ui.auth.error ? `<div class="feedback-box bad" style="margin:0 0 14px;">${esc(ui.auth.error)}</div>` : ""}
                 <form id="teacher-auth-form" style="display:flex; flex-direction:column; gap:12px;">
                   <div class="field">
                     <label for="auth-email">교사 이메일</label>
                     <input id="auth-email" class="input" type="email" placeholder="teacher@example.com" required />
                   </div>
                   <div class="field">
                     <label for="auth-pw">비밀번호 (6자 이상)</label>
                     <input id="auth-pw" class="input" type="password" minlength="6" placeholder="••••••" required />
                   </div>
                   <button type="submit" class="btn btn-primary btn-lg" ${ui.auth.busy ? "disabled" : ""}>
                     ${ui.auth.busy ? "처리 중..." : isSignup ? "교사 계정 등록하고 시작" : "교사용 대시보드 로그인"}
                   </button>
                 </form>
                 ${
                   ui.auth.hasAnyTeacher
                     ? ""
                     : `<div class="mt-12" style="text-align:center;">
                          <button type="button" class="btn btn-ghost btn-sm" id="btn-toggle-auth-mode">
                            ${isSignup ? "이미 계정이 있다면 로그인하기" : "최초 교사 계정 등록하기"}
                          </button>
                        </div>`
                 }`
        }
      </div>
    `;
  }

  function renderTeacher() {
    if (hasCloud && ui.cloudReady && (!ui.auth.isTeacher || ui.auth.checking)) {
      renderTeacherAuthGate();
      return;
    }

    const tabBtn = (id, label) =>
      `<button type="button" class="tab-btn ${ui.teacherTab === id ? "active" : ""}" data-tab="${id}">${label}</button>`;

    let body = "";
    if (ui.teacherTab === "leaderboard") body = renderTeacherLeaderboard();
    else if (ui.teacherTab === "teams") body = renderTeacherTeams();
    else if (ui.teacherTab === "progress") body = renderTeacherProgress();
    else if (ui.teacherTab === "quizzes") body = renderTeacherQuizzes();
    else body = renderTeacherSettings();

    appEl.innerHTML = `
      <div class="flex-row" style="justify-content: space-between; margin-bottom: 14px;">
        <div>
          <div class="flex-row" style="margin-bottom:4px;">
            <h1 style="margin:0; font-size:24px; font-weight:800;">교사용 관리 대시보드</h1>
            <span class="cloud-pill ${hasCloud && ui.cloudReady ? "" : "offline"}">
              ${hasCloud && ui.cloudReady ? "☁️ Supabase 실시간 연동" : "💾 로컬 모드"}
            </span>
          </div>
          <p style="margin:4px 0 0; font-size:14px; color:var(--text-muted);">
            학생 제출 현황, 속도·정확도 순위, 모둠 집계, 진도·과제 체크, 게임 규칙을 한 곳에서 관리합니다.
          </p>
        </div>
        <div class="teacher-actions">
          <span class="live-dot">실시간 동기화 중</span>
          <button type="button" class="btn btn-teal btn-sm" id="btn-open-projector">📺 프로젝터 관전</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-export-csv">순위표 CSV</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-backup-json">전체 백업(JSON)</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-restore-json">백업 복원</button>
          ${ui.auth.user ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-teacher-logout">로그아웃</button>` : ""}
          <input type="file" id="restore-file-input" accept=".json,application/json" style="display:none;" />
        </div>
      </div>

      <div class="mb-12">${renderRuleSummaryBar(ui.teacherTab !== "settings")}</div>

      <div class="teacher-tabs" role="tablist">
        ${tabBtn("leaderboard", "🏆 실시간 순위표 · 오답 분석")}
        ${tabBtn("teams", "👥 모둠별 집계 (확장 미리보기)")}
        ${tabBtn("progress", "📋 진도 · 과제 체크")}
        ${tabBtn("quizzes", "✏️ 퀴즈 문항 관리")}
        ${tabBtn("settings", "🎮 수업 · 게임 설정")}
      </div>

      ${body}
      ${ui.projectorOpen ? renderProjectorOverlay() : ""}
    `;
  }

  function renderProjectorOverlay() {
    const { unitId, className, sortMode } = ui.filters;
    const ranked = buildRankList(unitId, className, sortMode);
    const unitTitle = unitId === "all" ? "전체 단원 통합" : getUnitById(unitId).title;

    const unitOpts = [
      ...state.units.map(
        (u) => `<option value="${esc(u.id)}" ${unitId === u.id ? "selected" : ""}>${esc(unitShortLabel(u))}</option>`
      ),
      `<option value="all" ${unitId === "all" ? "selected" : ""}>전체 단원</option>`,
    ].join("");

    const classOpts = [
      `<option value="all" ${className === "all" ? "selected" : ""}>전체 반</option>`,
      ...state.classes.map(
        (c) => `<option value="${esc(c)}" ${className === c ? "selected" : ""}>${esc(c)}</option>`
      ),
    ].join("");

    let contentHtml = "";
    if (ui.projectorTab === "teams") {
      const teamStats = state.teams
        .map((team) => {
          const members = ranked.filter((s) => s.team === team);
          const avgAcc = members.length
            ? Math.round(members.reduce((sum, s) => sum + Store.getAccuracy(s), 0) / members.length)
            : 0;
          const totalGold = members.reduce((sum, s) => sum + (s.gold || 0), 0);
          const avgSec = members.length
            ? Math.round(members.reduce((sum, s) => sum + s.elapsedSec, 0) / members.length)
            : 0;
          return { team, count: members.length, avgAcc, totalGold, avgSec };
        })
        .sort((a, b) => {
          if (sortMode === "gold") {
            if (b.totalGold !== a.totalGold) return b.totalGold - a.totalGold;
          }
          if (b.avgAcc !== a.avgAcc) return b.avgAcc - a.avgAcc;
          return a.avgSec - b.avgSec;
        });

      const maxMetric =
        sortMode === "gold"
          ? Math.max(100, ...teamStats.map((t) => t.totalGold))
          : 100;

      contentHtml = `
        <div class="projector-panel">
          <div class="proj-race-list">
            ${teamStats
              .map((t, idx) => {
                const metricVal = sortMode === "gold" ? t.totalGold : t.avgAcc;
                const widthPct = t.count ? Math.max(8, Math.round((metricVal / maxMetric) * 100)) : 0;
                const isLead = idx === 0 && t.count > 0;
                return `
                  <div class="proj-race-row ${isLead ? "lead" : ""}">
                    <div class="proj-race-head">
                      <span>${isLead ? "👑 " : `${idx + 1}위 · `}${esc(t.team)} <small style="font-size:14px; color:#94a3b8; font-weight:600;">(${t.count}명 응시)</small></span>
                      <span class="tabular" style="color:${isLead ? "#fde68a" : "#e2e8f0"};">
                        ${
                          sortMode === "gold"
                            ? `💎 ${t.totalGold.toLocaleString()}G · 평균 ${t.avgAcc}%`
                            : `평균 ${t.avgAcc}% · ⏱ ${t.count ? Store.formatTime(t.avgSec) : "-"}`
                        }
                      </span>
                    </div>
                    <div class="proj-race-track">
                      <div class="proj-race-fill" style="width:${widthPct}%"></div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `;
    } else {
      const podiumHtml = ranked.slice(0, 3).length
        ? `<div class="projector-podium">
            ${ranked
              .slice(0, 3)
              .map((s, idx) => {
                const medal = idx === 0 ? "🥇 1위" : idx === 1 ? "🥈 2위" : "🥉 3위";
                return `
                  <div class="proj-podium-card r${idx + 1}">
                    <div style="font-size:18px; font-weight:800;">${medal}</div>
                    <div class="proj-podium-name">${esc(s.studentName)}</div>
                    <div style="font-size:15px; color:#cbd5e1;">${esc(s.className)} · ${esc(s.team)}</div>
                    <div class="proj-podium-score">
                      ${
                        sortMode === "gold"
                          ? `💎 ${(s.gold || 0).toLocaleString()}G · ${Store.getAccuracy(s)}%`
                          : `${Store.getAccuracy(s)}% (${s.correctCount}/${s.totalCount}) · ⏱ ${Store.formatTime(s.elapsedSec)}`
                      }
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>`
        : "";

      const rowsHtml = ranked.length
        ? ranked
            .slice(0, 12)
            .map(
              (s, idx) => `
                <tr>
                  <td class="tabular"><strong>${idx + 1}</strong></td>
                  <td><strong>${esc(s.studentName)}</strong></td>
                  <td>${esc(s.className)} · ${esc(s.team)}</td>
                  <td class="tabular">${s.correctCount}/${s.totalCount} (${Store.getAccuracy(s)}%)</td>
                  <td class="tabular">${Store.formatTime(s.elapsedSec)}</td>
                  <td class="tabular" style="color:#fde68a; font-weight:800;">${s.mode === "treasure" ? `💎 ${(s.gold || 0).toLocaleString()}G` : "-"}</td>
                </tr>`
            )
            .join("")
        : `<tr><td colspan="6" style="text-align:center; padding:36px; color:#94a3b8;">아직 제출한 학생이 없습니다.</td></tr>`;

      contentHtml = `
        ${podiumHtml}
        <div class="projector-panel">
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>순위</th><th>이름</th><th>반 · 모둠</th><th>정확도</th><th>풀이 시간</th><th>보물상자 골드</th></tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    return `
      <div class="projector-overlay" role="dialog" aria-label="교실 프로젝터 관전 화면">
        <div class="projector-header">
          <div>
            <div class="flex-row" style="margin-bottom:6px;">
              <span class="live-dot">실시간 자동 갱신</span>
              <span class="badge badge-primary">${esc(unitTitle)}</span>
            </div>
            <h1 class="projector-title">🏆 ClassQuest 실시간 교실 현황판</h1>
          </div>

          <div class="projector-controls">
            <div class="projector-tab-group">
              <button type="button" class="projector-tab ${ui.projectorTab === "individual" ? "active" : ""}" data-proj-tab="individual">🏆 개인 순위</button>
              <button type="button" class="projector-tab ${ui.projectorTab === "teams" ? "active" : ""}" data-proj-tab="teams">👥 모둠 레이스</button>
            </div>
            <select id="proj-unit" class="projector-select">${unitOpts}</select>
            <select id="proj-class" class="projector-select">${classOpts}</select>
            <select id="proj-sort" class="projector-select">
              <option value="accuracy_first" ${sortMode === "accuracy_first" ? "selected" : ""}>정확도→속도 순</option>
              <option value="gold" ${sortMode === "gold" ? "selected" : ""}>보물상자 골드 순</option>
              <option value="composite" ${sortMode === "composite" ? "selected" : ""}>종합 점수 순</option>
            </select>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-proj-fullscreen">⛶ 전체화면</button>
            <button type="button" class="btn btn-danger-soft btn-sm" id="btn-close-projector">닫기 (ESC)</button>
          </div>
        </div>

        ${contentHtml}
      </div>
    `;
  }

  function renderTeacherSettings() {
    const gs = getGameSettings();
    const classChips = state.classes
      .map(
        (c) => `
          <span class="tag-chip">
            ${esc(c)}
            ${
              state.classes.length > 1
                ? `<button type="button" class="tag-chip-del" data-del-class="${esc(c)}" title="반 삭제">×</button>`
                : ""
            }
          </span>`
      )
      .join("");
    const teamChips = state.teams
      .map(
        (t) => `
          <span class="tag-chip">
            ${esc(t)}
            ${
              state.teams.length > 1
                ? `<button type="button" class="tag-chip-del" data-del-team="${esc(t)}" title="모둠 삭제">×</button>`
                : ""
            }
          </span>`
      )
      .join("");

    const rosterRows = state.roster.length
      ? state.roster
          .map(
            (st) => `
              <tr>
                <td><span class="badge badge-muted">${esc(st.className)}</span></td>
                <td class="tabular">${st.number}</td>
                <td><strong>${esc(st.name)}</strong></td>
                <td>${esc(st.team)}</td>
                <td>
                  <button type="button" class="btn btn-danger-soft btn-sm" data-del-roster="${esc(st.id)}">삭제</button>
                </td>
              </tr>`
          )
          .join("")
      : `<tr><td colspan="5" class="empty-state">등록된 학생이 없습니다. 위에서 추가하거나 학생이 퀴즈를 풀면 자동 등록됩니다.</td></tr>`;

    const studentUrl = new URL("student.html", window.location.href).href;
    const isHttp = studentUrl.startsWith("http://") || studentUrl.startsWith("https://");
    const qrUrl = isHttp
      ? `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(studentUrl)}`
      : "";

    return `
      <div class="share-box">
        <div class="qr-panel">
          ${qrUrl ? `<img class="qr-img" src="${qrUrl}" alt="학생용 퀴즈 접속 QR코드" />` : ""}
          <div>
            <strong>🔗 학생 배포 전용 화면 &amp; QR코드 (교사용 메뉴 숨김 · 서버 채점)</strong>
            <p>
              학생에게는 <code>${isHttp ? esc(studentUrl) : "student.html"}</code> 주소(또는 QR코드)만 안내하면 됩니다.
              <br/>정답은 Supabase 서버에서만 채점되어 학생이 개발자 도구(F12)를 열어도 정답을 볼 수 없습니다.
            </p>
          </div>
        </div>
        <div class="flex-row">
          <a href="student.html" target="_blank" rel="noopener" class="btn btn-teal btn-sm">학생 전용 화면 열기 ↗</a>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-copy-student-link">링크 복사</button>
        </div>
      </div>

      <div class="card mb-16">
        <div class="card-header">
          <div>
            <h2 class="card-title">🎮 학생 화면에 적용할 게임 규칙 (교사 전용 설정)</h2>
            <p class="card-subtitle">여기서 바꾼 설정은 저장되어 학생용 화면(<code>student.html</code>)에 즉시 적용됩니다.</p>
          </div>
        </div>

        <div class="settings-row">
          <div class="settings-label">
            <strong>플레이 모드</strong>
            <small>보물상자 게임(제한 시간) 또는 기본 퀴즈(단원 1회 풀이)</small>
          </div>
          <div class="game-mode-grid" style="min-width: 300px;">
            <button type="button" class="game-mode-card treasure ${gs.gameMode === "treasure" ? "selected" : ""}" style="padding:12px;" data-game-mode="treasure">
              <strong>💎 보물상자 게임</strong>
            </button>
            <button type="button" class="game-mode-card classic ${gs.gameMode === "classic" ? "selected" : ""}" style="padding:12px;" data-game-mode="classic">
              <strong>🎯 기본 퀴즈</strong>
            </button>
          </div>
        </div>

        ${
          gs.gameMode === "treasure"
            ? `<div class="settings-row">
                <div class="settings-label">
                  <strong>맛 선택 (이벤트 강도)</strong>
                  <small>순한맛은 골드·배수 보너스만, 매운맛은 훔치기·바꾸기·함정 포함</small>
                </div>
                <div class="pill-toggle-group">
                  <button type="button" class="pill-toggle-btn ${!gs.spicy ? "active" : ""}" data-spicy="false">🍯 순한맛</button>
                  <button type="button" class="pill-toggle-btn ${gs.spicy ? "active" : ""}" data-spicy="true">🌶 매운맛</button>
                </div>
              </div>

              <div class="settings-row">
                <div class="settings-label">
                  <strong>제한 시간</strong>
                  <small>보물상자 게임 1판 진행 시간</small>
                </div>
                <div class="pill-toggle-group">
                  <button type="button" class="pill-toggle-btn ${gs.durationSec === 120 ? "active" : ""}" data-duration="120">2분</button>
                  <button type="button" class="pill-toggle-btn ${gs.durationSec === 180 ? "active" : ""}" data-duration="180">3분</button>
                  <button type="button" class="pill-toggle-btn ${gs.durationSec === 300 ? "active" : ""}" data-duration="300">5분</button>
                </div>
              </div>

              <div class="settings-row">
                <div class="settings-label">
                  <strong>오답 골드 차감</strong>
                  <small>문제를 틀렸을 때 차감할 골드 기준 (최소 0G)</small>
                </div>
                <div class="pill-toggle-group">
                  <button type="button" class="pill-toggle-btn ${gs.wrongPenalty === "none" ? "active" : ""}" data-wrong-penalty="none">없음</button>
                  <button type="button" class="pill-toggle-btn ${gs.wrongPenalty === "20G" ? "active" : ""}" data-wrong-penalty="20G">-20G</button>
                  <button type="button" class="pill-toggle-btn ${gs.wrongPenalty === "10%" ? "active" : ""}" data-wrong-penalty="10%">-10%</button>
                  <button type="button" class="pill-toggle-btn ${gs.wrongPenalty === "20%" ? "active" : ""}" data-wrong-penalty="20%">-20%</button>
                </div>
              </div>

              ${
                gs.spicy
                  ? `<div class="settings-row">
                      <div class="settings-label">
                        <strong>친구 골드 훔치기 비율</strong>
                        <small>보물상자에서 '훔치기!' 당첨 시 가져올 비율</small>
                      </div>
                      <div class="pill-toggle-group">
                        <button type="button" class="pill-toggle-btn ${gs.stealPct === 0.1 ? "active" : ""}" data-steal-pct="0.1">10%</button>
                        <button type="button" class="pill-toggle-btn ${gs.stealPct === 0.15 ? "active" : ""}" data-steal-pct="0.15">15%</button>
                        <button type="button" class="pill-toggle-btn ${gs.stealPct === 0.2 ? "active" : ""}" data-steal-pct="0.2">20%</button>
                      </div>
                    </div>`
                  : ""
              }`
            : ""
        }

        <div class="settings-row">
          <div class="settings-label">
            <strong>문제 · 보기 순서 랜덤 섞기</strong>
            <small>보물상자 모드 반복 시에는 직전 정답 번호와 다르게 자동 재배치됩니다.</small>
          </div>
          <label class="flex-row" style="cursor:pointer; font-weight:700; font-size:14px;">
            <input type="checkbox" id="gs-shuffle" ${gs.shuffle ? "checked" : ""} />
            ${gs.shuffle ? "켜짐 (권장)" : "꺼짐"}
          </label>
        </div>
      </div>

      <div class="dash-split mb-16">
        <div class="card">
          <h2 class="card-title mb-12">반 · 모둠 구성 관리</h2>
          <div class="mb-16">
            <label style="display:block; font-size:13px; font-weight:700; color:var(--text-secondary); margin-bottom:8px;">반 목록</label>
            <div class="tag-chip-list mb-12">${classChips}</div>
            <div class="flex-row">
              <input id="new-class-input" class="input" style="max-width:180px;" type="text" placeholder="예: 3-3" />
              <button type="button" class="btn btn-secondary btn-sm" id="btn-add-class">반 추가</button>
            </div>
          </div>
          <div>
            <label style="display:block; font-size:13px; font-weight:700; color:var(--text-secondary); margin-bottom:8px;">모둠 목록</label>
            <div class="tag-chip-list mb-12">${teamChips}</div>
            <div class="flex-row">
              <input id="new-team-input" class="input" style="max-width:180px;" type="text" placeholder="예: 5모둠" />
              <button type="button" class="btn btn-secondary btn-sm" id="btn-add-team">모둠 추가</button>
            </div>
          </div>
        </div>

        <div class="card">
          <h2 class="card-title mb-12">학생 명단 추가 (${state.roster.length}명)</h2>
          <div class="form-grid-3 mb-12">
            <select id="nr-class" class="select">
              ${state.classes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}
            </select>
            <select id="nr-team" class="select">
              ${state.teams.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("")}
            </select>
            <input id="nr-name" class="input" type="text" placeholder="이름" />
          </div>
          <button type="button" class="btn btn-primary btn-sm mb-16" id="btn-add-roster">학생 명단에 추가</button>
          <div class="table-wrap" style="max-height:240px; overflow-y:auto;">
            <table>
              <thead><tr><th>반</th><th>번호</th><th>이름</th><th>모둠</th><th>관리</th></tr></thead>
              <tbody>${rosterRows}</tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="danger-zone">
        <div>
          <strong>🧹 실제 수업 시작 준비 (가짜 기록만 비우기)</strong>
          <p>단원·문항·게임 규칙 설정은 그대로 유지하고, 테스트용 <strong>학생 명단 · 제출 기록 · 수동 과제 체크</strong>만 깨끗하게 비웁니다.</p>
        </div>
        <div class="flex-row">
          <button type="button" class="btn btn-danger-soft btn-sm" id="btn-clear-records">학생·제출 기록 비우기</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-demo">초기 샘플로 복원</button>
        </div>
      </div>
    `;
  }

  function renderTeacherLeaderboard() {
    const { unitId, className, sortMode } = ui.filters;
    const ranked = buildRankList(unitId, className, sortMode);
    const allInScope = getFilteredSubmissions(unitId, className);
    const totalRoster = state.roster.filter((r) => className === "all" || r.className === className).length;
    const avgAcc = ranked.length
      ? Math.round(ranked.reduce((sum, s) => sum + Store.getAccuracy(s), 0) / ranked.length)
      : 0;
    const avgSec = ranked.length
      ? Math.round(ranked.reduce((sum, s) => sum + s.elapsedSec, 0) / ranked.length)
      : 0;
    const fastest = ranked.length ? Math.min(...ranked.map((s) => s.elapsedSec)) : 0;

    const unitOpts = [
      ...state.units.map(
        (u) => `<option value="${esc(u.id)}" ${unitId === u.id ? "selected" : ""}>${esc(u.title)}</option>`
      ),
      `<option value="all" ${unitId === "all" ? "selected" : ""}>전체 단원 통합</option>`,
    ].join("");

    const classOpts = [
      `<option value="all" ${className === "all" ? "selected" : ""}>전체 반</option>`,
      ...state.classes.map(
        (c) => `<option value="${esc(c)}" ${className === c ? "selected" : ""}>${esc(c)}</option>`
      ),
    ].join("");

    const podiumHtml = ranked.slice(0, 3).length
      ? `<div class="podium-grid">
          ${ranked
            .slice(0, 3)
            .map((s, idx) => {
              const medal = idx === 0 ? "🥇 1위" : idx === 1 ? "🥈 2위" : "🥉 3위";
              return `
                <div class="podium-card rank-${idx + 1}">
                  <div class="podium-medal">${medal}</div>
                  <div class="podium-name">${esc(s.studentName)}</div>
                  <div class="podium-meta">${esc(s.className)} · ${esc(s.team)}</div>
                  <div class="podium-stats">
                    <span>정확도 ${Store.getAccuracy(s)}% (${s.correctCount}/${s.totalCount})</span>
                    <span>⏱ ${Store.formatTime(s.elapsedSec)}</span>
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>`
      : "";

    const rowsHtml = ranked.length
      ? ranked
          .map((s, idx) => {
            const rank = idx + 1;
            const unit = getUnitById(s.unitId);
            const acc = Store.getAccuracy(s);
            return `
              <tr>
                <td><span class="rank-num ${rank <= 3 ? `top-${rank}` : ""}">${rank}</span></td>
                <td><strong>${esc(s.studentName)}</strong></td>
                <td><span class="badge badge-muted">${esc(s.className)}</span></td>
                <td>${esc(s.team)}</td>
                ${unitId === "all" ? `<td style="font-size:13px; color:var(--text-secondary);">${esc(unitShortLabel(unit))}</td>` : ""}
                <td class="tabular">
                  <span class="badge ${acc >= 80 ? "badge-success" : acc >= 60 ? "badge-warning" : "badge-danger"}">
                    ${s.correctCount}/${s.totalCount} (${acc}%)
                  </span>
                  ${s.mode === "treasure" ? `<span class="badge badge-warning" style="margin-left:4px;">💎 ${(s.gold || 0).toLocaleString()}G</span>` : ""}
                </td>
                <td class="tabular"><strong>${Store.formatTime(s.elapsedSec)}</strong></td>
                <td class="tabular">${Store.getCompositeScore(s)}점</td>
              </tr>
            `;
          })
          .join("")
      : `<tr><td colspan="8" class="empty-state">아직 제출 기록이 없습니다. 학생용 탭에서 퀴즈를 풀어보세요!</td></tr>`;

    // 오답률 높은 문항 계산
    const wrongCounts = new Map();
    const targetUnits = unitId === "all" ? state.units : [getUnitById(unitId)];
    const questionLookup = new Map();
    targetUnits.forEach((u) => {
      u.questions.forEach((q) => questionLookup.set(q.id, { q, unitLabel: unitShortLabel(u) }));
    });
    allInScope.forEach((sub) => {
      (sub.wrongQuestionIds || []).forEach((qid) => {
        if (questionLookup.has(qid)) {
          wrongCounts.set(qid, (wrongCounts.get(qid) || 0) + 1);
        }
      });
    });

    const topWrong = Array.from(wrongCounts.entries())
      .map(([qid, count]) => ({
        qid,
        count,
        rate: allInScope.length ? Math.round((count / allInScope.length) * 100) : 0,
        info: questionLookup.get(qid),
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);

    const wrongHtml = topWrong.length
      ? `<div class="bar-list">
          ${topWrong
            .map(
              (item) => `
                <div class="bar-item">
                  <small>
                    <span><strong>[${esc(item.info.unitLabel)}] ${esc(item.info.q.tag)}</strong></span>
                    <span class="tabular" style="color:var(--danger); font-weight:700;">오답 ${item.count}명 (${item.rate}%)</span>
                  </small>
                  <div style="font-size:13px; margin-bottom:6px; color:var(--text);">
                    ${esc(item.info.q.sentence || item.info.q.prompt)}
                  </div>
                  <div class="bar-track">
                    <div class="bar-fill" style="width:${Math.min(100, item.rate)}%"></div>
                  </div>
                </div>
              `
            )
            .join("")}
        </div>`
      : `<div class="empty-state">틀린 문항이 아직 없거나 제출 데이터가 부족합니다.</div>`;

    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <small>응시 학생 수</small>
          <strong>${ranked.length}명</strong>
          <span>전체 명단 ${totalRoster}명 기준</span>
        </div>
        <div class="kpi-card">
          <small>평균 정확도</small>
          <strong>${avgAcc}%</strong>
          <span>${unitId === "all" ? "전체 단원" : esc(unitShortLabel(getUnitById(unitId)))}</span>
        </div>
        <div class="kpi-card">
          <small>평균 풀이 시간</small>
          <strong>${Store.formatTime(avgSec)}</strong>
          <span>제출 기록 ${allInScope.length}건 기준</span>
        </div>
        <div class="kpi-card">
          <small>최단 풀이 시간</small>
          <strong>${fastest ? Store.formatTime(fastest) : "-"}</strong>
          <span>동점 시 빠른 순 우선</span>
        </div>
      </div>

      <div class="card mb-16">
        <div class="filter-bar">
          <div class="filter-group">
            <select id="f-unit" class="select">${unitOpts}</select>
            <select id="f-class" class="select">${classOpts}</select>
          </div>
          <div class="filter-group">
            <span style="font-size:13px; font-weight:700; color:var(--text-secondary);">정렬 기준:</span>
            <select id="f-sort" class="select">
              <option value="accuracy_first" ${sortMode === "accuracy_first" ? "selected" : ""}>정확도 우선 → 빠른 순</option>
              <option value="composite" ${sortMode === "composite" ? "selected" : ""}>종합 점수 (정확도+속도)</option>
              <option value="gold" ${sortMode === "gold" ? "selected" : ""}>보물상자 골드 순</option>
            </select>
          </div>
        </div>

        ${podiumHtml}

        <div class="dash-split">
          <div>
            <h3 style="margin:0 0 10px; font-size:15px; font-weight:800;">전체 학생 순위 (학생별 최고 기록)</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>순위</th>
                    <th>이름</th>
                    <th>반</th>
                    <th>모둠</th>
                    ${unitId === "all" ? "<th>단원</th>" : ""}
                    <th>정답 / 정확도</th>
                    <th>풀이 시간</th>
                    <th>종합 점수</th>
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>
          </div>

          <div class="card" style="background:var(--surface-muted); box-shadow:none;">
            <h3 style="margin:0 0 4px; font-size:15px; font-weight:800;">🔥 많이 틀린 문항 Top 4</h3>
            <p style="margin:0 0 14px; font-size:12.5px; color:var(--text-muted);">
              수업 시간에 바로 다시 짚고 넘어갈 개념을 찾으세요.
            </p>
            ${wrongHtml}
          </div>
        </div>
      </div>
    `;
  }

  function renderTeacherTeams() {
    const unitId = ui.filters.unitId;
    const className = ui.filters.className;
    const ranked = buildRankList(unitId, className, "accuracy_first");

    const unitOpts = [
      ...state.units.map(
        (u) => `<option value="${esc(u.id)}" ${unitId === u.id ? "selected" : ""}>${esc(u.title)}</option>`
      ),
      `<option value="all" ${unitId === "all" ? "selected" : ""}>전체 단원 통합</option>`,
    ].join("");

    const teamStats = state.teams
      .map((team) => {
        const members = ranked.filter((s) => s.team === team);
        const avgAcc = members.length
          ? Math.round(members.reduce((sum, s) => sum + Store.getAccuracy(s), 0) / members.length)
          : 0;
        const avgSec = members.length
          ? Math.round(members.reduce((sum, s) => sum + s.elapsedSec, 0) / members.length)
          : 0;
        const avgComp = members.length
          ? Math.round((members.reduce((sum, s) => sum + Store.getCompositeScore(s), 0) / members.length) * 10) / 10
          : 0;
        return { team, count: members.length, avgAcc, avgSec, avgComp, members };
      })
      .sort((a, b) => {
        if (b.count === 0 && a.count > 0) return -1;
        if (a.count === 0 && b.count > 0) return 1;
        if (b.avgAcc !== a.avgAcc) return b.avgAcc - a.avgAcc;
        return a.avgSec - b.avgSec;
      });

    const cardsHtml = teamStats
      .map((t, idx) => {
        const isFirst = idx === 0 && t.count > 0;
        return `
          <div class="team-card ${isFirst ? "first" : ""}">
            <div class="flex-row" style="justify-content:space-between;">
              <strong style="font-size:18px;">${isFirst ? "🏆 " : ""}${esc(t.team)}</strong>
              <span class="badge ${t.count > 0 ? "badge-primary" : "badge-muted"}">${idx + 1}위</span>
            </div>
            <div style="font-size:13px; color:var(--text-muted);">응시 ${t.count}명</div>
            <div class="tabular" style="font-size:22px; font-weight:800; color:var(--text);">
              ${t.count ? `평균 ${t.avgAcc}%` : "기록 없음"}
            </div>
            <div class="tabular" style="font-size:13.5px; color:var(--text-secondary);">
              평균 시간: <strong>${t.count ? Store.formatTime(t.avgSec) : "-"}</strong> · 종합 ${t.avgComp}점
            </div>
            <div style="font-size:12.5px; color:var(--text-muted);">
              ${t.members.length ? t.members.map((m) => esc(m.studentName)).join(", ") : "아직 제출한 모둠원 없음"}
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">모둠별 평균 순위 (모둠 대결 앱 확장 기반)</h2>
            <p class="card-subtitle">학생 제출 기록에 모둠 태그가 포함되어 있어, 추후 실시간 모둠 릴레이/골든벨 모드로 바로 확장할 수 있습니다.</p>
          </div>
          <select id="f-unit" class="select">${unitOpts}</select>
        </div>

        <div class="team-grid">${cardsHtml}</div>

        <div class="tip-banner">
          <div>
            <strong>🚀 나중에 모둠용 앱으로 키우는 아이디어</strong>
            <p>① 모둠 대표 1명 대신 전원 제출 시 <strong>모둠 평균 완료 속도 + 정확도</strong> 대결 · ② 릴레이 문제(앞사람이 맞혀야 다음 문제 열림) · ③ 교사용 큰 화면 실시간 팀 막대그래프</p>
          </div>
        </div>
      </div>
    `;
  }

  function renderTeacherProgress() {
    const unitCards = state.units
      .map((u) => {
        const classBadges = state.classes
          .map((c) => {
            const st = u.progressByClass[c] || "planned";
            return `
              <button type="button" class="status-btn ${st}" data-cycle-prog="${esc(u.id)}|${esc(c)}" title="클릭하여 상태 변경">
                ${esc(c)}: ${statusLabel(st)}
              </button>
            `;
          })
          .join("");
        return `
          <div class="unit-prog-card">
            <div class="flex-row" style="justify-content:space-between;">
              <span class="badge badge-primary">${esc(unitShortLabel(u))}</span>
              <button type="button" class="btn btn-sm ${u.isOpen ? "btn-teal" : "btn-secondary"}" data-toggle-open="${esc(u.id)}">
                ${u.isOpen ? "학생 공개 중" : "비공개"}
              </button>
            </div>
            <strong style="font-size:15.5px;">${esc(u.title)}</strong>
            <div class="flex-row">${classBadges}</div>
            <div style="font-size:12.5px; color:var(--text-muted);">메모: ${esc(u.memo || "없음")}</div>
          </div>
        `;
      })
      .join("");

    const matrixRows = state.roster
      .map((st) => {
        const cells = state.units
          .map((u) => {
            const best = buildRankList(u.id, st.className, "accuracy_first").find(
              (s) => s.studentName === st.name
            );
            const manualKey = `${st.className}|${st.name}|${u.id}`;
            const manual = state.manualAssignments[manualKey];

            if (best) {
              return `<td>
                <span class="cell-toggle done" style="display:inline-block; cursor:default;">
                  완료 ${best.correctCount}/${best.totalCount} · ${best.elapsedSec}s
                </span>
              </td>`;
            }
            const mState = manual || "missing";
            return `<td>
              <button type="button" class="cell-toggle ${mState}" data-cycle-assign="${esc(manualKey)}" title="클릭하여 과제 상태 전환">
                ${manualLabel(mState)}
              </button>
            </td>`;
          })
          .join("");
        return `
          <tr>
            <td><span class="badge badge-muted">${esc(st.className)}</span></td>
            <td class="tabular">${st.number}</td>
            <td><strong>${esc(st.name)}</strong></td>
            <td>${esc(st.team)}</td>
            ${cells}
          </tr>
        `;
      })
      .join("");

    return `
      <div class="card mb-16">
        <div class="card-header">
          <div>
            <h2 class="card-title">반별 단원 진도 보드</h2>
            <p class="card-subtitle">반 상태 버튼을 클릭하면 [예정 → 진행 중 → 완료] 순서로 바뀝니다.</p>
          </div>
        </div>
        <div class="unit-progress-grid">${unitCards}</div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">학생별 과제 제출 체크표</h2>
            <p class="card-subtitle">퀴즈를 푼 학생은 자동으로 <strong>완료(점수·시간)</strong> 표시되며, 미응시 셀을 클릭해 [미제출 → 지각 제출 → 수동 완료]로 관리할 수 있습니다.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>반</th>
                <th>번호</th>
                <th>이름</th>
                <th>모둠</th>
                ${state.units.map((u) => `<th>${esc(unitShortLabel(u))}</th>`).join("")}
              </tr>
            </thead>
            <tbody>${matrixRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderTeacherQuizzes() {
    const unit = getUnitById(ui.editorUnitId);
    const unitOpts = state.units
      .map((u) => `<option value="${esc(u.id)}" ${unit.id === u.id ? "selected" : ""}>${esc(u.title)}</option>`)
      .join("");

    const listHtml = unit.questions
      .map(
        (q, idx) => `
          <div class="q-item">
            <div class="q-item-head">
              <div class="flex-row">
                <span class="badge badge-primary">Q${idx + 1}</span>
                <span class="badge badge-muted">${esc(q.tag || "일반")}</span>
              </div>
              <button type="button" class="btn btn-danger-soft btn-sm" data-del-q="${esc(unit.id)}|${esc(q.id)}">삭제</button>
            </div>
            <div style="font-weight:700; font-size:15px;">${esc(q.prompt)}</div>
            ${q.sentence ? `<div style="font-size:14px; color:var(--text-secondary);">${esc(q.sentence)}</div>` : ""}
            <div style="font-size:13px; color:var(--text-muted);">
              보기: ${q.options
                .map((o, i) => (i === q.answer ? `<strong style="color:var(--success);">(${i + 1}) ${esc(o)} ✓</strong>` : `(${i + 1}) ${esc(o)}`))
                .join(" · ")}
            </div>
            <div style="font-size:12.5px; color:var(--text-muted);">해설: ${esc(q.explanation)}</div>
          </div>
        `
      )
      .join("");

    return `
      <div class="dash-split">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">등록된 퀴즈 문항 (${unit.questions.length}개)</h2>
              <p class="card-subtitle">수업에 맞게 문항을 추가·삭제하면 학생 화면에 즉시 반영됩니다.</p>
            </div>
            <select id="editor-unit-select" class="select">${unitOpts}</select>
          </div>
          <div class="q-list">${listHtml || '<div class="empty-state">아직 등록된 문항이 없습니다.</div>'}</div>
        </div>

        <div class="card">
          <h2 class="card-title mb-12">새 문항 추가</h2>
          <form id="add-q-form" style="display:flex; flex-direction:column; gap:12px;">
            <div class="field">
              <label for="nq-tag">문법/어휘 태그</label>
              <input id="nq-tag" class="input" type="text" placeholder="예: 현재완료 · 경험" required />
            </div>
            <div class="field">
              <label for="nq-prompt">발문</label>
              <input id="nq-prompt" class="input" type="text" value="다음 빈칸에 알맞은 말을 고르세요." required />
            </div>
            <div class="field">
              <label for="nq-sentence">영어 문장 / 제시문</label>
              <input id="nq-sentence" class="input" type="text" placeholder="예: She has lived here ______ two years." required />
            </div>
            <div class="form-grid">
              <div class="field"><label for="nq-o1">보기 1</label><input id="nq-o1" class="input" required /></div>
              <div class="field"><label for="nq-o2">보기 2</label><input id="nq-o2" class="input" required /></div>
              <div class="field"><label for="nq-o3">보기 3</label><input id="nq-o3" class="input" required /></div>
              <div class="field"><label for="nq-o4">보기 4</label><input id="nq-o4" class="input" required /></div>
            </div>
            <div class="field">
              <label for="nq-answer">정답 번호</label>
              <select id="nq-answer" class="select">
                <option value="0">1번</option>
                <option value="1">2번</option>
                <option value="2">3번</option>
                <option value="3">4번</option>
              </select>
            </div>
            <div class="field">
              <label for="nq-exp">해설</label>
              <textarea id="nq-exp" class="textarea" placeholder="학생이 답을 고른 뒤 바로 보게 될 쉬운 해설" required></textarea>
            </div>
            <button type="button" class="btn btn-primary" id="btn-add-q-submit">이 단원에 문항 추가</button>
          </form>
        </div>
      </div>
    `;
  }

  // ------------------------------
  // Master Render & Event Delegation
  // ------------------------------
  function render() {
    updateNavHighlight();
    if (ui.view === "student") renderStudent();
    else if (ui.view === "teacher") renderTeacher();
    else renderHome();
  }

  document.body.addEventListener("click", (ev) => {
    const target = ev.target.closest("button");
    if (!target) return;

    if (target.dataset.nav) {
      navigate(target.dataset.nav);
      return;
    }

    if (target.id === "btn-reset-demo") {
      if (confirm("모든 제출 기록과 수정한 문항을 초기 샘플 데이터로 되돌릴까요?")) {
        state = Store.resetAll();
        showToast("초기 샘플 데이터로 복원되었습니다.");
        render();
      }
      return;
    }

    if (target.dataset.selectUnit) {
      ui.studentDraft.unitId = target.dataset.selectUnit;
      render();
      return;
    }

    if (target.id === "btn-toggle-auth-mode") {
      ui.auth.mode = ui.auth.mode === "signup" ? "login" : "signup";
      ui.auth.error = "";
      render();
      return;
    }

    if (target.id === "btn-teacher-logout") {
      Cloud.signOut().then(() => {
        ui.auth.user = null;
        ui.auth.isTeacher = false;
        ui.auth.error = "";
        showToast("로그아웃되었습니다.");
        initCloud();
      });
      return;
    }

    if (target.dataset.gameMode) {
      getGameSettings().gameMode = target.dataset.gameMode;
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "플레이 모드 저장");
      showToast("플레이 모드가 학생 화면에 즉시 반영됩니다.");
      render();
      return;
    }

    if (target.dataset.spicy !== undefined) {
      getGameSettings().spicy = target.dataset.spicy === "true";
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "맛 설정 저장");
      showToast("맛(이벤트 강도) 설정이 저장되었습니다.");
      render();
      return;
    }

    if (target.dataset.duration !== undefined) {
      getGameSettings().durationSec = Number(target.dataset.duration);
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "제한 시간 저장");
      showToast("제한 시간 설정이 저장되었습니다.");
      render();
      return;
    }

    if (target.dataset.wrongPenalty !== undefined) {
      getGameSettings().wrongPenalty = target.dataset.wrongPenalty;
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "오답 차감 저장");
      showToast("오답 골드 차감 설정이 저장되었습니다.");
      render();
      return;
    }

    if (target.dataset.stealPct !== undefined) {
      getGameSettings().stealPct = Number(target.dataset.stealPct);
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "훔치기 비율 저장");
      showToast("훔치기 비율 설정이 저장되었습니다.");
      render();
      return;
    }

    if (target.id === "btn-add-class") {
      const val = document.getElementById("new-class-input")?.value.trim();
      if (!val) return showToast("추가할 반 이름을 입력해 주세요.");
      if (state.classes.includes(val)) return showToast("이미 있는 반입니다.");
      state.classes.push(val);
      state.units.forEach((u, idx) => {
        if (!u.progressByClass[val]) u.progressByClass[val] = "planned";
        cloudSyncSafe(Cloud.saveUnit(u, idx + 1), "단원 진도 업데이트");
      });
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "반 추가");
      showToast(`${val} 반을 추가했습니다.`);
      render();
      return;
    }

    if (target.dataset.delClass) {
      const cls = target.dataset.delClass;
      if (state.classes.length <= 1) return showToast("최소 1개 반은 남겨야 합니다.");
      if (!confirm(`${cls} 반을 목록에서 삭제할까요? (기존 제출 기록은 유지됩니다)`)) return;
      state.classes = state.classes.filter((c) => c !== cls);
      if (ui.filters.className === cls) ui.filters.className = "all";
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "반 삭제");
      showToast(`${cls} 반을 삭제했습니다.`);
      render();
      return;
    }

    if (target.id === "btn-add-team") {
      const val = document.getElementById("new-team-input")?.value.trim();
      if (!val) return showToast("추가할 모둠 이름을 입력해 주세요.");
      if (state.teams.includes(val)) return showToast("이미 있는 모둠입니다.");
      state.teams.push(val);
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "모둠 추가");
      showToast(`${val} 모둠을 추가했습니다.`);
      render();
      return;
    }

    if (target.dataset.delTeam) {
      const tm = target.dataset.delTeam;
      if (state.teams.length <= 1) return showToast("최소 1개 모둠은 남겨야 합니다.");
      if (!confirm(`${tm} 모둠을 목록에서 삭제할까요?`)) return;
      state.teams = state.teams.filter((t) => t !== tm);
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "모둠 삭제");
      showToast(`${tm} 모둠을 삭제했습니다.`);
      render();
      return;
    }

    if (target.id === "btn-add-roster") {
      const className = document.getElementById("nr-class")?.value || state.classes[0];
      const team = document.getElementById("nr-team")?.value || state.teams[0];
      const name = document.getElementById("nr-name")?.value.trim();
      if (!name) return showToast("학생 이름을 입력해 주세요.");
      if (state.roster.some((r) => r.className === className && r.name === name)) {
        return showToast("같은 반에 이미 등록된 이름입니다.");
      }
      const nextNum = state.roster.filter((r) => r.className === className).length + 1;
      const newSt = { id: "st-" + Date.now(), className, number: nextNum, name, team };
      state.roster.push(newSt);
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.addRosterStudent(newSt), "명단 추가");
      showToast(`${className} ${name} 학생을 추가했습니다.`);
      render();
      return;
    }

    if (target.dataset.delRoster) {
      const delId = target.dataset.delRoster;
      state.roster = state.roster.filter((r) => r.id !== delId);
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.deleteRosterStudent(delId), "명단 삭제");
      showToast("명단에서 삭제했습니다.");
      render();
      return;
    }

    if (target.id === "btn-clear-records") {
      if (!confirm("단원·문항·게임 설정은 남기고, 학생 명단·제출 기록·과제 체크만 모두 비울까요?")) return;
      state.roster = [];
      state.submissions = [];
      state.manualAssignments = {};
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.clearRecords(), "기록 비우기");
      showToast("학생·제출 기록을 모두 비웠습니다. 실제 수업을 시작할 준비가 되었어요!");
      render();
      return;
    }

    if (target.id === "btn-toggle-sound") {
      ui.soundOn = !ui.soundOn;
      showToast(ui.soundOn ? "효과음을 켰습니다." : "효과음을 껐습니다.");
      render();
      return;
    }

    if (target.id === "btn-finish-early" && ui.quiz) {
      playSfx("finish");
      finishQuiz();
      return;
    }

    if (target.dataset.pickChest !== undefined && ui.quiz) {
      applyChestChoice(Number(target.dataset.pickChest));
      return;
    }

    if (target.dataset.pickRival && ui.quiz) {
      applyRivalAction(target.dataset.pickRival);
      return;
    }

    if (target.id === "btn-skip-swap" && ui.quiz && ui.quiz.chestState?.pendingAction?.kind === "swap") {
      const myRank = getLiveStandings(ui.quiz).findIndex((s) => s.isMe) + 1;
      ui.quiz.chestState.pendingAction = null;
      ui.quiz.chestState.message = `🛡️ 현재 ${myRank}위! 골드를 바꾸지 않고 ${ui.quiz.gold.toLocaleString()}G를 그대로 지켰습니다.`;
      ui.quiz.lastGoldBump = false;
      playSfx("chest");
      render();
      return;
    }

    if (target.id === "btn-chest-next" && ui.quiz) {
      advanceToNextQuestion(ui.quiz);
      return;
    }

    if (target.id === "btn-start-quiz") {
      startQuiz();
      return;
    }

    if (target.dataset.pickOpt !== undefined && ui.quiz && !ui.quiz.locked && !ui.quiz.checkingAnswer) {
      const picked = Number(target.dataset.pickOpt);
      const qz = ui.quiz;
      const cur = qz.questions[qz.index];

      const finalizeAnswer = (isCorrect) => {
        if (!ui.quiz || ui.quiz !== qz) return;
        qz.selectedOption = picked;
        qz.locked = true;
        qz.checkingAnswer = false;
        qz.answers.push({
          questionId: cur.id,
          tag: cur.tag,
          prompt: cur.prompt,
          sentence: cur.sentence,
          options: cur.options,
          answer: cur.answer,
          explanation: cur.explanation,
          picked,
          isCorrect,
        });
        if (qz.lastAnswerByQid && cur.answer >= 0) {
          qz.lastAnswerByQid[cur.id] = cur.answer;
        }
        if (isCorrect) {
          qz.streak = (qz.streak || 0) + 1;
          qz.maxStreak = Math.max(qz.maxStreak || 0, qz.streak);
          qz.lastGoldLost = null;
          playSfx("correct");
          if (qz.streak >= 3) {
            spawnFloatPop(`🔥 ${qz.streak}연속 정답!`, "jackpot");
          }
        } else {
          qz.streak = 0;
          if (qz.mode === "treasure") {
            const loss = calcWrongPenalty(qz.gold, qz.wrongPenalty);
            qz.gold = Math.max(0, qz.gold - loss);
            qz.lastGoldLost = loss;
            qz.lastGoldBump = false;
            if (loss > 0) {
              spawnFloatPop(`💸 -${loss}G`, "bad");
              if (hasCloud && ui.cloudReady) {
                Cloud.updateLiveGold(qz.playerId, qz.gold, 0, `오답 -${loss}G`);
              }
            }
          }
          playSfx("wrong");
        }
        render();
      };

      if (hasCloud && ui.cloudReady && cur.answer < 0) {
        qz.checkingAnswer = true;
        const origIdx = Array.isArray(cur.origIndices) ? cur.origIndices[picked] : picked;
        Cloud.checkStudentAnswer(cur.id, origIdx)
          .then((res) => {
            cur.tag = res.tag;
            cur.explanation = res.explanation;
            cur.answer = Array.isArray(cur.origIndices)
              ? cur.origIndices.indexOf(res.correctOrigIndex)
              : res.correctOrigIndex;
            // 풀의 원본 객체에도 정답 정보는 남기지 않고 오답 복습용 데이터만 answers에 보존
            finalizeAnswer(res.isCorrect);
          })
          .catch((err) => {
            qz.checkingAnswer = false;
            showToast(`채점 오류: ${err.message}`);
            render();
          });
      } else {
        finalizeAnswer(picked === cur.answer);
      }
      return;
    }

    if (target.id === "btn-start-retry") {
      startWrongRetry();
      return;
    }

    if (target.dataset.retryOpt !== undefined && ui.retryQuiz && !ui.retryQuiz.locked) {
      const picked = Number(target.dataset.retryOpt);
      const cur = ui.retryQuiz.questions[ui.retryQuiz.index];
      const ok = picked === cur.answer;
      ui.retryQuiz.selectedOption = picked;
      ui.retryQuiz.locked = true;
      if (ok) {
        ui.retryQuiz.clearedCount += 1;
        playSfx("correct");
        spawnFloatPop("✓ 정복 성공!", "good");
      } else {
        playSfx("wrong");
      }
      render();
      return;
    }

    if (target.id === "btn-retry-next" && ui.retryQuiz) {
      if (ui.retryQuiz.index < ui.retryQuiz.questions.length - 1) {
        ui.retryQuiz.index += 1;
        ui.retryQuiz.selectedOption = null;
        ui.retryQuiz.locked = false;
        render();
      } else {
        ui.retryQuiz.done = true;
        playSfx("finish");
        spawnConfetti(28);
        render();
      }
      return;
    }

    if (target.id === "btn-retry-back-result") {
      ui.retryQuiz = null;
      ui.studentStep = "result";
      render();
      return;
    }

    if (target.id === "btn-open-projector") {
      ui.projectorOpen = true;
      render();
      return;
    }

    if (target.id === "btn-close-projector") {
      ui.projectorOpen = false;
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      render();
      return;
    }

    if (target.dataset.projTab) {
      ui.projectorTab = target.dataset.projTab;
      render();
      return;
    }

    if (target.id === "btn-proj-fullscreen") {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      return;
    }

    if (target.id === "btn-next-q" && ui.quiz) {
      if (ui.quiz.mode === "treasure") {
        const lastAns = ui.quiz.answers[ui.quiz.answers.length - 1];
        if (lastAns && lastAns.isCorrect) {
          ui.quiz.chestState = {
            options: buildChestEvents(ui.quiz.spicy, ui.quiz.chestsOpened + 1, ui.quiz.stealPct),
            pickedIndex: null,
            message: "",
            pendingAction: null,
          };
          ui.studentStep = "chest";
          render();
        } else {
          advanceToNextQuestion(ui.quiz);
        }
        return;
      }
      if (ui.quiz.index < ui.quiz.questions.length - 1) {
        advanceToNextQuestion(ui.quiz);
      } else {
        finishQuiz();
      }
      return;
    }

    if (target.id === "btn-quit-quiz") {
      stopTimer();
      ui.quiz = null;
      ui.studentStep = "entry";
      render();
      return;
    }

    if (target.id === "btn-retry-entry") {
      ui.studentStep = "entry";
      render();
      return;
    }

    if (target.dataset.tab) {
      ui.teacherTab = target.dataset.tab;
      render();
      return;
    }

    if (target.id === "btn-export-csv") {
      const { unitId, className, sortMode } = ui.filters;
      const ranked = buildRankList(unitId, className, sortMode);
      const rows = [
        ["순위", "단원", "모드", "반", "모둠", "이름", "정답수", "전체문항", "정확도(%)", "풀이시간(초)", "종합점수", "보물상자골드(G)", "제출시각"],
        ...ranked.map((s, idx) => [
          idx + 1,
          unitShortLabel(getUnitById(s.unitId)),
          s.mode === "treasure" ? "보물상자" : "기본퀴즈",
          s.className,
          s.team,
          s.studentName,
          s.correctCount,
          s.totalCount,
          Store.getAccuracy(s),
          s.elapsedSec,
          Store.getCompositeScore(s),
          s.gold || 0,
          s.submittedAt,
        ]),
      ];
      Store.exportCsv("english_quiz_results.csv", rows);
      showToast("순위표 CSV 파일을 내려받았습니다.");
      return;
    }

    if (target.id === "btn-backup-json") {
      Store.exportBackup(state);
      showToast("전체 데이터(문항·진도·과제·기록) 백업 파일을 저장했습니다.");
      return;
    }

    if (target.id === "btn-restore-json") {
      document.getElementById("restore-file-input")?.click();
      return;
    }

    if (target.id === "btn-copy-student-link") {
      const studentUrl = new URL("student.html", window.location.href).href;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(studentUrl).then(
          () => showToast("학생 전용 주소를 복사했습니다!"),
          () => window.prompt("아래 학생 전용 주소를 복사하세요.", studentUrl)
        );
      } else {
        window.prompt("아래 학생 전용 주소를 복사하세요.", studentUrl);
      }
      return;
    }

    if (target.dataset.cycleProg) {
      const [uId, cls] = target.dataset.cycleProg.split("|");
      const uIdx = state.units.findIndex((u) => u.id === uId);
      const unit = state.units[uIdx];
      if (!unit) return;
      const order = ["planned", "in_progress", "done"];
      const cur = unit.progressByClass[cls] || "planned";
      unit.progressByClass[cls] = order[(order.indexOf(cur) + 1) % order.length];
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveUnit(unit, uIdx + 1), "진도 저장");
      render();
      return;
    }

    if (target.dataset.toggleOpen) {
      const uIdx = state.units.findIndex((u) => u.id === target.dataset.toggleOpen);
      const unit = state.units[uIdx];
      if (!unit) return;
      unit.isOpen = !unit.isOpen;
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveUnit(unit, uIdx + 1), "공개 여부 저장");
      showToast(unit.isOpen ? "학생용 화면에 공개되었습니다." : "비공개로 전환되었습니다.");
      render();
      return;
    }

    if (target.dataset.cycleAssign) {
      const key = target.dataset.cycleAssign;
      const order = ["missing", "late", "manual"];
      const cur = state.manualAssignments[key] || "missing";
      const next = order[(order.indexOf(cur) + 1) % order.length];
      state.manualAssignments[key] = next;
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.setManualAssignment(key, next), "과제 상태 저장");
      render();
      return;
    }

    if (target.dataset.delQ) {
      const [uId, qId] = target.dataset.delQ.split("|");
      const unit = state.units.find((u) => u.id === uId);
      if (!unit) return;
      if (confirm("이 문항을 삭제할까요?")) {
        unit.questions = unit.questions.filter((q) => q.id !== qId);
        unit.questionCount = unit.questions.length;
        Store.saveState(state, true);
        cloudSyncSafe(Cloud.deleteQuestion(qId), "문항 삭제");
        showToast("문항이 삭제되었습니다.");
        render();
      }
      return;
    }

    if (target.id === "btn-add-q-submit") {
      const unit = getUnitById(ui.editorUnitId);
      const tag = document.getElementById("nq-tag").value.trim();
      const prompt = document.getElementById("nq-prompt").value.trim();
      const sentence = document.getElementById("nq-sentence").value.trim();
      const options = [
        document.getElementById("nq-o1").value.trim(),
        document.getElementById("nq-o2").value.trim(),
        document.getElementById("nq-o3").value.trim(),
        document.getElementById("nq-o4").value.trim(),
      ];
      const answer = Number(document.getElementById("nq-answer").value);
      const explanation = document.getElementById("nq-exp").value.trim();

      if (!tag || !prompt || !sentence || options.some((o) => !o) || !explanation) {
        showToast("모든 입력 칸을 채워 주세요.");
        return;
      }

      const newQ = {
        id: `${unit.id}-q-${Date.now()}`,
        tag,
        prompt,
        sentence,
        options,
        answer,
        explanation,
      };
      unit.questions.push(newQ);
      unit.questionCount = unit.questions.length;
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.addQuestion(unit.id, newQ, unit.questions.length), "문항 추가");
      showToast("새 문항이 추가되었습니다!");
      render();
    }
  });

  document.body.addEventListener("submit", async (ev) => {
    if (ev.target.id !== "teacher-auth-form") return;
    ev.preventDefault();
    const email = document.getElementById("auth-email")?.value.trim();
    const pw = document.getElementById("auth-pw")?.value || "";
    if (!email || pw.length < 6) {
      ui.auth.error = "이메일과 6자 이상 비밀번호를 입력해 주세요.";
      render();
      return;
    }
    ui.auth.busy = true;
    ui.auth.error = "";
    render();
    try {
      const isSignup = !ui.auth.hasAnyTeacher || ui.auth.mode === "signup";
      if (isSignup) {
        const res = await Cloud.signUpTeacher(email, pw);
        if (res.needsEmailConfirm) {
          ui.auth.busy = false;
          ui.auth.mode = "login";
          ui.auth.error = "확인 메일을 보냈습니다! 이메일 인증 링크를 누른 뒤 로그인해 주세요.";
          render();
          return;
        }
      } else {
        await Cloud.signInTeacher(email, pw);
      }
      ui.auth.busy = false;
      showToast("교사 인증 완료!");
      await initCloud();
    } catch (err) {
      ui.auth.busy = false;
      ui.auth.error = err.message || "로그인/등록 중 오류가 발생했습니다.";
      render();
    }
  });

  document.body.addEventListener("input", (ev) => {
    if (ev.target.id === "st-name") ui.studentDraft.name = ev.target.value;
  });

  document.body.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t.id === "st-class") ui.studentDraft.className = t.value;
    else if (t.id === "st-team") ui.studentDraft.team = t.value;
    else if (t.id === "gs-shuffle") {
      getGameSettings().shuffle = t.checked;
      Store.saveState(state, true);
      cloudSyncSafe(Cloud.saveAppSettings(state), "섞기 설정 저장");
      showToast(t.checked ? "문제·보기 랜덤 섞기를 켰습니다." : "고정 순서로 설정했습니다.");
      render();
    }
    else if (t.id === "f-unit" || t.id === "proj-unit") {
      ui.filters.unitId = t.value;
      render();
    } else if (t.id === "f-class" || t.id === "proj-class") {
      ui.filters.className = t.value;
      render();
    } else if (t.id === "f-sort" || t.id === "proj-sort") {
      ui.filters.sortMode = t.value;
      render();
    } else if (t.id === "editor-unit-select") {
      ui.editorUnitId = t.value;
      render();
    } else if (t.id === "restore-file-input" && t.files && t.files[0]) {
      const file = t.files[0];
      Store.parseBackupFile(file)
        .then((nextState) => {
          const totalQ = nextState.units.reduce((sum, u) => sum + (u.questions?.length || 0), 0);
          const ok = confirm(
            `아래 백업 데이터로 현재 내용을 덮어쓸까요?\n\n` +
              `• 단원: ${nextState.units.length}개 (문항 ${totalQ}개)\n` +
              `• 학생 명단: ${nextState.roster.length}명\n` +
              `• 제출 기록: ${nextState.submissions.length}건`
          );
          if (!ok) return;
          state = nextState;
          Store.saveState(state, true);
          cloudSyncSafe(Cloud.restoreFullBackup(nextState), "백업 클라우드 복원");
          ui.filters.unitId = state.units[0]?.id || "all";
          ui.editorUnitId = state.units[0]?.id || "u1";
          showToast("백업 데이터가 복원되었습니다!");
          render();
        })
        .catch((err) => {
          showToast(`복원 실패: ${err.message}`);
        })
        .finally(() => {
          t.value = "";
        });
    }
  });

  document.addEventListener("keydown", (ev) => {
    const tag = (ev.target && ev.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (ev.key === "Escape" && ui.projectorOpen) {
      ui.projectorOpen = false;
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      render();
      return;
    }

    if (ui.view !== "student") return;

    if (ui.studentStep === "quiz" && ui.quiz) {
      if (!ui.quiz.locked && ["1", "2", "3", "4"].includes(ev.key)) {
        const btn = document.querySelector(`[data-pick-opt="${Number(ev.key) - 1}"]`);
        if (btn && !btn.disabled) btn.click();
      } else if (ui.quiz.locked && (ev.key === "Enter" || ev.key === " ")) {
        ev.preventDefault();
        document.getElementById("btn-next-q")?.click();
      }
    } else if (ui.studentStep === "chest" && ui.quiz && ui.quiz.chestState) {
      if (ui.quiz.chestState.pickedIndex === null && ["1", "2", "3"].includes(ev.key)) {
        const btn = document.querySelector(`[data-pick-chest="${Number(ev.key) - 1}"]`);
        if (btn && !btn.disabled) btn.click();
      } else if (
        ui.quiz.chestState.pickedIndex !== null &&
        !ui.quiz.chestState.pendingAction &&
        (ev.key === "Enter" || ev.key === " ")
      ) {
        ev.preventDefault();
        document.getElementById("btn-chest-next")?.click();
      }
    } else if (ui.studentStep === "retry" && ui.retryQuiz && !ui.retryQuiz.done) {
      if (!ui.retryQuiz.locked && ["1", "2", "3", "4"].includes(ev.key)) {
        const btn = document.querySelector(`[data-retry-opt="${Number(ev.key) - 1}"]`);
        if (btn && !btn.disabled) btn.click();
      } else if (ui.retryQuiz.locked && (ev.key === "Enter" || ev.key === " ")) {
        ev.preventDefault();
        document.getElementById("btn-retry-next")?.click();
      }
    }
  });

  initCloud();
})();
