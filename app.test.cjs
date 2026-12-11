const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Minimal DOM fixture for exercising the real application event handlers in Node.
class Element {
  constructor(attrs = '') {
    this.attrs = {};
    for (const m of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) this.attrs[m[1]] = m[2];
    if (/\brequired\b/.test(attrs)) this.attrs.required = '';
    this.dataset = Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-'))
      .map(([k,v]) => [k.slice(5).replace(/-([a-z])/g, (_,c) => c.toUpperCase()),v]));
    this.value = this.attrs.value ?? '';
    this.listeners = {};
    this.children = [];
    this.classList = { add(){}, remove(){} };
    this.parent = {};
    this.checked = false;
  }
  set innerHTML(value) {
    this.html = value;
    this.children = [...value.matchAll(/<(input|button)\b([^>]*)>/g)].map(m => new Element(m[2]));
    if (!value) this.value = '';
  }
  get innerHTML(){ return this.html ?? ''; }
  addEventListener(name, callback){ (this.listeners[name] ??= []).push(callback); }
  async fire(name){ for (const cb of this.listeners[name] ?? []) await cb({ preventDefault(){} }); }
  click(){ return this.fire('click'); }
  closest(){ return this.parent; }
  appendChild(child){ this.children.push(child); }
  remove(){}
  querySelectorAll(selector){
    return this.children.filter(child => {
      if (selector.startsWith('input') && !('type' in child.attrs)) return false;
      return [...selector.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)]
        .every(([,key,value]) => key in child.attrs && (value === undefined || child.attrs[key] === value));
    });
  }
  reportValidity(){
    if (this.attrs.type !== 'number') return true;
    if (this.value === '' && !('required' in this.attrs)) return true;
    const n = Number(this.value);
    return this.value !== '' && Number.isFinite(n) && n >= Number(this.attrs.min ?? -Infinity)
      && n <= Number(this.attrs.max ?? Infinity) && (this.attrs.step !== '1' || Number.isInteger(n));
  }
}
const { mkdtempSync, rmSync, rmdirSync } = fs;
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { once } = require("node:events");
const resources = [];
after(async () => {
  for (const { server, dir, path } of resources.reverse()) {
    await new Promise(resolve => server.close(resolve));
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
    rmdirSync(dir);
  }
});

async function fixtureServer(data){
  const { createApp } = await import("./vps/app.mjs");
  const { seedMigration } = await import("./vps/database.mjs");
  const { inspectBackup } = await import("./vps/records.mjs");
  const dir = mkdtempSync(join(tmpdir(), "gymlogg-client-"));
  const path = join(dir, "client.sqlite");
  const { ept_stations_v1: stations = [], ept_plans_v1: plans = [], ept_history_v1: history = [], ...extra } = data;
  const settings = Object.fromEntries(Object.entries(extra).filter(([key]) => key.startsWith("ept_")));
  const backup = { stations, plans, history, settings };
  seedMigration(path, inspectBackup(Buffer.from(JSON.stringify(backup))));
  const server = createApp({ dbPath: path, origin: "http://gym.test", writeHold: false });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  resources.push({ server, dir, path });
  return { url: "http://127.0.0.1:" + server.address().port, path };
}

