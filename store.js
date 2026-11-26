// store.js — طبقة البيانات. نفس الواجهة لنسختين:
//  • firebase: البيانات على Firestore (كلاود + مزامنة + بتشتغل بدون نت وبتتزامن بعدين)
//  • demo: نسخة تجربة، البيانات على الجهاز بس (localStorage)
import { defaultSettings, addDays, addMonths, todayStr, checkinId } from './util.js';

export async function createStore(CONFIG, opts = {}) {
  const useFirebase = !opts.forceDemo && CONFIG.firebase && CONFIG.firebase.apiKey;
  return useFirebase ? firebaseStore(CONFIG) : demoStore();
}

/* =========================================================
   Firebase
   ========================================================= */
async function firebaseStore(CONFIG) {
  const base = `https://www.gstatic.com/firebasejs/${CONFIG.firebaseSdk || '10.14.1'}/`;
  const [A, AU, F] = await Promise.all([
    import(base + 'firebase-app.js'),
    import(base + 'firebase-auth.js'),
    import(base + 'firebase-firestore.js')
  ]);
  const app = A.initializeApp(CONFIG.firebase);
  let db;
  try {
    db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
  } catch (e) {
    db = F.getFirestore(app);
  }
  const auth = AU.getAuth(app);
  const errHandlers = [];
  const fail = (e) => { errHandlers.forEach(h => h(e)); };
  const fire = (p) => { p.catch(fail); return p; };
  const toEmail = (u) => {
    u = String(u || '').trim().toLowerCase();
    return u.includes('@') ? u : `${u}@${CONFIG.staffDomain}`;
  };
  const now = () => new Date().toISOString();

  let staffUnsub = null;
  const S = {
    mode: 'firebase',
    onError(h) { errHandlers.push(h); },

    onUser(cb) {
      return AU.onAuthStateChanged(auth, (u) => {
        if (staffUnsub) { staffUnsub(); staffUnsub = null; }
        if (!u) { cb(null); return; }
        staffUnsub = F.onSnapshot(F.doc(db, 'staff', u.uid), { includeMetadataChanges: true }, (snap) => {
          if (snap.metadata.hasPendingWrites) return; // استنى لحد ما السيرفر يأكد الحساب
          if (!snap.exists()) { cb({ uid: u.uid, email: u.email, pending: true }); return; }
          const d = snap.data();
          cb({ uid: u.uid, email: u.email, name: d.name || 'موظف', role: d.role || 'staff', username: d.username || u.email, active: d.active !== false });
        }, (e) => { cb({ uid: u.uid, email: u.email, pending: true, error: e.code || e.message }); });
      });
    },

    async isSetupNeeded() {
      try { const s = await F.getDoc(F.doc(db, 'meta', 'owner')); return !s.exists(); }
      catch (e) { return false; }
    },

    async setupOwner({ name, email, password, gymName }) {
      const cred = await AU.createUserWithEmailAndPassword(auth, email.trim(), password);
      const uid = cred.user.uid;
      await F.setDoc(F.doc(db, 'meta', 'owner'), { uid, createdAt: now() });
      await F.setDoc(F.doc(db, 'staff', uid), { name, username: email.trim(), role: 'owner', active: true, createdAt: now() });
      const s = defaultSettings();
      if (gymName) s.gymName = gymName;
      await F.setDoc(F.doc(db, 'settings', 'main'), s);
    },

    login(username, password) { return AU.signInWithEmailAndPassword(auth, toEmail(username), password); },
    resetPassword(email) { return AU.sendPasswordResetEmail(auth, email.trim()); },
    logout() { return AU.signOut(auth); },
    async changePassword(current, next) {
      const u = auth.currentUser;
      const cred = AU.EmailAuthProvider.credential(u.email, current);
      await AU.reauthenticateWithCredential(u, cred);
      await AU.updatePassword(u, next);
    },

    watchMembers(cb, err) {
      return F.onSnapshot(F.collection(db, 'members'), { includeMetadataChanges: true }, (snap) => {
        cb(snap.docs.map(d => Object.assign({}, d.data(), { id: d.id })), { fromCache: snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites });
      }, err);
    },
    watchSettings(cb, err) { return F.onSnapshot(F.doc(db, 'settings', 'main'), s => cb(s.exists() ? s.data() : null), err || (() => {})); },
    watchStaff(cb) { return F.onSnapshot(F.collection(db, 'staff'), s => cb(s.docs.map(d => Object.assign({}, d.data(), { uid: d.id }))), () => cb([])); },
    watchMeta(cb) {
      const out = {};
      const u1 = F.onSnapshot(F.doc(db, 'meta', 'notify'), s => { out.notify = s.exists() ? s.data() : null; cb(out); }, () => {});
      const u2 = F.onSnapshot(F.doc(db, 'meta', 'testRequest'), s => { out.testRequest = s.exists() ? s.data() : null; cb(out); }, () => {});
      const u3 = F.onSnapshot(F.doc(db, 'meta', 'door'), s => { out.door = s.exists() ? s.data() : null; cb(out); }, () => {});
      return () => { u1(); u2(); u3(); };
    },
    watchPushSubs(cb) { return F.onSnapshot(F.collection(db, 'pushSubs'), s => cb(s.docs.map(d => Object.assign({}, d.data(), { id: d.id }))), () => cb(null)); },

    newId() { return F.doc(F.collection(db, 'members')).id; },
    // كل تعديل على مشترك عنده جوال مربوط بيحدّث بطاقته كمان (card)، بنفس العملية
    addMember(data, id, card) {
      const ref = id ? F.doc(db, 'members', id) : F.doc(F.collection(db, 'members'));
      const b = F.writeBatch(db);
      b.set(ref, data);
      if (card) b.set(F.doc(db, 'cards', ref.id), card);
      fire(b.commit());
      return ref.id;
    },
    updateMember(id, patch, card) {
      const b = F.writeBatch(db);
      b.update(F.doc(db, 'members', id), patch);
      if (card) b.set(F.doc(db, 'cards', id), card);
      return fire(b.commit());
    },
    deleteMember(id, bindingUids) {
      const b = F.writeBatch(db);
      b.delete(F.doc(db, 'members', id));
      b.delete(F.doc(db, 'cards', id));
      (bindingUids || []).forEach(u => b.delete(F.doc(db, 'bindings', u)));
      return fire(b.commit());
    },
    checkIn(id, day, on, card, info) {
      const run = (full) => {
        const b = F.writeBatch(db);
        b.update(F.doc(db, 'members', id), { visits: on ? F.arrayUnion(day) : F.arrayRemove(day) });
        if (full) {
          if (card) b.set(F.doc(db, 'cards', id), card);
          const cref = F.doc(db, 'checkins', checkinId(id, day));
          if (on) b.set(cref, { memberId: id, date: day, at: F.serverTimestamp(), via: 'staff', uid: (info && info.uid) || '', by: (info && info.byName) || '', merged: true });
          else b.delete(cref);
        }
        return b.commit();
      };
      // إذا قواعد الحماية لسا قديمة (ما فيها الحضور الذاتي)، الحضور العادي بيضل شغّال
      return fire(run(true).catch(e => { if (e && e.code === 'permission-denied') return run(false); throw e; }));
    },
    saveSettings(s) { return fire(F.setDoc(F.doc(db, 'settings', 'main'), s)); },

    async createStaff({ name, username, password }) {
      // تطبيق ثانوي مؤقت عشان إنشاء حساب الموظف ما يطلّع المالك من حسابه
      const sec = A.initializeApp(CONFIG.firebase, 'staff-' + Date.now());
      try {
        const secAuth = AU.initializeAuth(sec, { persistence: AU.inMemoryPersistence });
        const c = await AU.createUserWithEmailAndPassword(secAuth, toEmail(username), password);
        await F.setDoc(F.doc(db, 'staff', c.user.uid), { name, username: String(username).trim().toLowerCase(), role: 'staff', active: true, createdAt: now() });
        await AU.signOut(secAuth);
      } finally {
        await A.deleteApp(sec).catch(() => {});
      }
    },
    updateStaff(uid, patch) { return fire(F.updateDoc(F.doc(db, 'staff', uid), patch)); },

    savePushSub(key, data) { return fire(F.setDoc(F.doc(db, 'pushSubs', key), data)); },
    deletePushSub(key) { return fire(F.deleteDoc(F.doc(db, 'pushSubs', key))); },
    requestServerTest(byName) { return fire(F.setDoc(F.doc(db, 'meta', 'testRequest'), { at: Date.now(), byName: byName || '' })); },

    /* ---------- الحضور الذاتي ---------- */
    watchBindings(cb) { return F.onSnapshot(F.collection(db, 'bindings'), s => cb(s.docs.map(d => Object.assign({}, d.data(), { uid: d.id }))), () => cb([])); },
    watchLinkRequests(cb) { return F.onSnapshot(F.collection(db, 'linkRequests'), s => cb(s.docs.map(d => Object.assign({}, d.data(), { uid: d.id }))), () => cb([])); },
    watchCheckinsOn(date, cb) {
      return F.onSnapshot(F.query(F.collection(db, 'checkins'), F.where('date', '==', date)), s => cb(s.docs.map(d => Object.assign({}, d.data({ serverTimestamps: 'estimate' }), { id: d.id })), s.docChanges().map(c => c.type === 'added' ? c.doc.id : null).filter(Boolean)), () => cb([], []));
    },
    watchUnmerged(cb) {
      return F.onSnapshot(F.query(F.collection(db, 'checkins'), F.where('merged', '==', false)), s => cb(s.docs.map(d => Object.assign({}, d.data(), { id: d.id }))), () => {});
    },
    approveLink(uid, data, card, replaceUids) {
      const b = F.writeBatch(db);
      (replaceUids || []).filter(u => u !== uid).forEach(u => b.delete(F.doc(db, 'bindings', u)));
      b.set(F.doc(db, 'bindings', uid), data);
      b.set(F.doc(db, 'cards', data.memberId), card);
      b.delete(F.doc(db, 'linkRequests', uid));
      return fire(b.commit());
    },
    rejectLink(uid) { return fire(F.deleteDoc(F.doc(db, 'linkRequests', uid))); },
    unbind(uid) { return fire(F.deleteDoc(F.doc(db, 'bindings', uid))); },
    saveCard(id, card) { return fire(F.setDoc(F.doc(db, 'cards', id), card)); },
    saveDoor(key) { return fire(F.setDoc(F.doc(db, 'meta', 'door'), { key, updatedAt: now() })); },
    // حضور سجّله المشترك من جواله: بننقله لسجل المشترك (visits) وبنعلّمه إنه انضاف
    mergeCheckins(items) {
      const b = F.writeBatch(db);
      items.slice(0, 120).forEach(x => {
        if (x.exists) {
          b.update(F.doc(db, 'members', x.memberId), { visits: F.arrayUnion(x.date) });
          if (x.card) b.set(F.doc(db, 'cards', x.memberId), x.card);
        }
        b.update(F.doc(db, 'checkins', x.id), { merged: true });
      });
      return b.commit();
    },
    simulateCheckin(memberId, date, via) {
      return fire(F.setDoc(F.doc(db, 'checkins', checkinId(memberId, date)), { memberId, date, at: F.serverTimestamp(), via: via || 'nfc', uid: 'test', key: 'test', merged: false }));
    },

    async importMembers(list) {
      let n = 0;
      for (let i = 0; i < list.length; i += 400) {
        const b = F.writeBatch(db);
        list.slice(i, i + 400).forEach(m => {
          const id = m.id || F.doc(F.collection(db, 'members')).id;
          const d = Object.assign({}, m); delete d.id;
          b.set(F.doc(db, 'members', id), d);
          n++;
        });
        await b.commit();
      }
      return n;
    },
    async deleteMembers(ids) {
      for (let i = 0; i < ids.length; i += 400) {
        const b = F.writeBatch(db);
        ids.slice(i, i + 400).forEach(id => b.delete(F.doc(db, 'members', id)));
        await b.commit();
      }
    }
  };
  return S;
}

