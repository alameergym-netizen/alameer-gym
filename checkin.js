// checkin.js — صفحة حضور المشترك. بتنفتح على جوال المشترك من ستيكر NFC أو كود QR على باب النادي.
// أول مرة: بيكتب رقمه والاستقبال بيوافق (جوال واحد لكل مشترك).
// بعدها: بيشوف اشتراكه، وبيسجّل حضوره ببصمته أو رمز جواله، مرة وحدة باليوم.
import * as U from './util.js';
import { CONFIG } from './config.js';

const PREVIEW = !!window.__AG_PREVIEW__;
const QS = new URLSearchParams(location.search);
const DEMO = PREVIEW || QS.has('demo') || !(CONFIG.firebase && CONFIG.firebase.apiKey);
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = (k) => { try { return window[k]; } catch (e) { return null; } };
const LS = {
  get(k, d) { try { const v = store('localStorage').getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { store('localStorage').setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { store('localStorage').removeItem(k); } catch (e) {} }
};
const SS = {
  get(k, d) { try { const v = store('sessionStorage').getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { store('sessionStorage').setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { store('sessionStorage').removeItem(k); } catch (e) {} }
};
const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

const ICONS = {
  finger: '<path d="M12 11.5v3a7 7 0 0 1-1.6 4.4"/><path d="M8.6 9.8a3.4 3.4 0 0 1 6.8 0v3.4a12 12 0 0 1-.9 4.3"/><path d="M5.6 15.6c.3-1 .5-2 .5-3.1V10a5.9 5.9 0 0 1 10.3-3.9"/><path d="M18.3 9.2c.2.6.3 1.2.3 1.8v1.8a15 15 0 0 1-.6 3.7"/><path d="M4.3 7.4A8.6 8.6 0 0 1 7.6 4.3"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  nfc: '<path d="M7 8.2a5.2 5.2 0 0 1 0 7.6"/><path d="M10.4 5.6a9 9 0 0 1 0 12.8"/><path d="M13.8 3a12.8 12.8 0 0 1 0 18"/>',
  qr: '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.2"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.2"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.2"/><path d="M14 14h2.5v2.5H14zM18 18h2.5v2.5H18zM14 18.5v2M18.5 14h2"/>',
  crown: '<path d="m3 8 4.5 4L12 5l4.5 7L21 8l-2 10H5z"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  alert: '<path d="M12 3.5 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.2h.01"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'
};
const ic = (n, s = 24, w = 2) => `<svg class="ic" viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`;

/* ---------------- كود الباب (من رابط الـ NFC أو الـ QR) ---------------- */
const DOOR_TTL = 15 * 60 * 1000; // الكود صالح ربع ساعة بعد المسح
function readDoor() {
  const d = QS.get('d');
  if (d) {
    QS.delete('d'); // بنقرأه مرة وحدة بس، عشان الربع ساعة تنحسب من وقت المسح
    const door = { key: d.slice(0, 64), via: QS.get('v') === 'nfc' ? 'nfc' : 'qr', at: Date.now() };
    SS.set('ag-door', door);
    // بنشيل الكود من شريط العنوان، عشان ما ينحفظ مع الصفحة وينستعمل من البيت
    if (!PREVIEW) { try { history.replaceState(null, '', location.pathname + (DEMO && QS.has('demo') ? '?demo=1' : '')); } catch (e) {} }
    return door;
  }
  const s = SS.get('ag-door', null);
  return s && s.key && Date.now() - s.at < DOOR_TTL ? s : null;
}

/* ---------------- الحالة ---------------- */
const M = {
  api: null, uid: null, view: 'boot', offReason: '',
  binding: undefined, req: undefined, hadReq: false, card: undefined, cardErr: null,
  todayDoc: undefined, door: readDoor(), busy: false, err: '', ok: null, confirmUnbind: false,
  unsubs: {}, bio: null
};
const today = () => U.ammanToday();

/* ---------------- البصمة (WebAuthn على الجهاز نفسه) ---------------- */
const CRED_KEY = 'ag-member:cred';
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - s.length % 4) % 4); return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
async function bioAvailable() {
  if (M.bio !== null) return M.bio;
  try { M.bio = !!(window.PublicKeyCredential && window.isSecureContext && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); }
  catch (e) { M.bio = false; }
  return M.bio;
}
async function bioCreate() {
  const name = U.firstName(M.card && M.card.name) || 'مشترك';
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: (M.card && M.card.gym) || 'الأمير جيم', id: location.hostname },
    user: { id: new TextEncoder().encode(M.uid).slice(0, 64), name: name + ' · حضور النادي', displayName: name },
    challenge: rnd(32),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
    timeout: 60000, attestation: 'none'
  } });
  LS.set(CRED_KEY, { uid: M.uid, id: b64u(cred.rawId) });
}
async function bioVerify(id) {
  await navigator.credentials.get({ publicKey: {
    challenge: rnd(32), rpId: location.hostname, timeout: 60000, userVerification: 'required',
    allowCredentials: [{ type: 'public-key', id: unb64u(id), transports: ['internal'] }]
  } });
}
// بترجع true إذا تأكدنا إنه صاحب الجوال
async function verifyOwner() {
  if (DEMO) { await demoFinger(); return true; }
  if (!(await bioAvailable())) return true; // جوال قديم بدون قفل: الربط بالجهاز بيكفي
  const saved = LS.get(CRED_KEY, null);
  if (saved && saved.uid === M.uid && saved.id) { await bioVerify(saved.id); return true; }
  await bioCreate(); // أول مرة: تفعيل البصمة نفسه بيطلب البصمة أو رمز الجوال
  return true;
}
function demoFinger() {
  return new Promise(res => {
    const el = document.createElement('div');
    el.className = 'mp-bio';
    el.innerHTML = `<div class="mp-bio-card"><span class="mp-bio-ic">${ic('finger', 44, 1.6)}</span><b>حط بصمتك</b><small>نسخة تجربة: البصمة بتنحاكى</small></div>`;
    document.body.appendChild(el);
    setTimeout(() => { el.classList.add('ok'); }, 900);
    setTimeout(() => { el.remove(); res(); }, 1400);
  });
}

