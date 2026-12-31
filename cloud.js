// ==================== ONLAYN QATLAM (Supabase) ====================
// Internet bo'lmasa ham sotuv davom etadi: hammasi shu qurilmada (IndexedDB) saqlanadi,
// internet qaytganda navbatdagi amallar o'zi yuboriladi.
(function () {
'use strict';
const CFG = window.SANTEX_CONFIG;
const ALL = [...COLLS, 'meta'];
const ls = (k, v) => {
    try {
        if (v === undefined) return localStorage.getItem('santex_' + k);
        if (v === null) localStorage.removeItem('santex_' + k); else localStorage.setItem('santex_' + k, v);
    } catch (e) {}
    return null;
};
let token = ls('token') || '';

async function rpc(fn, args) {
    let res;
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 45000);
    try {
        res = await fetch(CFG.url + '/rest/v1/rpc/santex_' + fn, {
            method: 'POST', signal: ctl.signal,
            headers: { apikey: CFG.key, 'Content-Type': 'application/json' },
            body: JSON.stringify(args)
        });
        if (res.ok) return await res.json();
    } catch (e) {
        const x = new Error('Internet yo\'q yoki Supabase javob bermayapti.'); x.offline = true; throw x;
    } finally { clearTimeout(timer); }
    let msg = 'Server xatosi (' + res.status + ')';
    try {
        const j = await res.json();
        if (j.code === 'PGRST202') msg = 'Baza sozlanmagan: supabase.sql faylini SQL Editor\'da ishga tushiring.';
        else if (/^PT/.test(j.code || '')) msg = j.message;
        else if (j.message) msg += ': ' + j.message;
    } catch (e) {}
    const x = new Error(msg); x.code = res.status; throw x;
}

// ---------- shu qurilmadagi nusxa ----------
let idbP = null;
function idb() {
    return idbP || (idbP = new Promise((ok, no) => {
        const r = indexedDB.open('santex', 1);
        r.onupgradeneeded = () => { r.result.createObjectStore('rec'); r.result.createObjectStore('meta'); };
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
    }));
}
async function idbTx(mode, fn) {
    const d = await idb();
    return new Promise((ok, no) => {
        const t = d.transaction(['rec', 'meta'], mode);
        let out;
        t.oncomplete = () => ok(out);
        t.onerror = t.onabort = () => no(t.error);
        out = fn(t.objectStore('rec'), t.objectStore('meta'));
    });
}
let order = new Map(), orderNo = 0, user = null;
function metaState() {
    const from = pendingBatch ? pendingBatch.sent : base;
    return {
        user, ver: serverVer, epoch,
        inflight: pendingBatch && pendingBatch.ops.length ? { id: pendingBatch.id, ops: pendingBatch.ops } : null,
        queued: diffSnapshots(from, snapshot())
    };
}
function putRec(store, c, id) {
    const key = c + '|' + id, s = base[c].get(id);
    if (s === undefined) { store.delete(key); order.delete(key); return; }
    if (!order.has(key)) order.set(key, ++orderNo);
    store.put({ c, id, s, n: order.get(key) }, key);
}
let persistWarned = false;
async function persist(keys, all) {
    if (!user || !base) return;
    try {
        await idbTx('readwrite', (rec, meta) => {
            if (all) {
                rec.clear(); order = new Map(); orderNo = 0;
                ALL.forEach(c => base[c].forEach((s, id) => putRec(rec, c, id)));
            } else (keys || []).forEach(k => putRec(rec, k.c, String(k.id)));
            meta.put(metaState(), 'state');
        });
    } catch (e) {
        console.error(e);
        if (!persistWarned) { persistWarned = true; showToast('Qurilma xotirasiga yozib bo\'lmadi! Internetsiz ishlamang.', 'error'); }
    }
}
async function readCache() {
    try {
        let recs, st;
        await idbTx('readonly', (rec, meta) => {
            rec.getAll().onsuccess = e => recs = e.target.result;
            meta.get('state').onsuccess = e => st = e.target.result;
        });
        return st ? { recs, st } : null;
    } catch (e) { return null; }
}
const clearCache = () => idbTx('readwrite', (r, m) => { r.clear(); m.clear(); });
const hasQueue = st => !!(st && (st.inflight || (st.queued && st.queued.length)));
const pendingCount = () => base ? diffSnapshots(base, snapshot()).length : 0;

function applyOps(ops) {
    const maps = {};
    ops.forEach(op => {
        const m = maps[op.c] || (maps[op.c] = new Map(collRecords(op.c).map(r => [String(r.id), r])));
        if (op.t === 'new') m.set(String(op.r.id), JSON.parse(JSON.stringify(op.r)));
        else if (op.t === 'del') m.delete(String(op.id));
        else if (m.has(String(op.id))) m.set(String(op.id), applyPatch(m.get(String(op.id)), op));
    });
    Object.keys(maps).forEach(c => putColl(c, maps[c]));
}
function putColl(c, map) {
    if (c === 'meta') {
        db.categories = (map.get('categories') || {}).list || [];
        db.settings = Object.assign({}, map.get('settings')); delete db.settings.id;
    } else db[c] = [...map.values()];
}
function restoreCache(c) {
    db = emptyData();
    order = new Map(); orderNo = 0;
    const maps = {};
    ALL.forEach(x => maps[x] = new Map());
    c.recs.sort((a, b) => a.n - b.n).forEach(r => {
        maps[r.c].set(r.id, JSON.parse(r.s));
        order.set(r.c + '|' + r.id, r.n); orderNo = Math.max(orderNo, r.n);
    });
    ALL.forEach(x => putColl(x, maps[x]));
    normalizeDB(db);
    base = snapshot();
    serverVer = c.st.ver; epoch = c.st.epoch; pendingBatch = null;
    if (c.st.inflight) {
        applyOps(c.st.inflight.ops);
        pendingBatch = { id: c.st.inflight.id, ops: c.st.inflight.ops, sent: snapshot() };
    }
    applyOps(c.st.queued || []);
    syncDirty = !!(c.st.queued && c.st.queued.length);
}

async function loadFromServer() {
    let after = 0, first = null, changes = [];
    do {
        const d = await rpc('load', { p_token: token, p_after: after });
        first = first || d;
        changes = changes.concat(d.changes);
        after = d.next;
    } while (after);
    db = emptyData();
    base = {}; ALL.forEach(c => base[c] = new Map());
    applyChanges(changes, null);
    normalizeDB(db);
    base = snapshot();
    serverVer = first.ver; epoch = first.epoch; pendingBatch = null; syncDirty = false;
    await persist(null, true);
}

window.loadAll = async function () {
    const c = await readCache();
    const same = c && c.st.user && user && c.st.user.id === user.id && c.st.user.role === user.role;
    // Shu qurilmada nusxa bo'lsa, butun baza qayta yuklanmaydi (trafik tejaladi)
    if (c && (same || hasQueue(c.st))) {
        restoreCache(c);
        if (!same) {                       // boshqa odam kirdi: avval navbatni yuborib, keyin yangidan yuklaymiz
            await push();
            await loadFromServer();
        }
    } else await loadFromServer();
    applyShopName();
};

function keepRejected(ops) {
    if (ops && ops.length) ls('rad_etilgan', JSON.stringify({ sana: new Date().toISOString(), ops }));
}

// Navbatdagi o'zgarishlarni yuborish va boshqalardan yangilik olish
async function push() {
    if (!pendingBatch) {
        const sent = snapshot();
        pendingBatch = { sent, ops: diffSnapshots(base, sent), id: Date.now() + '-' + Math.random().toString(36).slice(2) };
        syncDirty = false;
        if (pendingBatch.ops.length) await persist();   // yuborishdan OLDIN raqami bilan saqlanadi
    }
    const p = pendingBatch;
    const res = await rpc('sync', { p_token: token, p_epoch: epoch, p_ver: serverVer, p_batch: p.id, p_ops: p.ops });
    if (res.reload) return res;
    base = p.sent; pendingBatch = null; serverVer = res.ver;
    const changed = applyChanges(res.changes, p.sent);
    const keys = p.ops.map(o => ({ c: o.c, id: o.t === 'new' ? o.r.id : o.id })).concat(res.changes);
    if (keys.length) await persist(keys);
    return { changed };
}

let lastSync = 0;
window.syncNow = async function () {
    if (syncing || !currentUser || !base) return;
    const busy = syncDirty || pendingBatch;
    // Bo'sh turganda kamroq so'raymiz (trafik tejaladi)
    if (!busy && (document.hidden || Date.now() - lastSync < 19000)) return;
    syncing = true;
    clearTimeout(syncTimer);
    let again = 0;
    try {
        const res = await push();
        lastSync = Date.now();
        if (res.reload) {
            const lost = pendingBatch ? pendingBatch.ops.concat(diffSnapshots(pendingBatch.sent, snapshot())) : [];
            keepRejected(lost);
            await loadFromServer(); applyShopName(); cart = []; renderCart(); refreshCurrentPage();
            showToast(lost.length ? 'Baza boshqa qurilmada tiklangan/tozalangan. Yuborilmagan amallar bekor bo\'ldi!' : 'Ma\'lumotlar yangilandi.', 'error');
        } else if (res.changed && document.getElementById('modalOverlay').classList.contains('hidden')) refreshCurrentPage(true);
        if (syncDirty) again = 30; else setSyncStatus('synced');
        syncNow.warned = false;
    } catch (e) {
        if (e.code === 401) {
            alert('Qaytadan kiring. Yuborilmagan sotuvlar saqlanib turibdi.');
            await persist(); token = ''; ls('token', null); syncDirty = false; location.reload(); return;
        }
        if ([400, 403, 409].includes(e.code)) {          // server rad etdi
            keepRejected(pendingBatch && pendingBatch.ops);
            showToast('Saqlanmadi: ' + e.message, 'error');
            try { await loadFromServer(); refreshCurrentPage(); setSyncStatus('synced'); } catch (x) { again = 5000; }
        } else {
            if (pendingBatch && !pendingBatch.ops.length) pendingBatch = null;
            setSyncStatus('error', e.message);
            if (!syncNow.warned && !e.offline) { showToast(e.message, 'error'); syncNow.warned = true; }
            again = 5000;
        }
    } finally {
        syncing = false;
        if (again) syncTimer = setTimeout(syncNow, again);
    }
};

window.saveDB = function () {
    syncDirty = true;
    persist();                       // avval qurilmaga, keyin internetga
    setSyncStatus('syncing');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 30);
};