async function boot(data = {}, options = {}) {
  const target = options.target ?? await fixtureServer(data);
  const requests = [];
  const controls = { fetch: options.fetch };
  const storage = new Map(Object.entries(options.browserData ?? data).map(([k,v]) => [k, JSON.stringify(v)]));
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const downloads = [];
  const revoked = [];
  const pageEvents = {};
  const context = vm.createContext({
    window: { addEventListener:(name,cb) => { pageEvents[name] = cb; }, scrollTo(){} }, navigator: options.navigator ?? {},
    document: { getElementById:get, querySelectorAll:() => [], querySelector:() => new Element(),
      addEventListener(){}, createElement:tag => {
        const el = new Element();
        if (tag === 'a' && !options.noDownload) el.download = '';
        return el;
      }, body:new Element() },
    get localStorage(){ throw new Error("VPS frontend must never access browser storage"); },
    crypto:require("node:crypto").webcrypto, structuredClone, AbortSignal,
    fetch: async (path, init = {}) => {
      requests.push({ path, init });
      if (controls.fetch) return controls.fetch(path, init, send);
      return send(path, init);
    },
    alert(){}, confirm:options.confirm ?? (() => true), prompt:options.prompt ?? (() => null), console, Blob, File,
    URL: { createObjectURL:blob => { downloads.push(blob); return `blob:test-${downloads.length}`; },
      revokeObjectURL:url => revoked.push(url) }
  });
  function send(path, init = {}){
    return fetch(target.url + path, { ...init, headers: { origin: "http://gym.test", ...init.headers } });
  }
  get("appContent").inert = true;
  vm.runInContext(fs.readFileSync("sync.js", "utf8"), context);
  vm.runInContext(fs.readFileSync("app.js", "utf8"), context);
  const loaded = vm.runInContext("initialLoad", context);
  if (!options.deferLoad) await loaded;
  return { get, storage, downloads, revoked, pageEvents, target, loaded, requests, controls, send,
    read:code => JSON.parse(JSON.stringify(vm.runInContext(code,context))),
    run:code => vm.runInContext(code,context) };

}
const legacy = {
  ept_stations_v1: [{ id:'s', name:'Bänkpress', defaultWeight:60, defaultSets:3, defaultReps:8 }],
  ept_plans_v1: [{ id:'p', name:'Pass A', items:[{ stationId:'s', weight:60, sets:3, reps:8 }] }],
  ept_history_v1: [{ ts:1, date:'2026-10-01 12:00', planName:'Pass A', stationName:'Bänkpress', weight:50, sets:3, reps:8 }]
};
async function addCardio(app) {
  app.get('stationName').value = 'Löpband <backe>';
  app.get('stationType').value = 'cardio';
  await app.get('stationType').fire('change');
  assert.equal(app.get('stationDefaultWeight').disabled, true);
  await app.get('stationForm').fire('submit');
  const id = app.read('state.stations.at(-1).id');
  app.get('planAddStationSelect').value = id;
  await app.get('planAddStationBtn').click();
  return id;
}
test('old data remains untouched on startup and strength still saves identically', async () => {
  const app = await boot(legacy);
  for (const [key,value] of Object.entries(legacy)) assert.deepEqual(JSON.parse(app.storage.get(key)),value);
  assert.equal(app.read('stationTypeOf(state.stations[0])'), 'strength');
  assert.match(app.get('workoutChecklist').innerHTML,/Vikt: 60/);
  assert.doesNotMatch(app.get('historyTable').innerHTML,/Distans/);
  await app.get('workoutFinishBtn').click();
  const history = app.read('state.history');
  assert.equal(history[0].weight,60);
  assert.equal(history[0].reps,8);
  assert.deepEqual(history[1],legacy.ept_history_v1[0]);
});

test('complete JSON export includes settings and exact app storage without changing data', async () => {
  const app = await boot({ ...legacy, ept_settings_v1:{ theme:'dark' }, ept_future:'unrecognized', unrelated:{ secret:true } });
  const before = [...app.storage];
  await app.get('exportAllBtn').click();
  const payload = JSON.parse(await app.downloads[0].text());
  assert.deepEqual(payload.stations,legacy.ept_stations_v1);
  assert.deepEqual(payload.plans,legacy.ept_plans_v1);
  assert.deepEqual(payload.history,legacy.ept_history_v1);
  assert.deepEqual(payload.settings.ept_settings_v1,{theme:'dark'});
  assert.equal(payload.settings.ept_future,'unrecognized');
  assert.equal(payload.localStorage.ept_history_v1,app.storage.get('ept_history_v1'));
  assert.equal(payload.localStorage.unrelated,undefined);
  assert.deepEqual([...app.storage],before);
  assert.deepEqual(JSON.parse(app.get('backupText').value),payload);
  assert.match(app.get('backupStatus').textContent,/Nedladdning begärd/);
  assert.equal(app.revoked.length,0);
  app.pageEvents.pagehide({persisted:true});
  assert.equal(app.revoked.length,0);
  app.pageEvents.pagehide({persisted:false});
  assert.equal(app.revoked.length,1);
});

