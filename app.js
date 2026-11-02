/* Ett Pass Till — superenkel gymapp (offline/localStorage) */
const APP_VERSION = window.EPT_VERSION || "?";

const vEl = document.getElementById("appVersion");
if (vEl) {
  vEl.textContent = `v${APP_VERSION}`;
}

const LS = {
  stations: "ept_stations_v1",
  plans: "ept_plans_v1",
  history: "ept_history_v1",
};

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

const uid = () => Math.random().toString(16).slice(2) + Date.now().toString(16);

function setVersionText(v){
  const el = document.getElementById("appVersion");
  if (el) el.textContent = `v${v}`;
}

document.addEventListener("DOMContentLoaded", () => {
  // fallback
  setVersionText(APP_VERSION);

  // fråga service worker om version
  if (navigator.serviceWorker?.controller) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "SW_VERSION") {
        setVersionText(event.data.value);
      }
    });
    navigator.serviceWorker.controller.postMessage("GET_SW_VERSION");
  }
});

document.addEventListener("DOMContentLoaded", () => {
  const v = document.getElementById("appVersion");
  if (v) v.textContent = `v${APP_VERSION}`;
});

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

function load(key, fallback){
  try{
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  }catch{
    return fallback;
  }
}
function save(key, value){
  localStorage.setItem(key, JSON.stringify(value));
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

const state = {
  stations: load(LS.stations, []),
  plans: load(LS.plans, []),  // {id,name,items:[{stationId, weight, sets, reps}]}
  history: load(LS.history, []), // {ts, date, planName, stationName, weight, sets, reps}
  workout: { planId: null, done: {}, startedAt: null }

  // ---- tidigare kod  workout: { planId: null, done: {} } ----
};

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

stationForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = stationName.value.trim();
  if (!name) return;

  const w = stationDefaultWeight.value === "" ? null : Number(stationDefaultWeight.value);
  const s = stationDefaultSets.value === "" ? null : Number(stationDefaultSets.value);
  const r = stationDefaultReps.value === "" ? null : Number(stationDefaultReps.value);

  const id = stationId.value || uid();

  const existingIdx = state.stations.findIndex(x => x.id === id);
  const obj = { ...state.stations[existingIdx], id, name, type: stationType.value, defaultWeight: w, defaultSets: s, defaultReps: r };

  if (existingIdx >= 0) state.stations[existingIdx] = obj;
  else state.stations.push(obj);

  save(LS.stations, state.stations);
  clearStationForm();
  renderStations();
  renderPlanSelectors();
  renderWorkoutSelectors();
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
            <button class="ghost" data-edit="${s.id}">Edit</button>
            <button class="danger" data-del="${s.id}">Ta bort</button>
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
    btn.addEventListener("click", () => {
      const id = btn.dataset.del;
      // Ta bort station från plan-items också
      state.stations = state.stations.filter(x => x.id !== id);
      state.plans.forEach(p => p.items = p.items.filter(it => it.stationId !== id));

      save(LS.stations, state.stations);
      save(LS.plans, state.plans);
      renderStations();
      renderPlanSelectors();
      renderPlanEditor();
      renderWorkoutSelectors();
      renderWorkoutChecklist();
    });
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

planCreateForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = planNameInput.value.trim();
  if (!name) return;

  state.plans.push({ id: uid(), name, items: [] });
  save(LS.plans, state.plans);
  planNameInput.value = "";
  renderPlanSelectors(true);
  renderPlanEditor();
  renderWorkoutSelectors();
});

planSelect.addEventListener("change", () => {
  renderPlanEditor();
});

planRenameBtn.addEventListener("click", () => {
  const p = getSelectedPlan();
  if (!p) return;
  const newName = prompt("Nytt namn på plan:", p.name);
  if (!newName) return;
  p.name = newName.trim();
  save(LS.plans, state.plans);
  renderPlanSelectors(true);
  renderWorkoutSelectors();
  renderHistory(); // planName visas där
});