window.setSyncStatus = function (status, title) {
    const el = document.getElementById('syncStatus');
    if (!el) return;
    const n = pendingCount();
    el.innerHTML = {
        syncing: '<i class="fas fa-circle-notch fa-spin text-amber-400"></i> Saqlanmoqda...',
        synced: '<i class="fas fa-check-circle text-emerald-400"></i> Saqlandi',
        error: n ? `<i class="fas fa-triangle-exclamation text-amber-400"></i> Internet yo'q: ${n} ta yozuv navbatda`
                 : '<i class="fas fa-triangle-exclamation text-amber-400"></i> Internet yo\'q'
    }[status] || '';
    el.title = title || '';
};

window.addEventListener('online', () => syncNow());
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });

// ---------- index.html chaqiradigan "api" ----------
const reply = v => ({ json: async () => v, blob: async () => v });
let lockP = null;
function singleTab() {             // bitta brauzerda ikki oyna navbatni buzmasligi uchun
    if (!navigator.locks) return Promise.resolve(true);
    return lockP || (lockP = new Promise(ok => navigator.locks.request('santex', { ifAvailable: true }, l => {
        ok(!!l);
        return l ? new Promise(() => {}) : null;
    })));
}
function session(d) {
    if (d.error) { const x = new Error(d.error); x.code = 401; throw x; }
    token = d.token; user = d.user; ls('token', token); ls('user', JSON.stringify(user));
}