test('native file share uses the tap directly and does not also download', async () => {
  let shared, resolveShare;
  const app = await boot(legacy, {navigator:{
    canShare:({files}) => files[0].type === 'application/json',
    share:data => { shared = data; return new Promise(resolve => { resolveShare = resolve; }); }
  }});
  await app.get('exportAllBtn').click();
  const pending = app.get('exportAllBtn').click();
  assert.ok(shared, 'share must be invoked synchronously before any await');
  assert.equal(app.get('exportAllBtn').disabled,true);
  assert.equal(shared.files[0].name,'ett-pass-till-backup.json');
  assert.deepEqual(JSON.parse(await shared.files[0].text()).history,legacy.ept_history_v1);
  resolveShare();
  await pending;
  assert.equal(app.downloads.length,0);
  assert.equal(app.get('exportAllBtn').disabled,false);
  assert.match(app.get('backupStatus').textContent,/kan inte bekräfta/);
});

test('unsupported JSON MIME can use a plain-text file with the same JSON name and content', async () => {
  let file;
  const app = await boot(legacy, {navigator:{
    canShare:({files}) => files[0].type === 'text/plain',
    share:async data => { file = data.files[0]; }
  }});
  await app.get('exportAllBtn').click();
  await app.get('exportAllBtn').click();
  assert.equal(file.type,'text/plain');
  assert.equal(file.name,'ett-pass-till-backup.json');
  assert.deepEqual(JSON.parse(await file.text()).stations,legacy.ept_stations_v1);
});

test('cancelled and failed shares retain backup and offer a separate download tap', async () => {
  for (const name of ['AbortError','NotAllowedError','DataError']){
    const app = await boot(legacy, {navigator:{canShare:() => true, share:async () => {
      const error = Error('Share rejected'); error.name = name; throw error;
    }}});
    const before = [...app.storage];
    await app.get('exportAllBtn').click();
    assert.equal(app.downloads.length,0);
    await app.get('exportAllBtn').click();
    assert.match(app.get('backupStatus').textContent,name === 'AbortError' ? /avbröts/ : /misslyckades/);
    assert.equal(app.get('backupFallback').hidden,false);
    await app.get('downloadBackupBtn').click();
    assert.equal(app.downloads.length,1);
    assert.deepEqual([...app.storage],before);
  }
});

test('unsupported sharing falls back to download; unsupported downloading leaves selectable JSON', async () => {
  for (const canShare of [() => false, () => { throw Error('Unsupported'); }]){
    const app = await boot(legacy, {navigator:{canShare, share:() => assert.fail('must not share')}});
    await app.get('exportAllBtn').click();
    assert.equal(app.downloads.length,1);
  }
  const app = await boot(legacy, {noDownload:true});
  await app.get('exportAllBtn').click();
  assert.equal(app.downloads.length,0);
  assert.match(app.get('backupStatus').textContent,/Kunde inte starta/);
  assert.deepEqual(JSON.parse(app.get('backupText').value).history,legacy.ept_history_v1);
});