/* ---------------- الاتصال بالبيانات ---------------- */
async function firebaseApi() {
  const base = `https://www.gstatic.com/firebasejs/${CONFIG.firebaseSdk || '10.14.1'}/`;
  const [A, AU, F] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')]);
  // تطبيق باسم منفصل، عشان جلسة المشترك ما تختلط بحساب موظف على نفس الجوال
  const app = A.initializeApp(CONFIG.firebase, 'member');
  const auth = AU.getAuth(app);
  const db = F.getFirestore(app);
  return {
    start() {
      return new Promise((res, rej) => {
        let tried = false;
        const un = AU.onAuthStateChanged(auth, async u => {
          if (u) { un(); res(u.uid); return; }
          if (tried) return; tried = true;
          try { await AU.signInAnonymously(auth); } catch (e) { un(); rej(e); }
        });
      });
    },
    watchBinding(uid, cb, err) { return F.onSnapshot(F.doc(db, 'bindings', uid), s => cb(s.exists() ? s.data() : null), err); },
    watchRequest(uid, cb, err) { return F.onSnapshot(F.doc(db, 'linkRequests', uid), s => cb(s.exists() ? s.data() : null), err); },
    watchCard(id, cb, err) { return F.onSnapshot(F.doc(db, 'cards', id), s => cb(s.exists() ? s.data() : null), err); },
    async getCheckin(id, date) { const s = await F.getDoc(F.doc(db, 'checkins', U.checkinId(id, date))); return s.exists() ? s.data() : null; },
    requestLink(uid, phone, device) { return F.setDoc(F.doc(db, 'linkRequests', uid), { phone, device, at: F.serverTimestamp() }); },
    cancelRequest(uid) { return F.deleteDoc(F.doc(db, 'linkRequests', uid)); },
    checkin(id, date, key, via, uid) { return F.setDoc(F.doc(db, 'checkins', U.checkinId(id, date)), { memberId: id, date, at: F.serverTimestamp(), uid, key, via, merged: false }); },
    unbind(uid) { return F.deleteDoc(F.doc(db, 'bindings', uid)); }
  };
}