/* =========================================================
   نسخة التجربة (على الجهاز)
   ========================================================= */
function demoStore() {
  const KEY = 'ag-demo:v3';
  let data;
  try { data = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { data = null; }
  if (!data) data = seedDemo();
  data.bindings = data.bindings || {}; data.links = data.links || {}; data.checkins = data.checkins || {};
  const L = { members: [], settings: [], staff: [], meta: [], user: [], subs: [], bindings: [], links: [], checkins: [] };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {} };
  const emit = (k) => setTimeout(() => {
    if (k === 'members') L.members.forEach(cb => cb(Object.entries(data.members).map(([id, m]) => Object.assign({}, m, { id })), { fromCache: false, pending: false }));
    if (k === 'settings') L.settings.forEach(cb => cb(data.settings));
    if (k === 'staff') L.staff.forEach(cb => cb(data.staff));
    if (k === 'meta') L.meta.forEach(cb => cb(data.meta));
    if (k === 'subs') L.subs.forEach(cb => cb(Object.entries(data.subs || {}).map(([id, s]) => Object.assign({}, s, { id }))));
    if (k === 'bindings') L.bindings.forEach(cb => cb(Object.entries(data.bindings).map(([uid, x]) => Object.assign({}, x, { uid }))));
    if (k === 'links') L.links.forEach(cb => cb(Object.entries(data.links).map(([uid, x]) => Object.assign({}, x, { uid }))));
    if (k === 'checkins') L.checkins.forEach(cb => cb(Object.entries(data.checkins).map(([id, x]) => Object.assign({}, x, { id }))));
  }, 0);
  const sub = (k, cb) => { L[k].push(cb); emit(k); return () => { L[k] = L[k].filter(x => x !== cb); }; };
  const commit = (k) => { save(); emit(k); };
  const rid = () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const user = { uid: 'demo-owner', name: 'المالك', role: 'owner', username: 'demo', active: true, demo: true };

  return {
    mode: 'demo',
    onError() {},
    onUser(cb) { setTimeout(() => cb(user), 0); return () => {}; },
    async isSetupNeeded() { return false; },
    async setupOwner() {},
    async login() {},
    async resetPassword() {},
    async logout() {},
    async changePassword() { throw { code: 'demo' }; },
    watchMembers(cb) { return sub('members', cb); },
    watchSettings(cb) { return sub('settings', cb); },
    watchStaff(cb) { return sub('staff', cb); },
    watchMeta(cb) { return sub('meta', cb); },
    watchPushSubs(cb) { return sub('subs', cb); },
    newId: rid,
    addMember(d, id) { id = id || rid(); data.members[id] = d; commit('members'); return id; },
    updateMember(id, patch) { if (data.members[id]) { Object.assign(data.members[id], patch); commit('members'); } return Promise.resolve(); },
    deleteMember(id, uids) { delete data.members[id]; (uids || []).forEach(u => delete data.bindings[u]); commit('members'); commit('bindings'); return Promise.resolve(); },
    checkIn(id, day, on, card, info) {
      const m = data.members[id]; if (!m) return Promise.resolve();
      const v = new Set(m.visits || []); on ? v.add(day) : v.delete(day); m.visits = Array.from(v);
      const cid = checkinId(id, day);
      if (on) data.checkins[cid] = { memberId: id, date: day, at: new Date().toISOString(), via: 'staff', by: (info && info.byName) || '', merged: true };
      else delete data.checkins[cid];
      commit('members'); commit('checkins'); return Promise.resolve();
    },
    saveSettings(s) { data.settings = s; commit('settings'); return Promise.resolve(); },
    async createStaff({ name, username }) { data.staff.push({ uid: rid(), name, username, role: 'staff', active: true, createdAt: new Date().toISOString() }); commit('staff'); },
    updateStaff(uid, patch) { const s = data.staff.find(x => x.uid === uid); if (s) Object.assign(s, patch); commit('staff'); return Promise.resolve(); },
    savePushSub(key, d) { data.subs = data.subs || {}; data.subs[key] = d; commit('subs'); return Promise.resolve(); },
    deletePushSub(key) { if (data.subs) delete data.subs[key]; commit('subs'); return Promise.resolve(); },
    requestServerTest() { data.meta.testRequest = { at: Date.now() }; commit('meta'); return Promise.resolve(); },
    watchBindings(cb) { return sub('bindings', cb); },
    watchLinkRequests(cb) { return sub('links', cb); },
    watchCheckinsOn(date, cb) {
      let seen = null;
      return sub('checkins', list => {
        const day = list.filter(x => x.date === date);
        const added = seen ? day.filter(x => !seen.has(x.id)).map(x => x.id) : day.map(x => x.id);
        seen = new Set(day.map(x => x.id));
        cb(day, added);
      });
    },
    watchUnmerged(cb) { return sub('checkins', list => cb(list.filter(x => x.merged === false))); },
    approveLink(uid, d, card, replace) { (replace || []).forEach(u => { if (u !== uid) delete data.bindings[u]; }); data.bindings[uid] = d; delete data.links[uid]; commit('bindings'); commit('links'); return Promise.resolve(); },
    rejectLink(uid) { delete data.links[uid]; commit('links'); return Promise.resolve(); },
    unbind(uid) { delete data.bindings[uid]; commit('bindings'); return Promise.resolve(); },
    saveCard() { return Promise.resolve(); },
    saveDoor(key) { data.meta.door = { key, updatedAt: new Date().toISOString() }; commit('meta'); return Promise.resolve(); },
    async mergeCheckins(items) {
      items.forEach(x => {
        const m = data.members[x.memberId];
        if (m && x.exists) { const v = new Set(m.visits || []); v.add(x.date); m.visits = Array.from(v); }
        if (data.checkins[x.id]) data.checkins[x.id].merged = true;
      });
      commit('members'); commit('checkins');
    },
    simulateCheckin(memberId, date, via) {
      data.checkins[checkinId(memberId, date)] = { memberId, date, at: new Date().toISOString(), via: via || 'nfc', uid: 'test', merged: false };
      commit('checkins'); return Promise.resolve();
    },
    async importMembers(list) { list.forEach(m => { const id = m.id || rid(); const d = Object.assign({}, m); delete d.id; data.members[id] = d; }); commit('members'); return list.length; },
    async deleteMembers(ids) { ids.forEach(id => delete data.members[id]); commit('members'); },
    resetDemo() { try { localStorage.removeItem(KEY); } catch (e) {} }
  };
}