test('backup preparation failure is visible and does not export incomplete data', async () => {
  const app = await boot(legacy);
  const before = [...app.storage];
  app.controls.fetch = async () => { throw new Error('Connection lost'); };
  await app.get('exportAllBtn').click();
  assert.match(app.get('backupStatus').textContent,/Kunde inte skapa en komplett backup/);
  assert.equal(app.downloads.length,0);
  assert.equal(app.get('backupFallback').hidden,true);
  assert.equal(app.get('exportAllBtn').disabled,false);
  assert.deepEqual([...app.storage],before);
});
test('mixed plans save manual cardio values, escape text and survive reload/type edits', async () => {
  const app = await boot(legacy);
  const id = await addCardio(app);
  assert.match(app.get('planItemsEditor').innerHTML,/data-field="distanceKm"/);
  await app.get('workoutLoadBtn').click();
  const values = { hours:'1', minutes:'23', seconds:'45', distanceKm:'12.345', comment:'Bra; "tempo" <backe>' };
  for (const input of app.get('workoutChecklist').querySelectorAll('[data-cardio-idx]')) {
    input.value = values[input.dataset.field];
    await input.fire('input');
  }
  // Checkbox updates rebuild the DOM; manual values must remain.
  const checkbox = app.get('workoutChecklist').querySelectorAll('[data-widx]')[1];
  checkbox.checked = true;
  await checkbox.fire('change');
  assert.equal(app.read('state.workout.cardio[1].distanceKm'),12.345);
  await app.get('workoutFinishBtn').click();
  let history = app.read('state.history');
  assert.equal(history[0].type,'cardio');
  assert.equal(history[0].minutes,23);
  assert.equal(history[0].comment,values.comment);
  assert.equal(history[1].weight,60);
  app.run('renderHistory()');
  assert.match(app.get('historyTable').innerHTML,/01:23:45/);
  assert.match(app.get('historyTable').innerHTML,/12.345 km/);
  assert.match(app.get('historyTable').innerHTML,/&lt;backe&gt;/);
  const reloaded = await boot({}, {target:app.target});
  assert.deepEqual(reloaded.read('state.history'),history);
  reloaded.run(`state.stations.find(s => s.id === '${id}').type = 'strength'; renderHistory()`);
  assert.match(reloaded.get('historyTable').innerHTML,/01:23:45/);
  await app.get('exportAllBtn').click();
  assert.equal(JSON.parse(await app.downloads.at(-1).text()).history[0].distanceKm,12.345);
  await app.get('exportCsvBtn').click();
  const csv = await app.downloads.at(-1).text();
  const imported = await boot(legacy);
  imported.get('importCsvFile').files = [{text:async () => csv}];
  await imported.get('importCsvFile').fire('change');
  assert.equal(imported.read('state.history[0].comment'),values.comment);
  assert.equal(imported.read('state.history[0].distanceKm'),12.345);
});
test('invalid duration and distance prevent saving any workout rows', async () => {
  for (const [field,value] of [['minutes','60'],['seconds','-1'],['hours','1.5'],['distanceKm','-0.1'],['seconds','']]) {
    const app = await boot(legacy);
    await addCardio(app);
    await app.get('workoutLoadBtn').click();
    const input = app.get('workoutChecklist').querySelectorAll('[data-cardio-idx]').find(i => i.dataset.field === field);
    input.value = value;
    await input.fire('input');
    await app.get('workoutFinishBtn').click();
    assert.deepEqual(app.read('state.history'),legacy.ept_history_v1);
  }
});
test('CSV quoted multiline comments and legacy CSV both import', async () => {
  const app = await boot(legacy);
  assert.deepEqual(app.read('parseCsv(\'a;b\\n"line 1\\nline 2";"quote "" and ;"\')'),
    [['a','b'],['line 1\nline 2','quote " and ;']]);
  app.get('importCsvFile').files = [{ text:async () => 'datum;plan;station;vikt;set;reps\n2026-10-01 12:00;A;Press;40;3;8' }];
  await app.get('importCsvFile').fire('change');
  assert.equal(app.read('state.history[0].weight'),'40');
  assert.equal(app.read('stationTypeOf(state.history[0])'),'strength');
});
test('station editing defaults to strength and allows changing type without changing history', async () => {
  const app = await boot(legacy);
  await app.get('stationsList').querySelectorAll('[data-edit]')[0].click();
  assert.equal(app.get('stationType').value,'strength');
  app.get('stationType').value = 'cardio';
  app.get('stationName').value = 'Cykel';
  await app.get('stationType').fire('change');
  await app.get('stationForm').fire('submit');
  assert.equal(app.read('state.stations[0].type'),'cardio');
  assert.equal(app.read('state.stations[0].defaultWeight'),60);
  assert.deepEqual(app.read('state.history'),legacy.ept_history_v1);
  assert.equal(app.get('stationType').value,'strength');
  assert.equal(app.get('stationDefaultWeight').disabled,false);
});
test('cardio plan targets persist and JSON backup restores mixed records', async () => {
  const app = await boot(legacy);
  await addCardio(app);
  const minutes = app.get('planItemsEditor').querySelectorAll('[data-pidx]').find(i => i.dataset.field === 'minutes');
  minutes.value = '35';
  await minutes.fire('input');
  assert.equal(app.read('state.plans[0].items[1].minutes'),35);
  await app.get('workoutLoadBtn').click();
  assert.equal(app.get('workoutChecklist').querySelectorAll('[data-cardio-idx]').find(i => i.dataset.field === 'minutes').value,'35');
  await app.get('workoutFinishBtn').click();
  await app.get('exportAllBtn').click();
  const backup = await app.downloads.at(-1).text();
  const restored = await boot(legacy);
  restored.get('importAllFile').files = [new File([backup], 'backup.json')];
  await restored.get('importAllFile').fire('change');
  assert.deepEqual(restored.read('state.history'),app.read('state.history'));
  assert.deepEqual(restored.read('state.plans'),app.read('state.plans'));
  assert.deepEqual(restored.read('state.stations'),app.read('state.stations'));
  // Rebuild also retains the station type and cardio targets.
  const rebuild = await boot({ ept_history_v1: restored.read('state.history') });
  await rebuild.get('rebuildFromHistoryBtn').click();
  assert.equal(rebuild.read('state.stations.find(s => s.type === "cardio").name'),'Löpband <backe>');
  assert.equal(rebuild.read('state.plans[0].items[0].minutes'),35);
});