window.api = async function (path, body) {
    switch (path) {
        case 'state': {
            if (!await singleTab()) throw new Error('Dastur boshqa oynada ochiq. O\'sha oynadan foydalaning yoki uni yopib, sahifani yangilang.');
            let d;
            try { d = await rpc('state', { p_token: token }); }
            catch (e) {
                const u = token && ls('user');
                if (!e.offline || !u) throw e;
                d = { setup: false, user: JSON.parse(u) };      // internetsiz ochish
            }
            user = d.user;
            if (user) ls('user', JSON.stringify(user));
            const box = document.getElementById('setImportBox');
            if (box) box.classList.toggle('hidden', !d.has_old);
            if (d.has_old) document.getElementById('setImport').checked = true;
            return reply(d);
        }
        case 'setup': {
            const d = await rpc('setup', { p_code: body.code, p_name: body.name, p_login: body.login, p_password: body.password, p_data: body.data, p_import: body.import });
            session(d); await clearCache(); return reply(d);
        }
        case 'login': {
            const d = await rpc('login', { p_login: body.login, p_password: body.password });
            session(d); return reply({ user });
        }
        case 'logout': {
            if (pendingCount()) {
                showToast('Yuborilmagan sotuvlar bor. Internet qaytgach chiqing.', 'error');
                throw new Error('navbat bor');
            }
            const t = token;
            token = ''; user = null; ls('token', null); ls('user', null);
            await clearCache();
            try { await rpc('logout', { p_token: t }); } catch (e) {}
            return reply({ ok: 1 });
        }
        case 'users': {
            if (!body) return reply(await rpc('users_list', { p_token: token }));
            const d = await rpc('user_save', { p_token: token, p_user: body });
            if (d.token) { token = d.token; ls('token', token); }
            return reply(d);
        }
        case 'replace': {
            if (pendingCount()) throw new Error('Avval internetni tekshiring: yuborilmagan yozuvlar bor.');
            // almashtirishdan oldin hozirgi holat faylga tushiriladi
            downloadBlob(new Blob([JSON.stringify(db)], { type: 'application/json' }), 'santex-' + (body.tag || 'oldingi') + '-' + Date.now() + '.json');
            const d = await rpc('replace', { p_token: token, p_data: body.data });
            await clearCache(); base = null;
            return reply(d);
        }
        case 'xlsx': return reply(SantexXlsx.make(body.rows, body.title));
        case 'read-table': return reply({ rows: await SantexXlsx.read(body) });
    }
    throw new Error('Noma\'lum so\'rov: ' + path);
};