// نسخة تجربة: بتحاكي موافقة الاستقبال بعد ثواني، والبيانات على هالجهاز بس
function demoApi() {
  const K = 'ag-member-demo:v1';
  const t = today();
  const st = Object.assign({ bound: false, req: null, checkins: {} }, LS.get(K, {}));
  const save = () => LS.set(K, st);
  const L = { b: [], r: [], c: [] };
  const start = U.addDays(t, -18), end = U.addMonths(start, 1);
  const visits = []; for (let i = 1; i < 60; i++) if ((i * 7) % 3 !== 0) visits.push(U.addDays(t, -i));
  const card = { name: 'محمد العلي', section: 'men', offer: 'شهر', startDate: start, endDate: end, captain: 'كابتن يوسف', subs: 3, visits: visits.sort(), gym: 'الأمير جيم', alertDays: 5 };
  const emit = () => setTimeout(() => {
    L.b.forEach(cb => cb(st.bound ? { memberId: 'demo-member', device: 'هالجوال' } : null));
    L.r.forEach(cb => cb(st.req));
    L.c.forEach(cb => cb(st.bound ? card : null));
  }, 0);
  const sub = (k, cb) => { L[k].push(cb); emit(); return () => { L[k] = L[k].filter(x => x !== cb); }; };
  return {
    async start() { return 'demo-device'; },
    watchBinding(uid, cb) { return sub('b', cb); },
    watchRequest(uid, cb) { return sub('r', cb); },
    watchCard(id, cb) { return sub('c', cb); },
    async getCheckin(id, date) { return st.checkins[date] || null; },
    async requestLink(uid, phone, device) {
      st.req = { phone, device, at: new Date().toISOString() }; save(); emit();
      setTimeout(() => { if (st.req) { st.req = null; st.bound = true; save(); emit(); } }, 2600);
    },
    async cancelRequest() { st.req = null; save(); emit(); },
    async checkin(id, date, key, via) { st.checkins[date] = { at: new Date().toISOString(), via }; save(); },
    async unbind() { st.bound = false; st.checkins = {}; save(); emit(); }
  };
}

/* ---------------- تشغيل ---------------- */
async function boot() {
  render();
  try { M.api = DEMO ? demoApi() : await firebaseApi(); }
  catch (e) { return off('ما قدرنا نفتح الصفحة. تأكد من الإنترنت وجرّب كمان مرة.', e); }
  try { M.uid = await M.api.start(); }
  catch (e) {
    const c = (e && e.code) || '';
    if (/operation-not-allowed|admin-restricted/.test(c)) return off('الحضور من الجوال مش مفعّل لسا. سجّل حضورك من الاستقبال هالمرة.', e);
    return off('ما قدرنا نفتح الصفحة. تأكد من الإنترنت وجرّب كمان مرة.', e);
  }
  M.unsubs.binding = M.api.watchBinding(M.uid, onBinding, e => off('الحضور من الجوال مش جاهز لسا. سجّل حضورك من الاستقبال هالمرة.', e));
  M.unsubs.req = M.api.watchRequest(M.uid, r => { if (r) M.hadReq = true; M.req = r; route(); }, () => { M.req = null; route(); });
}
function off(text, e) {
  M.view = 'off'; M.offReason = text + (e && e.code ? ` (${e.code})` : '');
  render();
}
function onBinding(b) {
  const prev = M.binding && M.binding.memberId;
  M.binding = b;
  if (!b || b.memberId !== prev) {
    if (M.unsubs.card) { M.unsubs.card(); M.unsubs.card = null; }
    M.card = undefined; M.todayDoc = undefined; M.cardErr = null;
  }
  if (b && b.memberId && !M.unsubs.card) {
    M.unsubs.card = M.api.watchCard(b.memberId, c => { M.card = c; M.cardErr = null; route(); }, e => { M.cardErr = e; M.card = null; route(); });
    loadToday();
  }
  if (!b) { LS.del(CRED_KEY); }
  route();
}
async function loadToday() {
  const id = M.binding && M.binding.memberId; if (!id) return;
  try { M.todayDoc = await M.api.getCheckin(id, today()); } catch (e) { M.todayDoc = null; }
  route();
}
function route() {
  if (M.view === 'off') return;
  let v;
  if (M.binding === undefined) v = 'boot';
  else if (M.binding) v = M.card === undefined ? 'boot' : M.card ? 'card' : 'nocard';
  else if (M.req === undefined) v = 'boot';
  else v = M.req ? 'wait' : 'link';
  const changed = v !== M.view;
  M.view = v;
  render(changed);
}