async function historical(app, date = '2026-02-03', duration = '42') {
  await app.get('historyAddBtn').click();
  app.get('historicalDate').value = date;
  app.get('historicalDuration').value = duration;
}
test('all sessions sort by workout date rather than insertion or registration timestamp', async () => {
  const rows = [
    {...legacy.ept_history_v1[0], date:'2025-01-01 12:00', ts:9999},
    {...legacy.ept_history_v1[0], date:'2026-10-01 12:00', ts:1},
    {...legacy.ept_history_v1[0], date:'2026-10-01 12:00', stationName:'Other', ts:2},
    {...legacy.ept_history_v1[0], date:'2026-10-01 12:00', sessionId:'separate', ts:3}
  ];
  const app = await boot({...legacy, ept_history_v1:rows});
  assert.equal(app.read('historySessions().length'),3);
  assert.equal(app.get('historySessions').querySelectorAll('[data-session]').length,3);
  assert.deepEqual(app.read('historySessions().map(s => s.date)'),['2026-10-01 12:00','2026-10-01 12:00','2025-01-01 12:00']);
  assert.match(app.get('historySummary').innerHTML,/Antal pass: <strong>3/);
});
test('selected session details, cancelling deletion, and deleting only its rows persist', async () => {
  let confirmed = false;
  const rows = [
    {...legacy.ept_history_v1[0],sessionId:'one'},
    {...legacy.ept_history_v1[0],sessionId:'one',stationName:'Other'},
    {...legacy.ept_history_v1[0],sessionId:'two'}
  ];
  const app = await boot({...legacy,ept_history_v1:rows},{confirm:() => confirmed});
  await app.get('historySessions').querySelectorAll('[data-session]')[0].click();
  assert.match(app.get('historyDetails').innerHTML,/Other/);
  await app.get('historyDeleteBtn').click();
  assert.deepEqual(app.read('state.history'),rows);
  confirmed = true;
  await app.get('historyDeleteBtn').click();
  assert.deepEqual(app.read('state.history'),[rows[2]]);
  assert.deepEqual((await (await app.send('/api/v1/state')).json()).history,[rows[2]]);
  assert.deepEqual(app.read('state.plans'),legacy.ept_plans_v1);
  assert.deepEqual(app.read('state.stations'),legacy.ept_stations_v1);
  const reload = await boot({}, {target:app.target});
  assert.deepEqual(reload.read('state.history'),[rows[2]]);
  assert.match(app.get('historySummary').innerHTML,/Antal pass: <strong>1/);
});
test('historical strength keeps editable plan values, selected date, and prevents duplicate submit', async () => {
  const app = await boot(legacy);
  await historical(app);
  const weight = app.get('historicalItems').querySelectorAll('[data-hidx]').find(i => i.dataset.field === 'weight');
  assert.equal(weight.value,'60');
  weight.value = '55';
  await app.get('historicalForm').fire('submit');
  await app.get('historicalForm').fire('submit');
  assert.equal(app.read('state.history.length'),2);
  const row = app.read('state.history[1]');
  assert.equal(row.date,'2026-02-03 12:00');
  assert.equal(row.weight,55);
  assert.equal(row.durationMin,42);
  assert.equal(row.ts,new Date('2026-02-03T12:00').getTime());
  assert.ok(row.sessionId);
  assert.equal(app.read('state.plans[0].items[0].weight'),60);
  assert.match(app.get('historySummary').innerHTML,/42 min/);
});
test('duration prefill uses newest matching workout date and switches with plan', async () => {
  const app = await boot({...legacy,ept_history_v1:[
    {...legacy.ept_history_v1[0],date:'2026-01-01 12:00',durationMin:20,ts:999},
    {...legacy.ept_history_v1[0],date:'2026-09-01 12:00',durationMin:55,ts:1},
    {...legacy.ept_history_v1[0],date:'2026-10-01 12:00',planName:'Other',durationMin:99}
  ]});
  await app.get('historyAddBtn').click();
  assert.equal(Number(app.get('historicalDuration').value),55);
  app.run("state.plans.push({id:'other',name:'Other',items:state.plans[0].items})");
  app.get('historicalPlan').value = 'other';
  await app.get('historicalPlan').fire('change');
  assert.equal(Number(app.get('historicalDuration').value),99);
});
test('missing strength values and duration stay empty; cancelling creates nothing', async () => {
  const app = await boot({...legacy,ept_plans_v1:[{id:'p',name:'Pass A',items:[{stationId:'s', weight:null, sets:null, reps:null}]}]});
  await app.get('historyAddBtn').click();
  assert.equal(app.get('historicalDuration').value,'');
  assert.ok(app.get('historicalItems').querySelectorAll('[data-hidx]').every(i => i.value === ''));
  await app.get('historicalCancel').click();
  await app.get('historicalForm').fire('submit');
  assert.deepEqual(app.read('state.history'),legacy.ept_history_v1);
  await historical(app,'2026-01-02','');
  await app.get('historicalForm').fire('submit');
  assert.equal(app.read('state.history.at(-1).weight'),'');
  assert.equal(app.read('state.history.at(-1).durationMin'),null);
});
test('historical cardio and mixed workouts validate, persist, and roundtrip JSON with settings', async () => {
  for (const mixed of [false,true]) {
    const app = await boot({...legacy,ept_settings_v1:{theme:'dark'}});
    await addCardio(app);
    if (!mixed) await app.get('planItemsEditor').querySelectorAll('[data-remove]')[0].click();
    await historical(app);
    const values = {hours:'1',minutes:'22',seconds:'33',distanceKm:'9.25',comment:'Great <run>'};
    for (const input of app.get('historicalItems').querySelectorAll('[data-hidx]')) {
      if (input.dataset.field in values) input.value = values[input.dataset.field];
    }
    const seconds = app.get('historicalItems').querySelectorAll('[data-hidx]').find(i => i.dataset.field === 'seconds');
    seconds.value = '60';
    await app.get('historicalForm').fire('submit');
    assert.equal(app.read('state.history.length'),1);
    seconds.value = '33';
    await app.get('historicalForm').fire('submit');
    const added = app.read('state.history.filter(r => r.sessionId)');
    assert.equal(added.length,mixed ? 2 : 1);
    assert.equal(new Set(added.map(r => r.sessionId)).size,1);
    const cardio = added.find(r => r.type === 'cardio');
    assert.equal(cardio.distanceKm,9.25);
    assert.equal(cardio.seconds,33);
    assert.equal(cardio.comment,values.comment);
    assert.match(app.get('historyDetails').innerHTML,/&lt;run&gt;/);
    const reload = await boot({}, {target:app.target});
    assert.deepEqual(reload.read('state.history'),app.read('state.history'));
    await app.get('exportAllBtn').click();
    const backup = await app.downloads.at(-1).text();
    const restored = await boot(legacy);
    restored.get('importAllFile').files = [new File([backup], 'backup.json')];
    await restored.get('importAllFile').fire('change');
    assert.deepEqual(restored.read('state.history'),app.read('state.history'));
    assert.deepEqual(restored.read('state.settings.ept_settings_v1'),{theme:'dark'});
  }
});
test('normally recorded duration is stored for later prefill', async () => {
  const app = await boot(legacy);
  app.run('state.workout.startedAt = Date.now() - 35 * 60000');
  await app.get('workoutFinishBtn').click();
  assert.equal(app.read('state.history[0].durationMin'),35);
  await app.get('historyAddBtn').click();
  assert.equal(Number(app.get('historicalDuration').value),35);
});