window.logout = async function () {
    if (cart.length && !confirm('Savatda sotilmagan mahsulot bor. Baribir chiqasizmi?')) return;
    syncTimer && clearTimeout(syncTimer);
    if (syncDirty || pendingBatch) await syncNow();
    try { await apiJson('logout', {}); } catch (e) { return; }
    currentUser = null;
    location.reload();
};

window.doSetup = async function () {
    const v = id => document.getElementById(id).value.trim();
    if (v('setPass') !== v('setPass2')) { showToast('Parollar bir xil emas!', 'error'); return; }
    if (!v('setCode') || !v('setName') || !v('setLogin') || !v('setPass')) { showToast('Barcha maydonlarni to\'ldiring!', 'error'); return; }
    const imp = !document.getElementById('setImportBox').classList.contains('hidden') && document.getElementById('setImport').checked;
    const demo = !imp && document.getElementById('setDemo').checked;
    const data = demo ? JSON.parse(JSON.stringify(defaultData)) : { categories: defaultData.categories };
    data.settings = { shopName: v('setShop') || 'Santex Express' };
    const btn = document.getElementById('setupBtn');
    btn.disabled = true;
    try {
        const d = await apiJson('setup', { code: v('setCode'), name: v('setName'), login: v('setLogin'), password: v('setPass'), data, import: imp });
        await enterApp(d.user);
    } catch (e) { showToast(e.message, 'error'); }
    finally { btn.disabled = false; }
};

const enter = window.enterApp;
window.enterApp = async function (u) {
    user = u;
    await enter(u);
    await persist();
    lastSync = 0;
    syncNow();
    if (u.role === 'admin' && db.orders.length && Date.now() - Number(ls('zaxira_vaqti') || 0) > 7 * 864e5)
        setTimeout(() => showToast('Bir haftadan beri zaxira olinmagan: Sozlamalar > Zaxira olish.', 'info'), 4000);
};
const backupFn = window.exportBackup;
window.exportBackup = function () { backupFn(); ls('zaxira_vaqti', String(Date.now())); };

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