/* ---------------- الرسم ---------------- */
function render(anim) {
  const root = $('#mp');
  const h = VIEWS[M.view] ? VIEWS[M.view]() : VIEWS.boot();
  const focusId = document.activeElement && document.activeElement.id;
  root.innerHTML = `<div class="mp-view${anim && !reduceMotion() ? ' anim-tab' : ''}">${h}</div>`;
  if (focusId) { const f = document.getElementById(focusId); if (f) f.focus({ preventScroll: true }); }
  const lf = $('#lf'); if (lf) bindLinkForm(lf);
}
const crest = (cls = '') => `<img class="crest ${cls}" src="icons/logo.png" alt="الأمير جيم">`;
const demoNote = () => DEMO ? `<p class="mp-demo">${ic('lock', 16)}نسخة تجربة: ما في بيانات حقيقية</p>` : '';

const VIEWS = {
  boot: () => '<div class="splash"><img src="icons/logo.png" alt="الأمير جيم"></div>',
  off: () => `<div class="auth">${crest()}<h1>سجّل حضورك من الاستقبال</h1><p class="lead">${esc(M.offReason)}</p></div>`,
  link: () => `<div class="auth mp-auth">${crest()}
      <h1>اربط جوالك بالنادي</h1>
      <p class="lead">مرة وحدة بس. اكتب رقم جوالك المسجّل بالنادي، والاستقبال بيأكّد إنه إنت.</p>
      ${M.hadReq ? `<div class="mp-note warn">${ic('alert', 20)}<span>الطلب السابق انلغى. تأكد من رقمك، أو اسأل الاستقبال.</span></div>` : ''}
      <form class="fm" id="lf" novalidate>
        <div class="field"><label for="lp">رقم جوالك</label><input class="in ltr" id="lp" type="tel" inputmode="tel" autocomplete="tel" placeholder="07X XXX XXXX" value="${esc(LS.get('ag-member:phone', ''))}"></div>
        <p class="err" id="le" hidden></p>
        <button class="btn gold block" id="lb" type="submit">${ic('phone', 22)} اطلب الربط</button>
      </form>
      <p class="hint mp-why">${ic('lock', 16)} كل جوال بيسجّل حضور صاحبه بس، وبيحتاج بصمتك أو رمز جوالك.</p>
      ${demoNote()}</div>`,
  wait: () => `<div class="auth mp-auth">${crest()}
      <div class="mp-pulse" aria-hidden="true">${ic('phone', 34, 1.8)}</div>
      <h1>طلبك وصل للاستقبال</h1>
      <p class="lead">خلي الموظف يأكّد إنه إنت. هالصفحة بتتحدّث لحالها.</p>
      <div class="card pad mp-reqcard"><span>الرقم</span><b class="ltr">${esc(U.prettyPhone(M.req && M.req.phone))}</b></div>
      <button class="btn ghost" data-act="cancelReq">غيّر الرقم</button>
      ${demoNote()}</div>`,
  nocard: () => `<div class="auth">${crest()}<h1>بياناتك عم تتجهّز</h1><p class="lead">جوالك مربوط، بس بطاقتك لسا ما وصلت. إذا طوّلت، اسأل الاستقبال.</p>
      <button class="btn ghost" data-act="unbindAsk">إلغاء ربط هالجوال</button>${unbindConfirm()}</div>`,
  card: cardView
};

