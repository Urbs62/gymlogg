/* Ett Pass Till — superenkel gymapp (offline/localStorage) */
const APP_VERSION = window.EPT_VERSION || "?";

const vEl = document.getElementById("appVersion");
if (vEl) {
  vEl.textContent = `v${APP_VERSION}`;
}

// Missing types in older localStorage and backups always mean strength.
const stationTypeOf = record => record?.type === "cardio" ? "cardio" : "strength";
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));
const cardioFields = ["hours", "minutes", "seconds", "distanceKm", "comment"];
function cardioValues(item = {}){
  return Object.fromEntries(cardioFields.map(field => [field, item[field] ?? (field === "comment" ? "" : 0)]));
}
function cardioInputs(item, attribute){
  return '<div class="grid cardio-inputs">' + [
    ["hours", "Timmar", 'step="1"'],
    ["minutes", "Minuter", 'step="1" max="59"'],
    ["seconds", "Sekunder", 'step="1" max="59"'],
    ["distanceKm", "Distans (km)", 'step="any"']
  ].map(([field, label, limits]) =>
    `<label>${label}<input ${attribute} data-field="${field}" type="number" min="0" ${limits} required value="${escapeHtml(item[field] ?? 0)}"></label>`
  ).join("") + `<label class="cardio-comment">Kommentar (valfri)<input ${attribute} data-field="comment" type="text" value="${escapeHtml(item.comment)}"></label></div>`;
}
function formatCardioDuration(record){
  return [record.hours ?? 0, record.minutes ?? 0, record.seconds ?? 0]
    .map(v => String(v).padStart(2, "0")).join(":");
}

const uid = () => crypto.randomUUID();

