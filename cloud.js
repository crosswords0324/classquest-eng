// Supabase 클라우드 어댑터 (교사 인증 · 서버 채점 · 30명 실시간 보물상자 대전)
(function () {
  const cfg = window.SUPABASE_CONFIG;
  const enabled = Boolean(
    cfg && cfg.url && cfg.publishableKey && window.supabase && typeof window.supabase.createClient === "function"
  );

  const client = enabled
    ? window.supabase.createClient(cfg.url, cfg.publishableKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
        },
      })
    : null;

  let activeChannels = [];

  function unsubscribeAll() {
    if (!client) return;
    activeChannels.forEach((ch) => {
      try {
        client.removeChannel(ch);
      } catch (_) {}
    });
    activeChannels = [];
  }

  async function getAuthStatus() {
    if (!client) return { enabled: false, user: null, isTeacher: false, hasAnyTeacher: false };
    const { data: sessionData } = await client.auth.getSession();
    const user = sessionData?.session?.user || null;
    let hasAnyTeacher = false;
    try {
      const { data } = await client.rpc("has_any_teacher");
      hasAnyTeacher = Boolean(data);
    } catch (_) {}

    if (!user) {
      return { enabled: true, user: null, isTeacher: false, hasAnyTeacher };
    }

    let isTeacher = false;
    try {
      const { data } = await client.rpc("is_teacher");
      isTeacher = Boolean(data);
      if (!isTeacher && !hasAnyTeacher) {
        const { data: claimed } = await client.rpc("claim_initial_teacher");
        isTeacher = Boolean(claimed);
        if (isTeacher) hasAnyTeacher = true;
      }
    } catch (_) {}

    return { enabled: true, user, isTeacher, hasAnyTeacher };
  }

  async function signUpTeacher(email, password) {
    if (!client) throw new Error("클라우드가 연결되지 않았습니다.");
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) throw error;
    if (data.session) {
      const { data: claimed } = await client.rpc("claim_initial_teacher");
      return { needsEmailConfirm: false, isTeacher: Boolean(claimed), user: data.user };
    }
    return { needsEmailConfirm: true, isTeacher: false, user: data.user };
  }

  async function signInTeacher(email, password) {
    if (!client) throw new Error("클라우드가 연결되지 않았습니다.");
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    let { data: isTeacher } = await client.rpc("is_teacher");
    if (!isTeacher) {
      const { data: claimed } = await client.rpc("claim_initial_teacher");
      isTeacher = Boolean(claimed);
    }
    return { isTeacher: Boolean(isTeacher), user: data.user };
  }

  async function signOut() {
    if (!client) return;
    unsubscribeAll();
    await client.auth.signOut();
  }

  // 학생용 공개 초기 데이터 (정답·제출기록·명단 미노출)
  async function fetchPublicBootstrap() {
    if (!client) return null;
    const [settingsRes, unitsRes] = await Promise.all([
      client.from("app_settings").select("*").eq("id", 1).maybeSingle(),
      client.rpc("get_public_units"),
    ]);
    if (settingsRes.error) throw settingsRes.error;
    if (unitsRes.error) throw unitsRes.error;

    const s = settingsRes.data || {};
    const units = (unitsRes.data || []).map((u) => ({
      id: u.id,
      title: u.title,
      description: u.description || "",
      isOpen: Boolean(u.is_open),
      questionCount: Number(u.question_count || 0),
      progressByClass: {},
      memo: "",
      questions: [],
    }));

    return {
      gameSettings: Store.normalizeGameSettings(s.game_settings),
      classes: Array.isArray(s.classes) && s.classes.length ? s.classes : ["3-1", "3-2"],
      teams: Array.isArray(s.teams) && s.teams.length ? s.teams : ["1모둠", "2모둠", "3모둠", "4모둠"],
      units,
      roster: [],
      submissions: [],
      manualAssignments: {},
    };
  }

  // 학생용 문항 불러오기 (answer_index 제외)
  async function fetchStudentQuestions(unitId) {
    if (!client) return null;
    const { data, error } = await client.rpc("get_student_questions", { p_unit_id: unitId });
    if (error) throw error;
    return (data || []).map((q) => ({
      id: q.id,
      unitId: q.unit_id,
      prompt: q.prompt,
      sentence: q.sentence || "",
      options: Array.isArray(q.options) ? q.options : [],
      answer: -1, // 서버에서 채점
      tag: "",
      explanation: "",
    }));
  }

  // 서버 측 채점 RPC (원본 보기 인덱스 전달)
  async function checkStudentAnswer(questionId, origPickedIndex) {
    if (!client) return null;
    const { data, error } = await client.rpc("check_student_answer", {
      p_question_id: questionId,
      p_picked_index: origPickedIndex,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error("문항 채점 결과를 찾을 수 없습니다.");
    return {
      isCorrect: Boolean(row.is_correct),
      correctOrigIndex: Number(row.correct_index),
      tag: row.tag || "",
      explanation: row.explanation || "",
    };
  }

  async function submitQuizResult(sub) {
    if (!client) return null;
    const { data, error } = await client.rpc("submit_quiz_result", {
      p_unit_id: sub.unitId,
      p_class_name: sub.className,
      p_student_name: sub.studentName,
      p_team: sub.team,
      p_mode: sub.mode || "classic",
      p_gold: sub.gold || 0,
      p_correct_count: sub.correctCount || 0,
      p_total_count: sub.totalCount || 0,
      p_elapsed_sec: sub.elapsedSec || 1,
      p_wrong_question_ids: sub.wrongQuestionIds || [],
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return {
      submissionId: row?.submission_id || sub.id,
      myRank: Number(row?.my_rank || 1),
      totalStudents: Number(row?.total_students || 1),
    };
  }

  // 실시간 보물상자 대전
  async function joinLiveGame(player) {
    if (!client) return;
    await client.rpc("join_live_game", {
      p_player_id: player.id,
      p_unit_id: player.unitId,
      p_class_name: player.className,
      p_student_name: player.studentName,
      p_team: player.team,
    });
  }

  async function fetchLivePlayers(unitId) {
    if (!client) return [];
    const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const { data, error } = await client
      .from("live_players")
      .select("*")
      .eq("unit_id", unitId)
      .gte("updated_at", cutoff)
      .order("gold", { ascending: false });
    if (error) return [];
    return (data || []).map((r) => ({
      id: r.id,
      unitId: r.unit_id,
      className: r.class_name,
      name: r.student_name,
      team: r.team,
      gold: Number(r.gold || 0),
      streak: Number(r.streak || 0),
      lastEvent: r.last_event || "",
    }));
  }

  async function updateLiveGold(playerId, gold, streak, eventText) {
    if (!client) return;
    await client.rpc("update_live_gold", {
      p_player_id: playerId,
      p_gold: Math.max(0, Math.round(gold)),
      p_streak: Math.max(0, streak || 0),
      p_event: eventText || "",
    });
  }

  async function stealLiveGold(actorId, targetId, pct) {
    if (!client) return null;
    const { data, error } = await client.rpc("steal_live_gold", {
      p_actor_id: actorId,
      p_target_id: targetId,
      p_pct: pct,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return row
      ? {
          stolenAmount: Number(row.stolen_amount || 0),
          actorGold: Number(row.actor_gold || 0),
          targetGold: Number(row.target_gold || 0),
          targetName: row.target_name || "",
        }
      : null;
  }

  async function swapLiveGold(actorId, targetId) {
    if (!client) return null;
    const { data, error } = await client.rpc("swap_live_gold", {
      p_actor_id: actorId,
      p_target_id: targetId,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return row
      ? {
          actorGold: Number(row.actor_gold || 0),
          targetGold: Number(row.target_gold || 0),
          targetName: row.target_name || "",
        }
      : null;
  }

  async function leaveLiveGame(playerId) {
    if (!client || !playerId) return;
    try {
      await client.rpc("leave_live_game", { p_player_id: playerId });
    } catch (_) {}
  }

  function subscribeLivePlayers(unitId, onChange) {
    if (!client) return () => {};
    const ch = client
      .channel(`live_players_${unitId}_${Date.now()}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "live_players", filter: `unit_id=eq.${unitId}` },
        () => onChange()
      )
      .subscribe();
    activeChannels.push(ch);
    return () => {
      try {
        client.removeChannel(ch);
      } catch (_) {}
    };
  }

  function subscribeStudentSettings(onChange) {
    if (!client) return () => {};
    const ch = client
      .channel(`student_settings_${Date.now()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "app_settings" }, () => onChange())
      .on("postgres_changes", { event: "*", schema: "public", table: "units" }, () => onChange())
      .subscribe();
    activeChannels.push(ch);
    return () => {
      try {
        client.removeChannel(ch);
      } catch (_) {}
    };
  }

  // 교사용 전체 상태 조회 (인증된 교사 전용)
  async function fetchTeacherState() {
    if (!client) return null;
    const [settingsRes, unitsRes, qRes, rosterRes, subRes, assignRes] = await Promise.all([
      client.from("app_settings").select("*").eq("id", 1).maybeSingle(),
      client.from("units").select("*").order("sort_order").order("created_at"),
      client.from("questions").select("*").order("sort_order").order("created_at"),
      client.from("roster").select("*").order("class_name").order("student_number"),
      client.from("submissions").select("*").order("submitted_at", { ascending: false }),
      client.from("manual_assignments").select("*"),
    ]);

    for (const r of [settingsRes, unitsRes, qRes, rosterRes, subRes, assignRes]) {
      if (r.error) throw r.error;
    }

    const qByUnit = new Map();
    (qRes.data || []).forEach((q) => {
      const list = qByUnit.get(q.unit_id) || [];
      list.push({
        id: q.id,
        tag: q.tag || "",
        prompt: q.prompt,
        sentence: q.sentence || "",
        options: Array.isArray(q.options) ? q.options : [],
        answer: Number(q.answer_index || 0),
        explanation: q.explanation || "",
      });
      qByUnit.set(q.unit_id, list);
    });

    const units = (unitsRes.data || []).map((u) => {
      const qs = qByUnit.get(u.id) || [];
      return {
        id: u.id,
        title: u.title,
        description: u.description || "",
        isOpen: Boolean(u.is_open),
        progressByClass: u.progress_by_class || {},
        memo: u.memo || "",
        questionCount: qs.length,
        questions: qs,
      };
    });

    const roster = (rosterRes.data || []).map((r) => ({
      id: r.id,
      className: r.class_name,
      number: Number(r.student_number || 1),
      name: r.student_name,
      team: r.team || "1모둠",
    }));

    const submissions = (subRes.data || []).map((s) => ({
      id: s.id,
      unitId: s.unit_id,
      className: s.class_name,
      studentName: s.student_name,
      team: s.team || "1모둠",
      mode: s.mode || "classic",
      gold: Number(s.gold || 0),
      correctCount: Number(s.correct_count || 0),
      totalCount: Number(s.total_count || 0),
      elapsedSec: Number(s.elapsed_sec || 0),
      wrongQuestionIds: Array.isArray(s.wrong_question_ids) ? s.wrong_question_ids : [],
      submittedAt: s.submitted_at,
    }));

    const manualAssignments = {};
    (assignRes.data || []).forEach((a) => {
      manualAssignments[a.assignment_key] = a.status;
    });

    const s = settingsRes.data || {};
    return {
      gameSettings: Store.normalizeGameSettings(s.game_settings),
      classes: Array.isArray(s.classes) && s.classes.length ? s.classes : ["3-1", "3-2"],
      teams: Array.isArray(s.teams) && s.teams.length ? s.teams : ["1모둠", "2모둠", "3모둠", "4모둠"],
      units,
      roster,
      submissions,
      manualAssignments,
    };
  }

  async function saveAppSettings(state) {
    if (!client) return;
    const { error } = await client.from("app_settings").upsert({
      id: 1,
      game_settings: state.gameSettings,
      classes: state.classes,
      teams: state.teams,
      updated_at: new Date().toISOString(),
    });
    if (error) throw error;
  }

  async function saveUnit(unit, sortOrder = 0) {
    if (!client) return;
    const { error } = await client.from("units").upsert({
      id: unit.id,
      title: unit.title,
      description: unit.description || "",
      is_open: Boolean(unit.isOpen),
      progress_by_class: unit.progressByClass || {},
      memo: unit.memo || "",
      sort_order: sortOrder,
    });
    if (error) throw error;
  }

  async function addQuestion(unitId, q, sortOrder = 99) {
    if (!client) return;
    const { error } = await client.from("questions").insert({
      id: q.id,
      unit_id: unitId,
      tag: q.tag || "",
      prompt: q.prompt,
      sentence: q.sentence || "",
      options: q.options,
      answer_index: q.answer,
      explanation: q.explanation || "",
      sort_order: sortOrder,
    });
    if (error) throw error;
  }

  async function deleteQuestion(questionId) {
    if (!client) return;
    const { error } = await client.from("questions").delete().eq("id", questionId);
    if (error) throw error;
  }

  async function addRosterStudent(st) {
    if (!client) return;
    const { error } = await client.from("roster").upsert(
      {
        id: st.id,
        class_name: st.className,
        student_number: st.number,
        student_name: st.name,
        team: st.team,
      },
      { onConflict: "class_name,student_name" }
    );
    if (error) throw error;
  }

  async function deleteRosterStudent(id) {
    if (!client) return;
    const { error } = await client.from("roster").delete().eq("id", id);
    if (error) throw error;
  }

  async function setManualAssignment(key, status) {
    if (!client) return;
    const { error } = await client.from("manual_assignments").upsert({
      assignment_key: key,
      status,
      updated_at: new Date().toISOString(),
    });
    if (error) throw error;
  }

  async function clearRecords() {
    if (!client) return;
    await Promise.all([
      client.from("submissions").delete().neq("id", ""),
      client.from("roster").delete().neq("id", ""),
      client.from("manual_assignments").delete().neq("assignment_key", ""),
      client.from("live_players").delete().neq("id", ""),
    ]);
  }

  async function restoreFullBackup(nextState) {
    if (!client) return;
    await saveAppSettings(nextState);
    for (let i = 0; i < nextState.units.length; i++) {
      const u = nextState.units[i];
      await saveUnit(u, i + 1);
      await client.from("questions").delete().eq("unit_id", u.id);
      if (u.questions && u.questions.length) {
        const rows = u.questions.map((q, idx) => ({
          id: q.id,
          unit_id: u.id,
          tag: q.tag || "",
          prompt: q.prompt,
          sentence: q.sentence || "",
          options: q.options,
          answer_index: q.answer,
          explanation: q.explanation || "",
          sort_order: idx + 1,
        }));
        const { error } = await client.from("questions").upsert(rows);
        if (error) throw error;
      }
    }
    await clearRecords();
    if (nextState.roster.length) {
      await client.from("roster").upsert(
        nextState.roster.map((r) => ({
          id: r.id,
          class_name: r.className,
          student_number: r.number,
          student_name: r.name,
          team: r.team,
        })),
        { onConflict: "class_name,student_name" }
      );
    }
    if (nextState.submissions.length) {
      await client.from("submissions").upsert(
        nextState.submissions.map((s) => ({
          id: s.id,
          unit_id: s.unitId,
          class_name: s.className,
          student_name: s.studentName,
          team: s.team,
          mode: s.mode || "classic",
          gold: s.gold || 0,
          correct_count: s.correctCount,
          total_count: s.totalCount,
          elapsed_sec: s.elapsedSec,
          wrong_question_ids: s.wrongQuestionIds || [],
          submitted_at: s.submittedAt || new Date().toISOString(),
        }))
      );
    }
    const assignEntries = Object.entries(nextState.manualAssignments || {});
    if (assignEntries.length) {
      await client.from("manual_assignments").upsert(
        assignEntries.map(([assignment_key, status]) => ({
          assignment_key,
          status,
          updated_at: new Date().toISOString(),
        }))
      );
    }
  }

  function subscribeTeacherRealtime(onChange) {
    if (!client) return () => {};
    const ch = client
      .channel(`teacher_rt_${Date.now()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "submissions" }, () => onChange("submissions"))
      .on("postgres_changes", { event: "*", schema: "public", table: "live_players" }, () => onChange("live_players"))
      .on("postgres_changes", { event: "*", schema: "public", table: "app_settings" }, () => onChange("settings"))
      .subscribe();
    activeChannels.push(ch);
    return () => {
      try {
        client.removeChannel(ch);
      } catch (_) {}
    };
  }

  window.Cloud = {
    enabled,
    getAuthStatus,
    signUpTeacher,
    signInTeacher,
    signOut,
    fetchPublicBootstrap,
    fetchStudentQuestions,
    checkStudentAnswer,
    submitQuizResult,
    joinLiveGame,
    fetchLivePlayers,
    updateLiveGold,
    stealLiveGold,
    swapLiveGold,
    leaveLiveGame,
    subscribeLivePlayers,
    subscribeStudentSettings,
    fetchTeacherState,
    saveAppSettings,
    saveUnit,
    addQuestion,
    deleteQuestion,
    addRosterStudent,
    deleteRosterStudent,
    setManualAssignment,
    clearRecords,
    restoreFullBackup,
    subscribeTeacherRealtime,
    unsubscribeAll,
  };
})();