function cardView() {
  const c = M.card, t = today();
  const visits = new Set((c.visits || []).filter(v => U.parseD(v)));
  if (M.todayDoc) visits.add(t);
  const vlist = Array.from(visits).sort();
  const s = U.status(c, t, c.alertDays || 5);
  const d = U.daysLeft(c, t);
  const total = U.periodDays(c);
  const pct = total > 0 ? Math.min(1, Math.max(0, d) / total) : (d >= 0 ? 1 : 0);
  const C = 2 * Math.PI * 52;
  const color = s === 'expired' ? 'var(--bad)' : s === 'soon' ? 'var(--warn)' : 'var(--ok)';
  let big, small;
  if (isNaN(d)) { big = '—'; small = ''; }
  else if (d < 0) { big = String(-d); small = (-d >= 3 && -d <= 10 ? 'أيام' : 'يوم') + ' من الانتهاء'; }
  else if (d === 0) { big = 'اليوم'; small = 'آخر يوم'; }
  else { big = String(d); small = (d >= 3 && d <= 10 ? 'أيام' : 'يوم') + ' باقية'; }
  const statusTxt = s === 'expired' ? 'منتهي' : s === 'soon' ? 'قرب ينتهي' : 'فعّال';
  const month = vlist.filter(v => v.startsWith(t.slice(0, 7))).length;
  const com = U.commitment({ visits: vlist, startDate: c.startDate, endDate: c.endDate, history: [] }, t);
  return `
    <header class="mp-top">${crest('sm')}<div class="tt"><b>${esc(c.gym || 'الأمير جيم')}</b><small>${esc(U.longD(t))}</small></div></header>
    <section class="mp-hello"><h1>أهلاً ${esc(U.firstName(c.name))}</h1>
      <div class="tags"><span class="tag st-${s}">${statusTxt}</span>${c.section ? `<span class="tag">${esc(U.SECTIONS[c.section] || '')}</span>` : ''}${c.captain ? `<span class="tag gold">${ic('crown', 14)}${esc(c.captain)}</span>` : ''}</div></section>
    ${actionHTML(c, s, d, t)}
    <div class="card ring-card">
      <div class="ring" style="--c:${color}"><svg viewBox="0 0 120 120"><circle class="trk" cx="60" cy="60" r="52"/><circle class="val" cx="60" cy="60" r="52" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - pct)).toFixed(2)}"/></svg>
        <div class="ctr"><b class="${big === 'اليوم' ? 'w' : ''}">${esc(big)}</b><small>${esc(small)}</small></div></div>
      <dl class="kv">
        <div><dt>العرض</dt><dd>${esc(c.offer || '—')}</dd></div>
        <div><dt>من</dt><dd>${esc(U.fmtD(c.startDate))}</dd></div>
        <div><dt>لغاية</dt><dd>${esc(U.fmtD(c.endDate))}</dd></div>
      </dl>
    </div>
    <div class="metrics">
      <div class="card metric"><small>حضور هالشهر</small><b>${month}</b><span>${esc(U.MONTHS[Number(t.slice(5, 7)) - 1])}</span></div>
      <div class="card metric"><small>كل حضورك</small><b>${vlist.length}</b><span>مرة</span></div>
      <div class="card metric"><small>اشتراكك رقم</small><b>${c.subs || 1}</b><span>بالنادي</span></div>
    </div>
    <div class="card commit">
      <div class="commit-top"><b>التزامك: ${esc(com.label)}</b><span>${com.total ? esc(com.perWeek) + ' مرة بالأسبوع' : ''}</span></div>
      <div class="meter l${com.level}"><i></i><i></i><i></i><i></i></div>
      ${weeksHTML(visits, t)}
    </div>
    <footer class="mp-foot">
      <button class="btn ghost sm" data-act="unbindAsk">مش جوالك؟ إلغاء ربط هالجوال</button>
      ${unbindConfirm()}
      ${!DEMO && M.bioIssue ? `<button class="btn ghost sm" data-act="resetBio">مشكلة بالبصمة؟ فعّلها من جديد</button>` : ''}
      ${demoNote()}
    </footer>`;
}
function weeksHTML(visits, t) {
  const d = U.parseD(t); if (!d) return '';
  const dow = (d.getDay() + 1) % 7; // السبت أول الأسبوع
  const first = U.addDays(U.addDays(t, -dow), -3 * 7);
  let cells = '', n = 0;
  for (let i = 0; i < 28; i++) {
    const day = U.addDays(first, i), fut = day > t, v = visits.has(day);
    if (v && !fut) n++;
    cells += `<i class="${fut ? 'f' : v ? 'v' : ''}${day === t ? ' t' : ''}" title="${esc(U.fmtShort(day))}"></i>`;
  }
  return `<div class="mp-weeks">${cells}</div><div class="heat-cap"><span>آخر 4 أسابيع</span><span>${n} زيارة</span></div>`;
}
function actionHTML(c, s, d, t) {
  const err = M.err ? `<p class="err mp-err">${esc(M.err)}</p>` : '';
  if (M.todayDoc) {
    const at = toDate(M.todayDoc.at);
    const via = { nfc: 'من ستيكر NFC', qr: 'من كود QR', staff: 'من الاستقبال' }[M.todayDoc.via] || '';
    return `<section class="mp-act done">${ic('check', 30, 2.6)}<div><b>حضورك مسجّل اليوم</b><small>${at ? 'الساعة ' + esc(clock(at)) : ''}${via ? ' · ' + via : ''}</small></div></section>`;
  }
  if (s === 'expired') return `<section class="mp-act bad">${ic('alert', 28)}<div><b>اشتراكك انتهى ${esc(U.fmtShort(c.endDate))}</b><small>مرّ على الاستقبال لتجدّد اشتراكك.</small></div></section>`;
  if (c.startDate && c.startDate > t) return `<section class="mp-act">${ic('clock', 28)}<div><b>اشتراكك بيبلّش ${esc(U.fmtD(c.startDate))}</b><small>سجّل حضورك من الاستقبال لحد هداك اليوم.</small></div></section>`;
  if (!M.door) return `<section class="mp-act scan"><span class="mp-scan-ic">${ic('nfc', 26)}${ic('qr', 26)}</span><div><b>لتسجيل الحضور</b><small>قرّب جوالك من ستيكر NFC أو امسح الكود على باب النادي.</small></div></section>
      ${err}${DEMO ? `<button class="btn block mt-s" data-act="demoScan">${ic('qr', 22)} نسخة تجربة: كأنك مسحت الكود</button>` : ''}`;
  const warn = s === 'soon' ? `<p class="mp-soon">${ic('alert', 18)} ${esc(d === 0 ? 'اليوم آخر يوم باشتراكك' : U.remainPhrase(d) + ' باشتراكك')}. جدّد من الاستقبال.</p>` : '';
  return `${warn}<button class="mp-go" data-act="checkin" ${M.busy ? 'disabled' : ''}>
      <span class="mp-go-ic">${M.busy ? '<span class="mp-spin"></span>' : ic('finger', 34, 1.8)}</span>
      <span class="mp-go-tx"><b>${M.busy ? 'عم يسجّل…' : 'سجّل حضوري'}</b><small>${M.busy ? '' : 'ببصمتك أو رمز جوالك'}</small></span>
    </button>${err}`;
}
function unbindConfirm() {
  if (!M.confirmUnbind) return '';
  return `<div class="mp-confirm"><p>متأكد؟ لتربطه من جديد رح تحتاج موافقة الاستقبال.</p><div class="btn-row"><button class="btn sm" data-act="unbindNo">تراجع</button><button class="btn redsolid sm" data-act="unbindYes">إلغاء الربط</button></div></div>`;
}
function toDate(at) {
  if (!at) return null;
  if (typeof at.toDate === 'function') return at.toDate();
  const d = new Date(at); return isNaN(d) ? null : d;
}
function clock(d) { try { return d.toLocaleTimeString('ar-JO-u-nu-latn', { hour: 'numeric', minute: '2-digit', timeZone: U.GYM_TZ }); } catch (e) { return d.toLocaleTimeString(); } }

