// Same-origin state transport. The page holds drafts in memory.
let etag = null;
let busy = false;
let pendingWorkout = null;
const syncStatus = document.getElementById("syncStatus");
const reloadState = document.getElementById("reloadState");

function showStatus(message){
  syncStatus.textContent = message;
  document.getElementById("workoutStatus").textContent = message;
}

async function api(path, options = {}){
  const response = await fetch("/api/v1/" + path, {
    cache: "no-store", signal: AbortSignal.timeout(12000), ...options
  });
  if (!response.ok) throw Object.assign(new Error("API"), { status: response.status });
  return { data: await response.json(), etag: response.headers.get("ETag") };
}

function post(path, body, headers = {}){
  return api(path, { method: "POST", body, headers: { "Content-Type": "application/json", ...headers } });
}

function applyState(data, revision, renderEditor = true){
  if (!revision || ![data.stations, data.plans, data.history].every(Array.isArray))
    throw new Error("Ogiltigt svar från servern.");
  ({ stations: state.stations, plans: state.plans, history: state.history, settings: state.settings } = data);
  etag = revision;
  document.getElementById("appContent").inert = false;
  preparedBackup = null;
  backupFallback.hidden = true;
  backupText.value = "";
  exportAllBtn.textContent = "Exportera ALLT (JSON)";
  renderStations();
  renderPlanSelectors(true);
  if (renderEditor) renderPlanEditor();
  renderWorkoutSelectors();
  renderWorkoutChecklist();
  renderHistory();
}

async function refresh(){
  const result = await api("state");
  applyState(result.data, result.etag);
}

function failureMessage(error){
  if (error.status === 412) return "Datan har ändrats på en annan enhet. Kontrollera uppgifterna och försök igen.";
  if (error.status === 401) return "Åtkomst saknas. Öppna sidan och logga in igen.";
  if (error.status === 413) return "Filen eller ändringen är för stor.";
  if ([400, 409, 422].includes(error.status)) return "Servern kunde inte godkänna ändringen. Kontrollera uppgifterna.";
  return "Kunde inte bekräfta sparningen. Kontrollera anslutningen och försök igen.";
}

async function runChange(work, report = message => { syncStatus.textContent = message; }){
  if (!etag || busy) return false;
  busy = true;
  report("Sparar…");
  try {
    await work();
    report("Sparat.");
    return true;
  } catch (error) {
    if (error.status === 412) {
      try { await refresh(); } catch { reloadState.hidden = false; }
    }
    report(failureMessage(error));
    return false;
  } finally {
    busy = false;
  }
}

function mutate(action, payload, renderEditor = true){
  const body = JSON.stringify({ operationId: uid(), action, payload });
  return runChange(async () => {
    const result = await post("mutations", body, { "If-Match": etag });
    applyState(result.data.state, result.etag, renderEditor);
  });
}

async function loadState(){
  if (busy) return;
  busy = true;
  reloadState.disabled = true;
  syncStatus.textContent = "Hämtar data…";
  try {
    await refresh();
    syncStatus.textContent = "";
    reloadState.hidden = true;
  } catch {
    syncStatus.textContent = "Kunde inte hämta data. Kontrollera anslutningen och försök igen.";
    reloadState.hidden = false;
  } finally {
    reloadState.disabled = false;
    busy = false;
  }
}

reloadState.addEventListener("click", loadState);