planDeleteBtn.addEventListener("click", () => {
  const p = getSelectedPlan();
  if (!p) return;
  if (!confirm(`Ta bort "${p.name}"?`)) return;
  state.plans = state.plans.filter(x => x.id !== p.id);
  save(LS.plans, state.plans);
  renderPlanSelectors(true);
  renderPlanEditor();
  renderWorkoutSelectors();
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
  p.items.push(item);
  save(LS.plans, state.plans);
  renderPlanEditor();
});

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
    planSelect.value = keepSelection && prev ? prev : plansSorted[0].id;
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

function renderPlanEditor(){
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
        <td><input data-pidx="${idx}" data-field="weight" type="number" step="0.5" min="0" value="${it.weight ?? ""}" placeholder="kg"></td>
        <td><input data-pidx="${idx}" data-field="sets" type="number" step="1" min="1" value="${it.sets ?? ""}" placeholder="set"></td>
        <td><input data-pidx="${idx}" data-field="reps" type="number" step="1" min="1" value="${it.reps ?? ""}" placeholder="reps"></td>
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
      if (cardioFields.includes(field) && !inp.reportValidity()) return;
      const val = field === "comment" ? inp.value : inp.value === "" ? null : Number(inp.value);
      p.items[idx][field] = val;
      save(LS.plans, state.plans);
    });
  });

  planItemsEditor.querySelectorAll("[data-remove]").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.remove);
      p.items.splice(idx, 1);
      save(LS.plans, state.plans);
      renderPlanEditor();
    });
  });
}

// ---------- Träning ----------
const workoutPlanSelect = document.getElementById("workoutPlanSelect");
const workoutLoadBtn = document.getElementById("workoutLoadBtn");
const workoutChecklist = document.getElementById("workoutChecklist");
const workoutFinishBtn = document.getElementById("workoutFinishBtn");
const workoutResetBtn = document.getElementById("workoutResetBtn");

workoutLoadBtn.addEventListener("click", () => {
  state.workout.planId = workoutPlanSelect.value || null;
  state.workout.done = {};
  state.workout.cardio = {};
  state.workout.startedAt = Date.now();   // <-- NY
  renderWorkoutChecklist();
});

workoutResetBtn.addEventListener("click", () => {
  state.workout.done = {};
  state.workout.cardio = {};
  state.workout.startedAt = Date.now(); // starta om tiden vid reset
  renderWorkoutChecklist();
});

workoutFinishBtn.addEventListener("click", () => {
  const p = getWorkoutPlan();
  if (!p) return;
 
  // Validate before writing any history; incomplete/invalid cardio entries stay editable.
  for (const input of workoutChecklist.querySelectorAll("[data-cardio-idx]")) {
    if (!input.reportValidity()) return;
  }
  const started = state.workout.startedAt;
  const ended = Date.now();

  // total tid i minuter, avrundat till närmaste minut (du kan ändra till floor om du vill)
  const totalMinutes = started ? Math.round((ended - started) / 60000) : null;

  const totalText = totalMinutes == null
    ? ""
    : `\nTotal tid: ${totalMinutes} min.`;

  const now = new Date();
  const date = formatDateRoundedToMinute(now);
  const sessionId = uid();

  // Spara en rad per station (med planens värden)
  p.items.forEach((it, idx) => {
    const st = state.stations.find(s => s.id === it.stationId);
    state.history.unshift({
      sessionId, planId: p.id, durationMin: totalMinutes,
      ts: now.getTime(),
      date,
      planName: p.name,
      stationName: st?.name ?? "(saknad station)",
      ...(stationTypeOf(st) === "cardio"
        ? { type: "cardio", ...cardioValues(state.workout.cardio?.[idx] ?? it) }
        : {}),
      weight: stationTypeOf(st) === "cardio" ? "" : it.weight ?? "",
      sets: stationTypeOf(st) === "cardio" ? "" : it.sets ?? "",
      reps: stationTypeOf(st) === "cardio" ? "" : it.reps ?? ""
    });
  });

  save(LS.history, state.history);

  // Efter avslut: nollställ checklista men behåll plan-val
  state.workout.done = {};
  state.workout.cardio = {};
  renderWorkoutChecklist();

  // hoppa till Historik
  alert(`Passet "${p.name}" sparat i historiken.${totalText}`);

  document.querySelector('.tab[data-tab="history"]').click();
});