/* ---------------- الأفعال ---------------- */
function bindLinkForm(f) {
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const raw = $('#lp').value.trim(), er = $('#le'), b = $('#lb');
    if (!U.isJoMobile(raw) && U.intlPhone(raw).length < 9) { er.textContent = 'اكتب رقم جوالك كامل، مثلاً 0791234567'; er.hidden = false; return; }
    b.disabled = true; er.hidden = true;
    try {
      LS.set('ag-member:phone', raw);
      await M.api.requestLink(M.uid, U.localPhone(raw), U.deviceLabel(navigator.userAgent));
    } catch (x) {
      er.textContent = x && x.code === 'permission-denied' ? 'ما قدرنا نبعت الطلب. اسأل الاستقبال.' : 'ما في إنترنت. اتصل بالواي فاي وجرّب.';
      er.hidden = false; b.disabled = false;
    }
  });
}
const ACTIONS = {
  async checkin() {
    if (M.busy || !M.card || !M.door) return;
    if (Date.now() - M.door.at > DOOR_TTL) { M.door = null; SS.del('ag-door'); M.err = 'مرّ وقت طويل من ما مسحت الكود. امسحه كمان مرة.'; render(); return; }
    M.err = ''; M.busy = true; render();
    try { await verifyOwner(); }
    catch (e) {
      M.busy = false;
      M.bioIssue = true;
      M.err = e && e.name === 'NotAllowedError' ? 'ما تأكدنا من البصمة. اضغط وجرّب كمان مرة.' : 'البصمة ما اشتغلت على هالجوال. جرّب كمان مرة.';
      render(); return;
    }
    const t = today(), id = M.binding.memberId;
    try {
      const existing = await M.api.getCheckin(id, t);
      if (!existing) await M.api.checkin(id, t, M.door.key, M.door.via, M.uid);
      M.todayDoc = existing || { at: new Date(), via: M.door.via };
      M.busy = false; M.bioIssue = false;
      SS.del('ag-door'); M.door = null;
      celebrate();
      render();
    } catch (e) {
      M.busy = false;
      if (e && e.code === 'permission-denied') {
        // يمكن الاستقبال سجّل حضوره بنفس اللحظة
        let ex = null; try { ex = await M.api.getCheckin(id, t); } catch (x) {}
        if (ex) { M.todayDoc = ex; SS.del('ag-door'); M.door = null; render(); return; }
        SS.del('ag-door'); M.door = null;
        M.err = 'ما زبط التسجيل. امسح كود الباب من جديد. إذا ضلّت المشكلة، تأكد إنه تاريخ وساعة جوالك صح، أو راجع الاستقبال.';
      } else M.err = 'ما في إنترنت. اتصل بالواي فاي وجرّب كمان مرة.';
      render();
    }
  },
  async cancelReq() { try { await M.api.cancelRequest(M.uid); } catch (e) {} M.hadReq = false; },
  unbindAsk() { M.confirmUnbind = true; render(); },
  unbindNo() { M.confirmUnbind = false; render(); },
  async unbindYes() { M.confirmUnbind = false; try { await M.api.unbind(M.uid); LS.del(CRED_KEY); } catch (e) { M.err = 'ما قدرنا نلغي الربط. جرّب كمان مرة.'; render(); } },
  resetBio() { LS.del(CRED_KEY); M.bioIssue = false; M.err = 'رح نطلب بصمتك من جديد لما تسجّل حضورك.'; render(); },
  demoScan() { M.door = { key: 'demo', via: 'qr', at: Date.now() }; M.err = ''; render(); }
};
document.addEventListener('click', e => {
  const a = e.target.closest('[data-act]');
  if (!a || !ACTIONS[a.dataset.act]) return;
  e.preventDefault();
  ACTIONS[a.dataset.act](a);
});

function celebrate() {
  const c = M.card, t = today(), d = U.daysLeft(c, t), s = U.status(c, t, c.alertDays || 5);
  const line = isNaN(d) ? '' : d === 0 ? 'اليوم آخر يوم باشتراكك' : U.remainPhrase(d) + ' باشتراكك';
  const el = document.createElement('div');
  el.className = 'mp-ok' + (s === 'soon' ? ' soon' : '');
  el.setAttribute('role', 'status');
  el.innerHTML = `<div class="mp-ok-in"><svg class="mp-ok-ic" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52"/><path d="m38 62 15 15 30-32"/></svg>
    <h2>تم تسجيل حضورك</h2><p>أهلاً ${esc(U.firstName(c.name))}، تمرين موفّق 💪</p>${line ? `<small>${esc(line)}</small>` : ''}</div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) try { navigator.vibrate([20, 60, 30]); } catch (e) {}
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 350); };
  el.addEventListener('click', close);
  setTimeout(close, 3800);
}

// إذا رجع المشترك للصفحة بعد ما سكّرها (نفس الجلسة)، بنحدّث حالة اليوم
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && M.binding) { M.door = readDoor() || M.door; loadToday(); } });

boot();