function formatDateRoundedToMinute(d){
  const rounded = new Date(d);

  // avrunda till närmaste minut
  if (rounded.getSeconds() >= 30) {
    rounded.setMinutes(rounded.getMinutes() + 1);
  }

  rounded.setSeconds(0);
  rounded.setMilliseconds(0);

  return rounded.toLocaleString("sv-SE", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

// Read quoted fields, semicolons and line breaks produced by our CSV exporter.
function parseCsv(text){
  const rows = []; let row = [], value = "", quoted = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++){
    const c = text[i];
    if (c === '"'){
      if (quoted && text[i + 1] === '"'){ value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === ";" || c === "\n" || c === "\r")){
      row.push(value); value = "";
      if (c !== ";"){
        rows.push(row); row = [];
        if (c === "\r" && text[i + 1] === "\n") i++;
      }
    } else value += c;
  }
  row.push(value); rows.push(row);
  return rows;
}

function escapeCsv(v){
  const s = String(v ?? "");
  if (/[",\n;]/.test(s)) return `"${s.replaceAll('"','""')}"`;
  return s;
}

const state = { stations: [], plans: [], history: [], settings: {},
  workout: { done: {}, cardio: {}, startedAt: null, context: null } };

// ---------- Tabs ----------
const tabs = document.querySelectorAll(".tab");
const panels = {
  stations: document.getElementById("tab-stations"),
  plans: document.getElementById("tab-plans"),
  workout: document.getElementById("tab-workout"),
  history: document.getElementById("tab-history"),
};

tabs.forEach(btn => {
  btn.addEventListener("click", () => {
    tabs.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    const t = btn.dataset.tab;
    Object.values(panels).forEach(p => p.classList.remove("active"));
    panels[t].classList.add("active");

    // refresh views when switching
    if (t === "stations") renderStations();
    if (t === "plans") { renderPlanSelectors(); renderPlanEditor(); }
    if (t === "workout") { renderWorkoutSelectors(); renderWorkoutChecklist(); }
    if (t === "history") renderHistory();
  });
});

// ---------- Stationer ----------
const stationForm = document.getElementById("stationForm");
const stationId = document.getElementById("stationId");
const stationName = document.getElementById("stationName");
const stationType = document.getElementById("stationType");
const stationDefaultWeight = document.getElementById("stationDefaultWeight");
const stationDefaultSets = document.getElementById("stationDefaultSets");
const stationDefaultReps = document.getElementById("stationDefaultReps");
const stationCancelBtn = document.getElementById("stationCancelBtn");
const stationsList = document.getElementById("stationsList");

function updateStationTypeInputs(){
  [stationDefaultWeight, stationDefaultSets, stationDefaultReps].forEach(input => {
    input.disabled = stationType.value === "cardio";
    input.closest("label").hidden = input.disabled;
  });
}
stationType.addEventListener("change", updateStationTypeInputs);

stationCancelBtn.addEventListener("click", () => clearStationForm());

stationForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = stationName.value.trim();
  if (!name) return;

  const w = stationDefaultWeight.value === "" ? null : Number(stationDefaultWeight.value);
  const s = stationDefaultSets.value === "" ? null : Number(stationDefaultSets.value);
  const r = stationDefaultReps.value === "" ? null : Number(stationDefaultReps.value);

  const id = stationId.value || uid();

  if (await mutate("station.upsert", { id, name, type: stationType.value || "strength",
    defaultWeight: w, defaultSets: s, defaultReps: r })) clearStationForm();
});

function clearStationForm(){
  stationId.value = "";
  stationName.value = "";
  stationType.value = "strength";
  updateStationTypeInputs();
  stationDefaultWeight.value = "";
  stationDefaultSets.value = "";
  stationDefaultReps.value = "";
}

function renderStations(){
  if (!state.stations.length){
    stationsList.innerHTML = `<div class="muted">Inga stationer ännu. Skapa en ovan.</div>`;
    return;
  }

  const html = state.stations
    .slice()
    .sort((a,b) => a.name.localeCompare(b.name, "sv"))
    .map(s => {
      const meta = stationTypeOf(s) === "cardio" ? "Kondition" : [
        s.defaultWeight != null ? `${s.defaultWeight} kg` : null,
        s.defaultSets != null ? `${s.defaultSets} set` : null,
        s.defaultReps != null ? `${s.defaultReps} reps` : null
      ].filter(Boolean).join(" • ");

      return `
        <div class="item">
          <div>
            <div class="name">${escapeHtml(s.name)}</div>
            <div class="meta">${meta || "—"}</div>
          </div>
          <div class="btns">
            <button class="ghost" data-edit="${escapeHtml(s.id)}">Edit</button>
            <button class="danger" data-del="${escapeHtml(s.id)}">Ta bort</button>
          </div>
        </div>
      `;
    }).join("");

  stationsList.innerHTML = html;

  stationsList.querySelectorAll("[data-edit]").forEach(btn => {
    btn.addEventListener("click", () => {
      const s = state.stations.find(x => x.id === btn.dataset.edit);
      if (!s) return;
      stationId.value = s.id;
      stationName.value = s.name;
      stationType.value = stationTypeOf(s);
      updateStationTypeInputs();
      stationDefaultWeight.value = s.defaultWeight ?? "";
      stationDefaultSets.value = s.defaultSets ?? "";
      stationDefaultReps.value = s.defaultReps ?? "";
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  stationsList.querySelectorAll("[data-del]").forEach(btn => {
    btn.addEventListener("click", () => mutate("station.delete", { id: btn.dataset.del }));
  });
}

// ---------- Planer ----------
const planCreateForm = document.getElementById("planCreateForm");
const planNameInput = document.getElementById("planName");
const planSelect = document.getElementById("planSelect");
const planRenameBtn = document.getElementById("planRenameBtn");
const planDeleteBtn = document.getElementById("planDeleteBtn");
const planAddStationSelect = document.getElementById("planAddStationSelect");
const planAddStationBtn = document.getElementById("planAddStationBtn");
const planItemsEditor = document.getElementById("planItemsEditor");

planCreateForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = planNameInput.value.trim();
  if (!name) return;

  if (await mutate("plan.upsert", { id: uid(), name, items: [] })) planNameInput.value = "";
});

planSelect.addEventListener("change", () => {
  renderPlanEditor();
});

planRenameBtn.addEventListener("click", () => {
  const p = getSelectedPlan();
  if (!p) return;
  const newName = prompt("Nytt namn på plan:", p.name);
  if (!newName) return;
  if (newName.trim()) return savePlan(p, p.items, newName.trim());
});

planDeleteBtn.addEventListener("click", () => {
  const p = getSelectedPlan();
  if (!p) return;
  if (!confirm(`Ta bort "${p.name}"?`)) return;
  return mutate("plan.delete", { id: p.id });
});

planAddStationBtn.addEventListener("click", () => {
  const p = getSelectedPlan();
  if (!p) return;
  const stationId = planAddStationSelect.value;
  if (!stationId) return;

  // defaultvärden från station
  const st = state.stations.find(s => s.id === stationId);
  const item = {
    stationId,
    weight: st?.defaultWeight ?? null,
    sets: st?.defaultSets ?? null,
    reps: st?.defaultReps ?? null
  };
  if (stationTypeOf(st) === "cardio") Object.assign(item, cardioValues());
  return savePlan(p, [...p.items, item]);
});

function savePlan(plan, items, name = plan.name, render = true){
  return mutate("plan.upsert", { id: plan.id, name, items }, render);
}

function getSelectedPlan(){
  const id = planSelect.value;
  return state.plans.find(p => p.id === id) || null;
}

function renderPlanSelectors(keepSelection=false){
  // planSelect
  const prev = planSelect.value;
  planSelect.innerHTML = "";
  const plansSorted = state.plans.slice().sort((a,b)=>a.name.localeCompare(b.name,"sv"));
  plansSorted.forEach(p => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    planSelect.appendChild(opt);
  });
  if (plansSorted.length){
    planSelect.value = keepSelection && plansSorted.some(p => p.id === prev) ? prev : plansSorted[0].id;
  }

  // station select (for adding)
  planAddStationSelect.innerHTML = "";
  const stSorted = state.stations.slice().sort((a,b)=>a.name.localeCompare(b.name,"sv"));
  const empty = document.createElement("option");
  empty.value = "";
  empty.textContent = stSorted.length ? "Välj station…" : "Skapa stationer först…";
  planAddStationSelect.appendChild(empty);

  stSorted.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.name;
    planAddStationSelect.appendChild(opt);
  });
}

let planEditorVersion = 0;
let planFieldWrites = Promise.resolve();