test('initial load blocks edits, retries a failed connection, and preserves intentionally empty data', async () => {
  let release;
  const app = await boot({}, {
    browserData: legacy, deferLoad: true, fetch: () => new Promise((_resolve, reject) => { release = reject; })
  });
  assert.equal(app.get('appContent').inert, true);
  app.get('planName').value = 'Must not upload';
  await app.get('planCreateForm').fire('submit');
  assert.equal(app.requests.length, 1);
  release(new Error('Network failed'));
  await app.loaded;
  assert.equal(app.get('appContent').inert, true);
  assert.equal(app.get('reloadState').hidden, false);
  app.controls.fetch = undefined;
  await app.get('reloadState').click();
  assert.equal(app.get('appContent').inert, false);
  assert.deepEqual(app.read('state.plans'), []);
  assert.deepEqual(app.read('state.stations'), []);
  assert.deepEqual(JSON.parse(app.storage.get('ept_plans_v1')), legacy.ept_plans_v1);
  assert.ok(app.requests.every(request => request.path === '/api/v1/state'));
});

test('station and plan editing use server-confirmed ordering and scoped deletion', async () => {
  const app = await boot(legacy, { prompt: () => 'Nytt pass' });
  const cardioId = await addCardio(app);
  assert.deepEqual(app.read('state.plans[0].items.map(item => item.stationId)'), ['s', cardioId]);
  app.get('planName').value = 'Extra';
  await app.get('planCreateForm').fire('submit');
  assert.equal(app.read('state.plans.length'), 2);
  await app.get('planRenameBtn').click();
  assert.equal(app.read('state.plans[0].name'), 'Nytt pass');
  await app.get('stationsList').querySelectorAll('[data-del]').find(button => button.dataset.del === 's').click();
  assert.deepEqual(app.read('state.plans[0].items.map(item => item.stationId)'), [cardioId]);
  assert.deepEqual(app.read('state.history'), legacy.ept_history_v1);
  await app.get('planDeleteBtn').click();
  assert.deepEqual(app.read('state.plans.map(plan => plan.name)'), ['Extra']);
  const fresh = await boot({}, { target: app.target });
  assert.deepEqual(fresh.read('state.plans'), app.read('state.plans'));
});