function getWorkoutPlan(){
  const id = state.workout.planId || workoutPlanSelect.value;
  return state.plans.find(p => p.id === id) || null;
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
    workoutPlanSelect.value = prev || plansSorted[0].id;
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
    const st = state.stations.find(s => s.id === it.stationId);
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
            <span class="workout-stat">Vikt: ${it.weight ?? "—"}</span>
            <span class="workout-stat">Set: ${it.sets ?? "—"}</span>
            <span class="workout-stat">Reps: ${it.reps ?? "—"}</span>
          </div>`}
        </div>
      </div>
    `;
  }).join("");

  workoutChecklist.innerHTML = html;

  workoutChecklist.querySelectorAll("[data-cardio-idx]").forEach(input => {
    input.addEventListener("input", () => {
      const idx = Number(input.dataset.cardioIdx);
      state.workout.cardio ??= {};
      state.workout.cardio[idx] ??= cardioValues(p.items[idx]);
      state.workout.cardio[idx][input.dataset.field] = input.dataset.field === "comment"
        ? input.value : input.value === "" ? "" : Number(input.value);
    });
  });

  workoutChecklist.querySelectorAll('input[type="checkbox"][data-widx]').forEach(cb => {
    cb.addEventListener("change", () => {
      const idx = Number(cb.dataset.widx);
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
document.getElementById('historyDeleteBtn').addEventListener('click', () => {
  const selected = historySessions().find(s => s.key === selectedSessionKey);
  if (!selected || !confirm('Ta bort passet ”'+selected.planName+'” ('+selected.date+')? Detta kan inte ångras.')) return;
  const next = state.history.filter(r => sessionKey(r) !== selected.key);
  try { save(LS.history, next); } catch { alert('Kunde inte ta bort passet. Försök igen.'); return; }
  state.history = next;
  selectedSessionKey = null;
  renderHistory();
});
const historicalForm = document.getElementById('historicalForm');
const historicalPlan = document.getElementById('historicalPlan');
const historicalDate = document.getElementById('historicalDate');
const historicalDuration = document.getElementById('historicalDuration');
const historicalItems = document.getElementById('historicalItems');
let historicalDraft = null;
function renderHistoricalItems(){
  const p = state.plans.find(p => p.id === historicalPlan.value);
  historicalDraft = p ? {planId:p.id, items:p.items.map(it => ({...it}))} : null;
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
  historicalForm.hidden = false;
  const now = new Date();
  historicalDate.value = now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0');
  historicalPlan.innerHTML = state.plans.map(p => '<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.name)+'</option>').join('');
  historicalPlan.value = state.plans[0]?.id ?? '';
  renderHistoricalItems();
});
historicalPlan.addEventListener('change', renderHistoricalItems);
document.getElementById('historicalCancel').addEventListener('click', () => { historicalForm.hidden = true; historicalDraft = null; });
historicalForm.addEventListener('submit', e => {
  e.preventDefault();
  const p = state.plans.find(p => p.id === historicalDraft?.planId);
  const date = historicalDate.value+' 12:00';
  const parsed = parseSvDateToDate(date);
  if (!p || !historicalDraft.items.length || !/^\d{4}-\d{2}-\d{2}$/.test(historicalDate.value) || !parsed) return;
  if (!historicalDuration.reportValidity()) return;
  const items = historicalDraft.items.map(it => ({...it}));
  for (const input of historicalItems.querySelectorAll('[data-hidx]')){
    if (!input.reportValidity()) return;
    items[Number(input.dataset.hidx)][input.dataset.field] = input.dataset.field === 'comment' || input.value === '' ? input.value : Number(input.value);
  }
  const sessionId = uid();
  const rows = items.map(it => {
    const st = state.stations.find(s => s.id === it.stationId);
    const cardio = stationTypeOf(st) === 'cardio';
    return {sessionId, planId:p.id, ts:parsed.getTime(), date, planName:p.name,
      durationMin:historicalDuration.value === '' ? null : Number(historicalDuration.value), stationName:st?.name ?? '(saknad station)',
      ...(cardio ? {type:'cardio', ...cardioValues(it)} : {}),
      weight:cardio ? '' : it.weight ?? '', sets:cardio ? '' : it.sets ?? '', reps:cardio ? '' : it.reps ?? ''};
  });
  const next = [...rows, ...state.history].sort((a,b) => historyTime(b)-historyTime(a));
  try { save(LS.history, next); }
  catch { document.getElementById('historicalStatus').textContent = 'Kunde inte spara. Försök igen.'; return; }
  state.history = next;
  historicalDraft = null; // A repeated submit cannot insert the same draft twice.
  historicalForm.hidden = true;
  selectedSessionKey = sessionKey(rows[0]);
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

  state.history = [...imported, ...state.history];
  save(LS.history, state.history);
  renderHistory();

  importCsvFile.value = "";
  alert(`Importerade ${imported.length} historikrader.`);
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

function createBackupPayload(){
  // Include every app-owned key, including settings and unknown future keys.
  // Raw values preserve data even if a stored value is not valid JSON.
  const storage = {};
  const settings = {};
  for (let i = 0; i < localStorage.length; i++){
    const key = localStorage.key(i);
    if (!key?.startsWith("ept_")) continue;
    const value = localStorage.getItem(key);
    storage[key] = value;
    if (!Object.values(LS).includes(key)){
      try { settings[key] = JSON.parse(value); }
      catch { settings[key] = value; }
    }
  }
  return {
    app: "Ett Pass Till",
    backupVersion: 1,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    stations: state.stations,
    plans: state.plans,
    history: state.history,
    settings,
    localStorage: storage
  };
}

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

exportAllBtn.addEventListener("click", async () => {
  if (exportAllBtn.disabled) return;
  exportAllBtn.disabled = true;
  downloadBackupBtn.disabled = true;
  preparedBackup = null;
  backupFallback.hidden = true;
  backupText.value = "";
  backupStatus.textContent = "Förbereder komplett backup…";
  try {
    const text = JSON.stringify(createBackupPayload(), null, 2);
    preparedBackup = {
      name: "ett-pass-till-backup.json",
      blob: new Blob([text], { type: "application/json;charset=utf-8" })
    };
    backupText.value = text;
    backupFallback.hidden = false;

    // No awaits before share(): iOS requires the original tap's user activation.
    let file;
    if (typeof navigator.share === "function" && typeof navigator.canShare === "function" && typeof File === "function"){
      // Some platforms accept plain-text JSON but reject application/json.
      for (const type of ["application/json", "text/plain"]){
        const candidate = new File([text], preparedBackup.name, { type });
        try {
          if (navigator.canShare({ files: [candidate] })) { file = candidate; break; }
        } catch { /* Unsupported file sharing: use the download path. */ }
      }
    }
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
    backupStatus.textContent = `Kunde inte skapa en komplett backup: ${error?.message || error}. Försök igen. Dina lokala data har inte ändrats.`;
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

importAllFile.addEventListener("change", async () => {
  const file = importAllFile.files?.[0];
  if (!file) return;

  try{
    const text = await file.text();
    const data = JSON.parse(text);

    if (!data || typeof data !== "object") throw new Error("Ogiltigt JSON-format");

    const newStations = Array.isArray(data.stations) ? data.stations : [];
    const newPlans    = Array.isArray(data.plans) ? data.plans : [];
    const newHistory  = Array.isArray(data.history) ? data.history : [];

    const ok = confirm(
      `Importera backup?\n\nStationer: ${newStations.length}\nPlaner: ${newPlans.length}\nHistorik: ${newHistory.length}\n\nDetta skriver över allt som finns i appen nu.`
    );
    if (!ok) return;

    state.stations = newStations;
    state.plans = newPlans;
    state.history = newHistory;

    save(LS.stations, state.stations);
    save(LS.plans, state.plans);
    save(LS.history, state.history);

    // Restore app settings when supplied, leaving unrelated/local-only keys intact.
    for (const [key, value] of Object.entries(data.settings ?? {})){
      if (key.startsWith("ept_") && !Object.values(LS).includes(key)) save(key, value);
    }
    for (const [key, value] of Object.entries(data.localStorage ?? {})){
      if (key.startsWith("ept_") && !Object.values(LS).includes(key) && typeof value === "string"){
        localStorage.setItem(key, value);
      }
    }

    // uppdatera UI
    renderStations();
    renderPlanSelectors(true);
    renderPlanEditor();
    renderWorkoutSelectors();
    renderWorkoutChecklist();
    renderHistory();

    alert("Import klar!");
  }catch(e){
    alert("Kunde inte importera JSON-backup: " + (e?.message || e));
  }finally{
    importAllFile.value = "";
  }
});

const rebuildFromHistoryBtn = document.getElementById("rebuildFromHistoryBtn");

rebuildFromHistoryBtn.addEventListener("click", () => {
  if (!state.history.length){
    alert("Ingen historik att återskapa från.");
    return;
  }

  const ok = confirm(
    "Återskapa stationer & planer från historiken?\n\n" +
    "Detta kan skapa dubletter om du redan har stationer/planer.\n" +
    "Tips: Exportera ALLT (JSON) först om du vill kunna backa."
  );
  if (!ok) return;

  // --- 1) Stationer: stationName -> stationId ---
  const stationKey = r => `${stationTypeOf(r)}__${r.stationName ?? r.name}`;
  const nameToId = new Map(state.stations.map(s => [stationKey(s), s.id]));

  for (const r of state.history.slice().sort((a,b) => historyTime(b)-historyTime(a))){
    const name = (r.stationName || "").trim();
    if (!name) continue;

    if (!nameToId.has(stationKey(r))){
      const id = uid();
      nameToId.set(stationKey(r), id);

      state.stations.push({
        id,
        name,
        type: stationTypeOf(r),
        defaultWeight: r.weight === "" ? null : Number(r.weight),
        defaultSets:   r.sets   === "" ? null : Number(r.sets),
        defaultReps:   r.reps   === "" ? null : Number(r.reps),
      });
    }
  }

  // --- 2) Planer: planName -> planObj ---
  const planByName = new Map(state.plans.map(p => [p.name, p]));
  const seen = new Set(); // `${planName}__${stationId}`

  // OBS: Om din history är newest-first så tar vi första förekomsten som “senaste värden”.
  for (const r of state.history.slice().sort((a,b) => historyTime(b)-historyTime(a))){
    const planName = (r.planName || "").trim();
    const stationName = (r.stationName || "").trim();
    if (!planName || !stationName) continue;

    const stationId = nameToId.get(stationKey(r));
    if (!stationId) continue;

    let plan = planByName.get(planName);
    if (!plan){
      plan = { id: uid(), name: planName, items: [] };
      planByName.set(planName, plan);
      state.plans.push(plan);
    }

    const key = `${planName}__${stationId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    plan.items.push({
      stationId,
      ...(stationTypeOf(r) === "cardio" ? cardioValues(r) : {}),
      weight: r.weight === "" ? null : Number(r.weight),
      sets:   r.sets   === "" ? null : Number(r.sets),
      reps:   r.reps   === "" ? null : Number(r.reps),
    });
  }

  // spara
  save(LS.stations, state.stations);
  save(LS.plans, state.plans);

  // uppdatera UI
  renderStations();
  renderPlanSelectors(true);
  renderPlanEditor();
  renderWorkoutSelectors();
  renderWorkoutChecklist();

  alert("Återskapning klar! Kolla Stationer och Planer.");
});


clearHistoryBtn.addEventListener("click", () => {
  if (!confirm("Rensa all historik?")) return;
  state.history = [];
  save(LS.history, state.history);
  renderHistory();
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
      <td>${r.weight}</td>
      <td>${r.sets}</td>
      <td>${r.reps}</td>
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
function firstRunDefaults(){
  // Om användaren är helt ny: skapa “Pass A” som mall (valfritt, men trevligt)
  if (!state.plans.length){
    state.plans.push({ id: uid(), name: "Pass A", items: [] });
    save(LS.plans, state.plans);
  }
}

firstRunDefaults();
renderStations();
renderPlanSelectors(true);
renderPlanEditor();
renderWorkoutSelectors();
renderWorkoutChecklist();
renderHistory();

// ---------- Register service worker (PWA/offline) ----------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try{
      await navigator.serviceWorker.register("./sw.js");
    }catch(e){
      console.warn("SW registration failed", e);
    }
  });

  const vEl = document.getElementById("appVersion");
    if (vEl) {
      vEl.textContent = `v${APP_VERSION}`;
  }

}