function renderPlanEditor(){
  const editorVersion = ++planEditorVersion;
  const p = getSelectedPlan();
  if (!p){
    planItemsEditor.innerHTML = `<div class="muted">Skapa en plan först.</div>`;
    return;
  }

  if (!p.items.length){
    planItemsEditor.innerHTML = `<div class="muted">Ingen station i planen ännu. Lägg till en ovan.</div>`;
    return;
  }

  const rows = p.items.map((it, idx) => {
    const st = state.stations.find(s => s.id === it.stationId);
    const name = st?.name ?? "(saknad station)";
    if (stationTypeOf(st) === "cardio") return `
      <tr><td>${escapeHtml(name)}<div class="muted">Kondition</div></td>
      <td colspan="3">${cardioInputs(it, `data-pidx="${idx}"`)}</td>
      <td><button class="danger" type="button" data-remove="${idx}">Ta bort</button></td></tr>`;
    return `
      <tr>
        <td>${escapeHtml(name)}</td>
        <td><input data-pidx="${idx}" data-field="weight" type="number" step="0.5" min="0" value="${escapeHtml(it.weight ?? "")}" placeholder="kg"></td>
        <td><input data-pidx="${idx}" data-field="sets" type="number" step="1" min="1" value="${escapeHtml(it.sets ?? "")}" placeholder="set"></td>
        <td><input data-pidx="${idx}" data-field="reps" type="number" step="1" min="1" value="${escapeHtml(it.reps ?? "")}" placeholder="reps"></td>
        <td><button class="danger" type="button" data-remove="${idx}">Ta bort</button></td>
      </tr>
    `;
  }).join("");

  planItemsEditor.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Station</th>
          <th>Vikt (kg)</th>
          <th>Set</th>
          <th>Reps</th>
          <th></th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="hint">Ändringar sparas direkt när du skriver.</p>
  `;

  // live-save inputs
  planItemsEditor.querySelectorAll("input[data-pidx]").forEach(inp => {
    inp.addEventListener("input", () => {
      const idx = Number(inp.dataset.pidx);
      const field = inp.dataset.field;
      if (!inp.reportValidity()) return;
      const val = field === "comment" ? inp.value : inp.value === "" ? null : Number(inp.value);
      planFieldWrites = planFieldWrites.then(async () => {
        const current = getSelectedPlan();
        if (editorVersion !== planEditorVersion || current?.id !== p.id) return;
        const items = current.items.map((item, index) => index === idx ? {...item, [field]: val} : item);
        if (!await savePlan(current, items, current.name, false)) renderPlanEditor();
      });
      return planFieldWrites;
    });
  });
  planItemsEditor.querySelectorAll("button[data-remove]").forEach(btn => {
    btn.addEventListener("click", () => {
      const current = getSelectedPlan();
      if (current?.id === p.id) return savePlan(current, current.items.filter((_, index) => index !== Number(btn.dataset.remove)));
    });
  });
}

// ---------- Träning ----------
const workoutPlanSelect = document.getElementById("workoutPlanSelect");
const workoutLoadBtn = document.getElementById("workoutLoadBtn");
const workoutChecklist = document.getElementById("workoutChecklist");
const workoutFinishBtn = document.getElementById("workoutFinishBtn");
const workoutResetBtn = document.getElementById("workoutResetBtn");

function workoutContext(plan){
  return plan && { plan: structuredClone(plan),
    stations: plan.items.map(item => structuredClone(state.stations.find(st => st.id === item.stationId))) };
}

function beginWorkout(planId){
  if (!etag || busy || pendingWorkout) return;
  const plan = state.plans.find(p => p.id === planId);
  const context = workoutContext(plan);
  state.workout = { done: {}, cardio: {}, startedAt: plan ? Date.now() : null, context };
  showStatus("");
  renderWorkoutChecklist();
}

workoutLoadBtn.addEventListener("click", () => beginWorkout(workoutPlanSelect.value));
workoutResetBtn.addEventListener("click", () => beginWorkout(
  state.workout.context?.plan.id ?? workoutPlanSelect.value
));

function workoutEntry(item, station, values = item){
  const strength = Object.fromEntries(["weight", "sets", "reps"].map(key =>
    [key, values[key] === "" || values[key] == null ? "" : Number(values[key])]));
  return { stationId: item.stationId,
    ...(stationTypeOf(station) === "cardio" ? cardioValues(values) : strength) };
}

function lockWorkoutDraft(){
  workoutChecklist.inert = pendingWorkout?.mode === "live";
  historicalItems.inert = pendingWorkout?.mode === "historical";
  historicalDate.disabled = historicalDuration.disabled = historicalPlan.disabled = historicalItems.inert;
}

function currentWorkoutContext(draft){
  return workoutContext(state.plans.find(p => p.id === draft.payload.planId));
}

function compatibleWorkout(before, current){
  return current?.plan.items.length === before.plan.items.length && current.plan.items.every((item, index) =>
    item.stationId === before.plan.items[index].stationId && current.stations[index] &&
    stationTypeOf(current.stations[index]) === stationTypeOf(before.stations[index]));
}

async function submitWorkout(mode, context, payload){
  if (busy || (pendingWorkout && pendingWorkout.mode !== mode)) return false;
  pendingWorkout ??= { mode, context, payload, operationId: uid(), expected: etag, uncertain: false };
  const draft = pendingWorkout;
  lockWorkoutDraft();
  const saved = await runChange(async () => {
    if (draft.uncertain) {
      try {
        const { data: receipt } = await api("operations/" + draft.operationId);
        if (receipt.operationId !== draft.operationId || !Number.isSafeInteger(receipt.revision)) {
          throw new Error("Ogiltigt kvitto.");
        }
        try { await refresh(); } catch { reloadState.hidden = false; }
        return;
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    const current = currentWorkoutContext(draft);
    if (!draft.uncertain && JSON.stringify(current) !== JSON.stringify(draft.context)) {
      if (!compatibleWorkout(draft.context, current) ||
          !confirm("Planen har ändrats. Vill du spara passet med dina angivna värden i den uppdaterade planen?")) {
        throw Object.assign(new Error("Changed plan"), { status: 409 });
      }
    }
    try {
      const result = await post("mutations", JSON.stringify({
        operationId: draft.operationId, action: "workout.register", payload: draft.payload
      }), { "If-Match": draft.expected });
      applyState(result.data.state, result.etag);
    } catch (error) {
      draft.uncertain = !error.status || error.status >= 500;
      throw error;
    }
  }, mode === "live" ? showStatus : message => {
    syncStatus.textContent = message;
    document.getElementById("historicalStatus").textContent = message;
  });
  if (saved || !draft.uncertain) pendingWorkout = null;
  lockWorkoutDraft();
  if (!saved && !draft.uncertain &&
      JSON.stringify(currentWorkoutContext(draft)) !== JSON.stringify(draft.context)) {
    showStatus("Planen har ändrats. Passet är kvar här. Kontrollera värdena innan du försöker igen.");
  }
  return saved;
}

workoutFinishBtn.addEventListener("click", async () => {
  if (!etag || busy) return;
  const context = state.workout.context || workoutContext(getWorkoutPlan());
  const plan = context?.plan;
  if (!plan?.items.length) return;
  for (const input of workoutChecklist.querySelectorAll("[data-cardio-idx]")) {
    if (!input.reportValidity()) return;
  }
  state.workout.context = context;
  const now = new Date();
  const started = state.workout.startedAt;
  const payload = {
    sessionId: uid(), planId: plan.id, durationMin: started == null ? null : Math.round((now.getTime() - started) / 60000),
    ts: now.getTime(), date: formatDateRoundedToMinute(now), mode: "live", entries: plan.items.map((item, index) =>
      workoutEntry(item, context.stations[index], state.workout.cardio[index] ?? item))
  };
  const duration = pendingWorkout ? pendingWorkout.payload.durationMin : payload.durationMin;
  if (!await submitWorkout("live", context, payload)) return;
  state.workout = { done: {}, cardio: {}, startedAt: null, context: null };
  showStatus(duration == null ? "Passet sparades." : "Passet sparades. Total tid: " + duration + " min.");
  renderWorkoutChecklist();
  document.querySelector('.tab[data-tab="history"]').click();
});

function getWorkoutPlan(){
  return state.workout.context?.plan ?? state.plans.find(p => p.id === workoutPlanSelect.value);
}

function renderWorkoutSelectors(){
  const prev = workoutPlanSelect.value;
  workoutPlanSelect.innerHTML = "";
  const plansSorted = state.plans.slice().sort((a,b)=>a.name.localeCompare(b.name,"sv"));
  plansSorted.forEach(p => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    workoutPlanSelect.appendChild(opt);
  });
  if (plansSorted.length){
    workoutPlanSelect.value = plansSorted.some(p => p.id === prev) ? prev : plansSorted[0].id;
  }
}

function renderWorkoutChecklist(){
  const p = getWorkoutPlan();
  if (!p){
    workoutChecklist.innerHTML = `<div class="muted">Skapa en plan under “Planer” först.</div>`;
    return;
  }
  if (!p.items.length){
    workoutChecklist.innerHTML = `<div class="muted">Planen är tom. Lägg till stationer under “Planer”.</div>`;
    return;
  }

  const html = p.items.map((it, idx) => {
    const st = state.workout.context ? state.workout.context.stations[idx] : state.stations.find(s => s.id === it.stationId);
    const name = st?.name ?? "(saknad station)";
    const done = !!state.workout.done[idx];
    const badge = done ? `<span class="badge done">Klar</span>` : `<span class="badge">Pågår</span>`;
    const meta = [
      it.weight != null && it.weight !== "" ? `${it.weight} kg` : null,
      it.sets != null && it.sets !== "" ? `${it.sets} set` : null,
      it.reps != null && it.reps !== "" ? `${it.reps} reps` : null
    ].filter(Boolean).join(" • ");

    return `
      <div class="rowline workout-row">
        <input type="checkbox" class="workout-check" data-widx="${idx}" ${done ? "checked" : ""} />
    
        <div class="grow workout-info">
          <div class="workout-title-row">
            <div class="workout-name">${escapeHtml(name)}</div>
            ${badge}
          </div>
    
          ${stationTypeOf(st) === "cardio" ? cardioInputs(state.workout.cardio?.[idx] ?? it, `data-cardio-idx="${idx}"`) : `<div class="workout-stats">
            <span class="workout-stat">Vikt: ${escapeHtml(it.weight ?? "—")}</span>
            <span class="workout-stat">Set: ${escapeHtml(it.sets ?? "—")}</span>
            <span class="workout-stat">Reps: ${escapeHtml(it.reps ?? "—")}</span>
          </div>`}
        </div>
      </div>
    `;
  }).join("");

  workoutChecklist.innerHTML = html;

  workoutChecklist.querySelectorAll("[data-cardio-idx]").forEach(input => {
    input.addEventListener("input", () => {
      const idx = Number(input.dataset.cardioIdx);
      state.workout.context ??= workoutContext(p);
      state.workout.startedAt ??= Date.now();
      state.workout.cardio[idx] ??= cardioValues(p.items[idx]);
      state.workout.cardio[idx][input.dataset.field] = input.dataset.field === "comment"
        ? input.value : input.value === "" ? "" : Number(input.value);
    });
  });

  workoutChecklist.querySelectorAll('input[type="checkbox"][data-widx]').forEach(cb => {
    cb.addEventListener("change", () => {
      const idx = Number(cb.dataset.widx);
      state.workout.context ??= workoutContext(p);
      state.workout.startedAt ??= Date.now();
      state.workout.done[idx] = cb.checked;
      // re-render bara för badge (enkel lösning)
      renderWorkoutChecklist();
    });
  });
}


// Explicit identity for new sessions; preserve legacy date/name grouping.
const sessionKey = r => r.sessionId ? 'id:' + r.sessionId : JSON.stringify([r.date, r.planName]);
const historyTime = r => parseSvDateToDate(r.date)?.getTime() ?? r.ts ?? 0;
function historySessions(){
  const groups = new Map();
  for (const row of state.history){
    const key = sessionKey(row);
    if (!groups.has(key)) groups.set(key, {...row, key, rows:[]});
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].sort((a,b) => historyTime(b)-historyTime(a));
}
let selectedSessionKey = null;
const sessionList = document.getElementById('historySessions');
const selection = document.getElementById('historySelection');
function renderSessionList(){
  const sessions = historySessions();
  sessionList.innerHTML = sessions.length ? sessions.map((s,i) =>
    '<button type="button" class="ghost" data-session="'+i+'" aria-pressed="'+(s.key === selectedSessionKey)+'">'+escapeHtml(s.date)+' · '+escapeHtml(s.planName)+'</button>').join('') : '<div class="muted">Inga registrerade pass.</div>';
  sessionList.querySelectorAll('[data-session]').forEach(btn => btn.addEventListener('click', () => {
    selectedSessionKey = sessions[Number(btn.dataset.session)].key;
    renderSessionList();
  }));
  const selected = sessions.find(s => s.key === selectedSessionKey);
  selection.hidden = !selected;
  document.getElementById('historySelectionTitle').textContent = selected ? selected.date+' · '+selected.planName : '';
  document.getElementById('historyDetails').innerHTML = selected ? '<p>Total tid: '+escapeHtml(selected.durationMin ?? '—')+' min</p>' + selected.rows.map(r =>
    '<div class="item"><div><strong>'+escapeHtml(r.stationName)+'</strong><div>'+(stationTypeOf(r) === 'cardio' ?
      formatCardioDuration(r)+' · '+escapeHtml(r.distanceKm)+' km · '+escapeHtml(r.comment) :
      escapeHtml(r.weight)+' kg · '+escapeHtml(r.sets)+' set · '+escapeHtml(r.reps)+' reps')+'</div></div></div>').join('') : '';
}
document.getElementById('historyDeleteBtn').addEventListener('click', async () => {
  const selected = historySessions().find(s => s.key === selectedSessionKey);
  if (!selected || !confirm('Ta bort passet ”'+selected.planName+'” ('+selected.date+')? Detta kan inte ångras.')) return;
  if (await mutate("workout.delete", { sessionKey: selected.key })) {
    selectedSessionKey = null;
    renderHistory();
  }
});
const historicalForm = document.getElementById('historicalForm');
const historicalPlan = document.getElementById('historicalPlan');
const historicalDate = document.getElementById('historicalDate');
const historicalDuration = document.getElementById('historicalDuration');
const historicalItems = document.getElementById('historicalItems');
let historicalDraft = null;
function renderHistoricalItems(){
  const p = state.plans.find(p => p.id === historicalPlan.value);
  historicalDraft = workoutContext(p);
  const latest = p && historySessions().find(s => (s.planId ? s.planId === p.id : s.planName === p.name) && s.durationMin != null && s.durationMin !== '');
  historicalDuration.value = latest ? latest.durationMin : '';
  historicalItems.innerHTML = p ? p.items.map((it,idx) => {
    const st = state.stations.find(s => s.id === it.stationId);
    return '<div class="card"><h3>'+escapeHtml(st?.name ?? '(saknad station)')+'</h3>' +
      (stationTypeOf(st) === 'cardio' ? cardioInputs(cardioValues(), 'data-hidx="'+idx+'"') : '<div class="grid">'+
        [['weight','Vikt (kg)',0,'any'],['sets','Set',1,1],['reps','Reps',1,1]].map(([field,label,min,step]) =>
          '<label>'+label+'<input data-hidx="'+idx+'" data-field="'+field+'" type="number" min="'+min+'" step="'+step+'" value="'+escapeHtml(it[field] ?? '')+'"></label>').join('')+'</div>')+'</div>';
  }).join('') : '';
  document.getElementById('historicalStatus').textContent = !p || !p.items.length ? 'Välj ett pass med stationer innan du sparar.' : '';
}
document.getElementById('historyAddBtn').addEventListener('click', () => {
  if (busy || pendingWorkout || historicalDraft) return;
  historicalForm.hidden = false;
  const now = new Date();
  historicalDate.value = now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0');
  historicalPlan.innerHTML = state.plans.map(p => '<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.name)+'</option>').join('');
  historicalPlan.value = state.plans[0]?.id ?? '';
  renderHistoricalItems();
});
historicalPlan.addEventListener('change', renderHistoricalItems);
document.getElementById('historicalCancel').addEventListener('click', () => { if (!busy && !pendingWorkout) { historicalForm.hidden = true; historicalDraft = null; } });
historicalForm.addEventListener('submit', async e => {
  e.preventDefault();
  if (!etag || busy) return;
  const p = historicalDraft?.plan;
  const date = historicalDate.value+' 12:00';
  const parsed = parseSvDateToDate(date);
  if (!p || !p.items.length || !/^\d{4}-\d{2}-\d{2}$/.test(historicalDate.value) || !parsed) return;
  if (!historicalDuration.reportValidity()) return;
  const items = p.items.map(it => ({...it}));
  for (const input of historicalItems.querySelectorAll('[data-hidx]')){
    if (!input.reportValidity()) return;
    items[Number(input.dataset.hidx)][input.dataset.field] = input.dataset.field === 'comment' || input.value === '' ? input.value : Number(input.value);
  }
  const payload = { sessionId: uid(), planId: p.id, ts: parsed.getTime(), date, mode: "historical",
    durationMin: historicalDuration.value === '' ? null : Number(historicalDuration.value),
    entries: items.map((item, index) => workoutEntry(item, historicalDraft.stations[index])) };
  const registeredId = pendingWorkout?.payload.sessionId ?? payload.sessionId;
  if (!await submitWorkout("historical", historicalDraft, payload)) {
    document.getElementById("historicalStatus").textContent = syncStatus.textContent;
    return;
  }
  historicalDraft = null;
  historicalForm.hidden = true;
  selectedSessionKey = "id:" + registeredId;
  renderHistory();
});

// ---------- Historik ----------
const exportCsvBtn = document.getElementById("exportCsvBtn");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");
const historyTable = document.getElementById("historyTable");
const historySummary = document.getElementById("historySummary");

exportCsvBtn.addEventListener("click", () => {
  if (!state.history.length){
    alert("Ingen historik att exportera.");
    return;
  }

  const header = ["datum", "plan", "station", "vikt", "set", "reps", "typ", "timmar", "minuter", "sekunder", "distans_km", "kommentar"];
  const rows = state.history.map(r => ([
    r.date, r.planName, r.stationName, r.weight, r.sets, r.reps, stationTypeOf(r),
    r.hours, r.minutes, r.seconds, r.distanceKm, r.comment
  ]));

  // semikolon funkar bra i svensk Excel
  const csv = [header, ...rows]
    .map(cols => cols.map(escapeCsv).join(";"))
    .join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = "ett-pass-till-historik.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();

  URL.revokeObjectURL(url);
});

const importCsvBtn  = document.getElementById("importCsvBtn");
const importCsvFile = document.getElementById("importCsvFile");

importCsvBtn.addEventListener("click", () => {
  importCsvFile.click();
});

importCsvFile.addEventListener("change", async () => {
  const file = importCsvFile.files[0];
  if (!file) return;

  const text = await file.text();
  const lines = parseCsv(text).filter(cols => cols.some(value => value.trim()));
  if (lines.length < 2) {
    alert("CSV-filen verkar tom.");
    return;
  }

  const header = lines[0].map(h => h.trim().toLowerCase());

  const idx = (name) => header.indexOf(name);

  const iDate    = idx("datum");
  const iPlan    = idx("plan");
  const iStation = idx("station");
  const iWeight  = idx("vikt");
  const iSets    = idx("set");
  const iReps    = idx("reps");

  if ([iDate, iPlan, iStation].some(i => i === -1)) {
    alert("CSV-filen saknar nödvändiga kolumner.");
    return;
  }

  const imported = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i];

    imported.push({
      ts: Date.now() - i * 1000,   // behåller ordning
      date: cols[iDate]?.trim() || "",
      planName: cols[iPlan]?.trim() || "",
      stationName: cols[iStation]?.trim() || "",
      weight: cols[iWeight]?.trim() || "",
      sets: cols[iSets]?.trim() || "",
      reps: cols[iReps]?.trim() || "",
      ...(cols[idx("typ")]?.trim() === "cardio" ? {
        type: "cardio",
        hours: Number(cols[idx("timmar")] || 0),
        minutes: Number(cols[idx("minuter")] || 0),
        seconds: Number(cols[idx("sekunder")] || 0),
        distanceKm: Number((cols[idx("distans_km")] || "0").replace(",", ".")),
        comment: cols[idx("kommentar")] || ""
      } : {}),
      durationMin: null
    });
  }

  if (await mutate("history.append", { rows: imported })) {
    importCsvFile.value = "";
    alert("Importerade " + imported.length + " historikrader.");
  }
});


const exportAllBtn = document.getElementById("exportAllBtn");
const importAllBtn = document.getElementById("importAllBtn");
const importAllFile = document.getElementById("importAllFile");

const backupStatus = document.getElementById("backupStatus");
const backupFallback = document.getElementById("backupFallback");
const backupText = document.getElementById("backupText");
const downloadBackupBtn = document.getElementById("downloadBackupBtn");
let preparedBackup = null;
const backupUrls = new Set();

function downloadPreparedBackup(){
  if (!preparedBackup) return;
  let a;
  try {
    a = document.createElement("a");
    if (!("download" in a)) throw new Error("Nedladdning stöds inte i den här webbläsaren.");
    const url = URL.createObjectURL(preparedBackup.blob);
    // Keep URLs alive while the page is open; Safari may consume them later.
    backupUrls.add(url);
    a.href = url;
    a.download = preparedBackup.name;
    document.body.appendChild(a);
    a.click();
    backupStatus.textContent = "Nedladdning begärd. Kontrollera Hämtningar eller appen Filer. Appen kan inte bekräfta att filen sparats. Om inget händer kan du kopiera backuptexten nedan.";
  } catch (error) {
    backupStatus.textContent = `Kunde inte starta nedladdningen: ${error?.message || error}. Kopiera backuptexten nedan eller försök exportera igen.`;
  } finally {
    a?.remove();
  }
}

function shareableBackup(text){
  if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function" || typeof File !== "function") return null;
  for (const type of ["application/json", "text/plain"]){
    const file = new File([text], preparedBackup.name, { type });
    try { if (navigator.canShare({ files: [file] })) return file; } catch { /* Use download. */ }
  }
  return null;
}

exportAllBtn.addEventListener("click", async () => {
  if (exportAllBtn.disabled || !etag || busy) return;
  exportAllBtn.disabled = true;
  try {
    if (!preparedBackup) {
      backupStatus.textContent = "Förbereder komplett backup…";
      const result = await api("export");
      if (result.etag !== etag || busy) {
        if (!busy) await loadState();
        backupStatus.textContent = "Datan har uppdaterats. Förbered backupen igen.";
        return;
      }
      const text = JSON.stringify(result.data);
      preparedBackup = {
        name: "ett-pass-till-backup.json", text,
        blob: new Blob([text], { type: "application/json;charset=utf-8" })
      };
      backupText.value = text;
      backupFallback.hidden = false;
      preparedBackup.file = shareableBackup(text);
      if (preparedBackup.file) {
        exportAllBtn.textContent = "Dela backup (JSON)";
        backupStatus.textContent = "Backup klar. Tryck på Dela backup eller välj nedladdning.";
        return;
      }
    }
    const { file } = preparedBackup;
    if (file){
      backupStatus.textContent = "Välj Spara i Filer i delningsrutan och bekräfta var backupen ska sparas.";
      try {
        await navigator.share({ files: [file] });
        backupStatus.textContent = "Delningen avslutades utan rapporterat fel. Kontrollera att backupen finns i Filer eller hos mottagaren; appen kan inte bekräfta att filen sparats.";
      } catch (error) {
        backupStatus.textContent = error?.name === "AbortError"
          ? "Delningen avbröts eller ingen mottagare var tillgänglig. Ingen sparad fil har bekräftats. Försök igen eller välj Ladda ner backup."
          : `Delningen misslyckades: ${error?.message || error}. Försök igen eller välj Ladda ner backup. Du kan också kopiera backuptexten.`;
        // A separate tap on Download provides fresh user activation after failure.
      }
    } else {
      downloadPreparedBackup();
    }
  } catch (error) {
    backupStatus.textContent = "Kunde inte skapa en komplett backup. Försök igen.";
  } finally {
    exportAllBtn.disabled = false;
    downloadBackupBtn.disabled = false;
  }
});

downloadBackupBtn.addEventListener("click", downloadPreparedBackup);
window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  backupUrls.forEach(url => URL.revokeObjectURL(url));
  backupUrls.clear();
});

importAllBtn.addEventListener("click", () => importAllFile.click());

function importSummary({ stations, plans, workoutSessions, historyRows }){
  return [
    stations + (stations === 1 ? " station" : " stationer"),
    plans + (plans === 1 ? " plan" : " planer"),
    workoutSessions + " pass",
    historyRows + (historyRows === 1 ? " historikrad" : " historikrader")
  ].join(", ");
}

function importWarnings({ summary, rawPrimaryParity }){
  const messages = [];
  if (Object.values(summary.duplicates).some(Boolean)) messages.push("Filen innehåller dubbletter.");
  if (summary.integrity.missingPlanStationRefs || summary.integrity.missingHistoryPlanRefs)
    messages.push("Vissa stationer eller planer som filen hänvisar till saknas.");
  if (summary.integrity.inconsistentModernSessions) messages.push("Vissa rader inom samma pass har olika uppgifter.");
  if (summary.integrity.invalidDates) messages.push("Vissa historikrader har datum som inte kan tolkas.");
  if (Object.values(rawPrimaryParity).includes(false)) messages.push("En äldre lagringskopia skiljer sig från filens huvuddata.");
  return messages.length ? "\n\nKontrollera: " + messages.join(" ") : "";
}

importAllFile.addEventListener("change", async () => {
  const file = importAllFile.files?.[0];
  if (!file) return;

  try {
    if (busy || pendingWorkout || !etag) return;
    const bytes = await file.arrayBuffer();
    const preview = await post("import/preview", bytes);
    const { summary, current, digest } = preview.data;
    if (!confirm("Ersätta appens data?\n\nNu: " + importSummary(current) + ".\nEfter import: " +
      importSummary(summary) + "." + importWarnings(preview.data))) return;
    const saved = await runChange(async () => {
      const result = await post("import", bytes, {
        "If-Match": preview.etag, "X-Backup-SHA256": digest, "X-Operation-Id": uid()
      });
      applyState(result.data.state, result.etag);
    });
    backupStatus.textContent = saved ? "Import klar." : syncStatus.textContent;
  } catch (error) {
    backupStatus.textContent = error.status === 400 || error.status === 422
      ? "Backupfilen kunde inte valideras. Ingen import gjordes." : failureMessage(error);
  } finally {
    importAllFile.value = "";
  }
});

const rebuildFromHistoryBtn = document.getElementById("rebuildFromHistoryBtn");

rebuildFromHistoryBtn.addEventListener("click", () => {
  if (state.history.length && confirm("Återskapa stationer och planer från historiken?"))
    return mutate("history.rebuild", { confirm: true });
});

clearHistoryBtn.addEventListener("click", () => {
  if (confirm("Rensa all historik?")) return mutate("history.clear", { confirm: true });
});

function parseSvDateToDate(s){
  // klarar "2026-01-05 15:49" och "2026-01-05 15:49:12"
  if (!s) return null;
  const t = s.trim().replace(" ", "T");
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d;
}

function isoWeekKey(d){
  // ISO week: YYYY-Www
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(),0,1));
  const weekNo = Math.ceil((((date - yearStart) / 86400000) + 1)/7);
  const yyyy = date.getUTCFullYear();
  return `${yyyy}-W${String(weekNo).padStart(2,"0")}`;
}

function renderHistory(){
  renderSessionList();
  // Summering
  if (historySummary){
    if (!state.history.length){
      historySummary.innerHTML = `<div class="muted">Ingen historik att summera ännu.</div>`;
    } else {
      // “Pass” = gruppera på (date + planName) – funkar med ditt format
      const passMap = new Map(historySessions().map(s => [s.key, s]));

      const passCount = passMap.size;

      // total tid (om du har durationMin)
      let totalMin = 0;
      let hasAnyDuration = false;
      for (const p of passMap.values()){
        if (p.durationMin != null && !isNaN(p.durationMin)){
          totalMin += Number(p.durationMin);
          hasAnyDuration = true;
        }
      }

      // per vecka
      const weekMap = new Map(); // weekKey -> {passes, minutes}
      for (const p of passMap.values()){
        const d = parseSvDateToDate(p.date);
        if (!d) continue;
        const wk = isoWeekKey(d);
        if (!weekMap.has(wk)) weekMap.set(wk, { passes: 0, minutes: 0 });
        const w = weekMap.get(wk);
        w.passes++;
        if (p.durationMin != null && !isNaN(p.durationMin)){
          w.minutes += Number(p.durationMin);
        }
      }

      const weeksSorted = Array.from(weekMap.entries()).sort((a,b)=>a[0] < b[0] ? 1 : -1).slice(0, 6);

      historySummary.innerHTML = `
        <h3>Summering</h3>
        <div class="muted">Antal pass: <strong>${passCount}</strong></div>
        <div class="muted">Total tid: <strong>${hasAnyDuration ? totalMin + " min" : "—"}</strong></div>
        <hr class="sep">
        <div class="muted"><strong>Senaste veckor</strong></div>
        <div class="tableWrap">
          <table>
            <thead><tr><th>Vecka</th><th>Pass</th><th>Tid (min)</th></tr></thead>
            <tbody>
              ${weeksSorted.map(([wk,v]) => `
                <tr><td>${wk}</td><td>${v.passes}</td><td>${hasAnyDuration ? v.minutes : "—"}</td></tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `;
    }
  }

  if (!state.history.length){
    historyTable.innerHTML = `<div class="muted">Ingen historik ännu. Kör ett pass under “Träning”.</div>`;
    return;
  }

  const hasCardio = state.history.some(r => stationTypeOf(r) === "cardio");
  const rows = state.history.slice().sort((a,b) => historyTime(b)-historyTime(a)).map(r => `
    <tr>
      <td>${escapeHtml(r.date)}</td>
      <td>${escapeHtml(r.planName)}</td>
      <td>${escapeHtml(r.stationName)}</td>
      <td>${escapeHtml(r.weight)}</td>
      <td>${escapeHtml(r.sets)}</td>
      <td>${escapeHtml(r.reps)}</td>
      ${hasCardio ? (stationTypeOf(r) === "cardio" ? `
        <td>${escapeHtml(formatCardioDuration(r))}</td>
        <td>${escapeHtml(r.distanceKm)} km</td>
        <td class="history-comment">${escapeHtml(r.comment)}</td>` : '<td></td><td></td><td></td>') : ""}
    </tr>
  `).join("");

  historyTable.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Datum</th>
          <th>Plan</th>
          <th>Station</th>
          <th>Vikt</th>
          <th>Set</th>
          <th>Reps</th>
          ${hasCardio ? "<th>Tid (tt:mm:ss)</th><th>Distans</th><th>Kommentar</th>" : ""}
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

// ---------- Init ----------
window.addEventListener("beforeunload", event => {
  if (pendingWorkout || state.workout.startedAt !== null || state.workout.context || historicalDraft) {
    event.preventDefault();
    event.returnValue = "";
  }
});
const initialLoad = loadState();