test('interrupted workout keeps values and time, ignores a second tap and retries the same operation', async () => {
  const app = await boot(legacy);
  await addCardio(app);
  await app.get('workoutLoadBtn').click();
  const minutes = app.get('workoutChecklist').querySelectorAll('[data-cardio-idx]').find(input => input.dataset.field === 'minutes');
  minutes.value = '17';
  await minutes.fire('input');
  const startedAt = app.read('state.workout.startedAt');
  let disconnect;
  app.controls.fetch = () => new Promise((_resolve, reject) => { disconnect = reject; });
  const saving = app.get('workoutFinishBtn').click();
  await app.get('workoutFinishBtn').click();
  disconnect(new Error('Disconnected before reaching server'));
  await saving;
  assert.equal(app.read('state.workout.startedAt'), startedAt);
  assert.equal(app.read('state.workout.cardio[1].minutes'), 17);
  assert.deepEqual(app.read('state.history'), legacy.ept_history_v1);
  assert.match(app.get('workoutStatus').textContent, /Kunde inte bekräfta/);
  let warned = false;
  app.pageEvents.beforeunload({ preventDefault(){ warned = true; } });
  assert.equal(warned, true);
  app.controls.fetch = undefined;
  await app.get('workoutFinishBtn').click();
  const mutations = app.requests.filter(request => request.path === '/api/v1/mutations' &&
    JSON.parse(request.init.body).action === 'workout.register');
  assert.equal(mutations.length, 2);
  assert.equal(mutations[0].init.body, mutations[1].init.body);
  assert.equal(mutations[0].init.headers['If-Match'], mutations[1].init.headers['If-Match']);
  assert.ok(app.requests.some(request => request.path.startsWith('/api/v1/operations/')));
  assert.equal(app.read('state.history[0].minutes'), 17);
  assert.equal(app.read('state.workout.startedAt'), null);
});

test('a committed workout with a lost response is confirmed from its receipt without posting again', async () => {
  const app = await boot(legacy);
  await app.get('workoutLoadBtn').click();
  app.controls.fetch = async (path, init, send) => {
    const response = await send(path, init);
    if (path === '/api/v1/mutations') {
      assert.equal(response.status, 200);
      await response.json();
      throw new Error('Dropped response');
    }
    return response;
  };
  await app.get('workoutFinishBtn').click();
  assert.deepEqual(app.read('state.history'), legacy.ept_history_v1);
  await app.get('workoutFinishBtn').click();
  assert.equal(app.requests.filter(request => request.path === '/api/v1/mutations').length, 1);
  assert.equal(app.read('state.history.length'), 2);
  assert.equal(app.read('state.workout.context'), null);
  assert.match(app.get('syncStatus').textContent, /Passet sparades/);
});