// بيانات تجريبية واقعية لنسخة التجربة فقط
function seedDemo() {
  const t = todayStr();
  let r = 7;
  const rnd = () => { r = (r * 16807) % 2147483647; return (r - 1) / 2147483646; };
  const S = defaultSettings();
  const people = [
    ['محمد العلي', '0791112233', 'men', 'm1', -27, 'كابتن يوسف', 5],
    ['ليث أبو زيد', '0785556677', 'men', 'm3', -60, 'كابتن نهاد', 4.2],
    ['سارة الخطيب', '0776543210', 'women', 'm1', -29, 'كوتش حنين', 3.5],
    ['عمر حداد', '0779998877', 'men', 'm1', -34, 'كابتن يوسف', 1],
    ['رنا المصري', '0795554433', 'women', 'm6', -40, 'كوتش حنين', 2.8],
    ['يزن الخطيب', '0791234000', 'men', 'y1', -200, 'كابتن نهاد', 3.2],
    ['هبة الزعبي', '0788877766', 'women', 'm2', -58, 'كوتش حنين', 1.6],
    ['أحمد الشريف', '0796665544', 'men', 'm1', -10, 'كابتن يوسف', 4.6],
    ['دانا عبيدات', '0772221100', 'women', 'm3', -88, 'كوتش حنين', 3.9],
    ['قيس النعيمي', '0793332211', 'men', 'm2', -61, 'كابتن نهاد', 0.8],
    ['نور الهدى', '0784443322', 'women', 'm1', -26, 'كوتش حنين', 2.2],
    ['خالد بني هاني', '0797778899', 'men', 'm6', -100, 'كابتن يوسف', 3]
  ];
  const staffNames = ['جهاد', 'نور', 'محمود'];
  const members = {};
  people.forEach((p, i) => {
    const off = S.offers.find(o => o.id === p[3]);
    const start = addDays(t, p[4]);
    const end = off.unit === 'month' ? addMonths(start, off.amount) : addDays(start, off.amount - 1);
    const visits = [];
    for (let k = 0; k < 84; k++) { const day = addDays(t, -k); if (day >= start && rnd() < p[6] / 7) visits.push(day); }
    const history = [];
    let cur = start;
    if (i % 3 === 0) {
      const ps = addMonths(cur, -1);
      history.unshift({ offer: 'شهر', startDate: ps, endDate: cur, price: 20, captain: p[5], byName: staffNames[(i + 1) % 3], at: ps + 'T10:00:00.000Z' });
      cur = ps;
    }
    if (i % 4 === 1) {
      const ps = addMonths(cur, -3);
      history.unshift({ offer: '3 شهور', startDate: ps, endDate: cur, price: 50, captain: p[5], byName: staffNames[i % 3], at: ps + 'T10:00:00.000Z' });
      cur = ps;
    }
    members['demo' + i] = {
      name: p[0], phone: p[1], section: p[2], offer: off.name, offerId: off.id, amount: off.amount, unit: off.unit, price: off.price,
      startDate: start, endDate: end, captain: p[5], notes: i === 3 ? 'إصابة خفيفة بالركبة، بلاش سكوات ثقيل' : '',
      visits, history, createdAt: (history[0] ? history[0].startDate : start) + 'T10:00:00.000Z', createdByName: staffNames[i % 3], remindKey: null
    };
  });
  // الحضور الذاتي: جوالات مربوطة، طلب ربط بانتظار الموافقة، وحضور اليوم
  const nowIso = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const bindings = {
    'dev-m0': { memberId: 'demo0', phone: '0791112233', device: 'آيفون', at: addDays(t, -20) + 'T09:00:00.000Z', byName: 'جهاد' },
    'dev-m2': { memberId: 'demo2', phone: '0776543210', device: 'أندرويد · SM-A546E', at: addDays(t, -12) + 'T09:00:00.000Z', byName: 'نور' },
    'dev-m7': { memberId: 'demo7', phone: '0796665544', device: 'أندرويد · Redmi Note 12', at: addDays(t, -5) + 'T09:00:00.000Z', byName: 'جهاد' }
  };
  const links = {
    'dev-req1': { phone: '0785556677', device: 'آيفون', at: new Date(Date.now() - 90 * 1000).toISOString() }
  };
  const checkins = {};
  const vias = ['nfc', 'qr', 'staff', 'nfc', 'qr'];
  let n = 0;
  Object.entries(members).forEach(([id, m]) => {
    if (!m.visits.includes(t)) return;
    const via = vias[n % vias.length];
    checkins[checkinId(id, t)] = { memberId: id, date: t, at: nowIso(6 + n, 5 + (n * 17) % 50), via, merged: true, by: via === 'staff' ? 'جهاد' : '' };
    n++;
  });
  return {
    bindings, links, checkins,
    members,
    settings: S,
    staff: [
      { uid: 'demo-owner', name: 'المالك', username: 'demo', role: 'owner', active: true },
      { uid: 'demo-1', name: 'جهاد', username: 'jihad', role: 'staff', active: true },
      { uid: 'demo-2', name: 'نور', username: 'noor', role: 'staff', active: true },
      { uid: 'demo-3', name: 'محمود', username: 'mahmoud', role: 'staff', active: true }
    ],
    meta: { door: { key: 'demoDoorKey2026', updatedAt: addDays(t, -20) + 'T09:00:00.000Z' } },
    subs: {}
  };
}