test('two clients cannot overwrite each other, and a changed plan requires explicit workout confirmation', async () => {
  let acceptUpdatedPlan = false;
  const app = await boot(legacy, { confirm: () => acceptUpdatedPlan });
  const other = await boot({}, { target: app.target, prompt: () => 'Changed on second device' });
  await app.get('workoutLoadBtn').click();
  const checkbox = app.get('workoutChecklist').querySelectorAll('[data-widx]')[0];
  checkbox.checked = true;
  await checkbox.fire('change');
  await other.get('planRenameBtn').click();
  await app.get('workoutFinishBtn').click();
  assert.deepEqual(app.read('state.history'), legacy.ept_history_v1);
  assert.equal(app.read('state.plans[0].name'), 'Changed on second device');
  assert.equal(app.read('state.workout.context.plan.name'), 'Pass A');
  assert.equal(app.read('state.workout.done[0]'), true);
  assert.match(app.get('workoutStatus').textContent, /Planen har ändrats/);
  await app.get('workoutFinishBtn').click();
  assert.equal(app.requests.filter(request => request.path === '/api/v1/mutations').length, 1);
  acceptUpdatedPlan = true;
  await app.get('workoutFinishBtn').click();
  assert.equal(app.read('state.history[0].planName'), 'Changed on second device');
});

test('import preview shows impact, refuses stale replacement, and preserves a recovery snapshot after confirmation', async () => {
  let confirmation;
  let accept = false;
  const app = await boot(legacy, { confirm: message => { confirmation = message; return accept; } });
  const input = app.get('importAllFile');
  const file = new File([JSON.stringify({ stations: [], plans: [], history: [] })], 'empty.json');
  const select = async () => { input.files = [file]; await input.fire('change'); };
  await select();
  assert.match(confirmation, /Nu: 1 station,.*Efter import: 0 stationer/s);
  assert.deepEqual(app.read('state.plans'), legacy.ept_plans_v1);
  accept = true;
  app.controls.fetch = async (path, init, send) => {
    if (path === '/api/v1/import') {
      const { headers } = init;
      const updated = await send('/api/v1/mutations', { method: 'POST', headers: {
        'Content-Type': 'application/json', 'If-Match': headers['If-Match']
      }, body: JSON.stringify({ operationId: 'other_device', action: 'plan.upsert',
        payload: { id: 'extra', name: 'Extra', items: [] } }) });
      assert.equal(updated.status, 200);
    }
    return send(path, init);
  };
  await select();
  assert.match(app.get('backupStatus').textContent, /ändrats på en annan enhet/);
  assert.equal(app.read('state.plans.length'), 2);
  app.controls.fetch = undefined;
  await select();
  assert.deepEqual(app.read('state.plans'), []);
  const { openState } = await import('./vps/database.mjs');
  const db = openState(app.target.path, { readOnly: true });
  try {
    const rows = db.prepare('SELECT previous_document FROM import_recovery').all();
    assert.equal(rows.length, 1);
    assert.equal(JSON.parse(rows[0].previous_document).plans.length, 2);
  } finally { db.close(); }
});

test('served frontend uses versioned assets, installation metadata and no offline worker', async () => {
  const app = await boot(legacy);
  const page = await app.send('/');
  assert.equal(page.headers.get('cache-control'), 'private, no-store');
  const html = await page.text();
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(html, /<link rel="manifest" href="\.\/manifest\.webmanifest" crossorigin="use-credentials">/);
  const asset = html.match(/src="\.\/(sync\.js\?v=[a-f0-9]{16})"/)[1];
  assert.equal((await app.send('/' + asset)).status, 200);
  const manifest = await (await app.send('/manifest.webmanifest')).json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.name, 'Ett Pass Till');
  assert.equal(manifest.icons.length, 2);
  assert.equal((await app.send('/sw.js')).status, 404);
  assert.equal((await app.send('/api/v1/state')).headers.get('cache-control'), 'private, no-store');
});
