/**
 * ระบบลงทะเบียน สวัสดีปีใหม่ 2570 โรงเรียนนางรอง
 * Backend: Google Apps Script ผูกกับ Google Sheet
 *
 * วิธีติดตั้ง ดู README.md
 * ตั้งค่าใน Project Settings > Script Properties:
 *   ADMIN_PIN    รหัสสำหรับหน้าสุ่ม/ผู้ดูแล (ต้องตั้ง)
 *   VENUE_LAT    ละติจูดจุดจัดงาน   (ตั้งจากหน้าผู้ดูแลได้)
 *   VENUE_LNG    ลองจิจูดจุดจัดงาน
 *   VENUE_RADIUS รัศมีที่ถือว่า "อยู่ในงาน" (เมตร) ค่าเริ่มต้น 300
 *   LOCATION_MODE  block (ค่าเริ่มต้น) = ออกบัตรเฉพาะคนที่อยู่ในงาน, flag = ออกบัตรให้แต่ทำเครื่องหมาย
 *   REG_OPEN     1 = เปิดรับลงทะเบียน (กดเปิด/ปิดจากหน้าผู้ดูแล)
 */

const SH_ATT = 'ผู้ลงทะเบียน';
const SH_PRZ = 'รางวัล';
const SH_WIN = 'ผู้ได้รางวัล';
const ATT_HEAD = ['id', 'เลข', 'ชื่อ-นามสกุล', 'อีเมล', 'หน่วยงาน', 'lat', 'lng', 'ความแม่นยำ(ม.)', 'ระยะจากงาน(ม.)', 'อยู่ในงาน', 'เวลาลงทะเบียน'];
const PRZ_HEAD = ['ลำดับ', 'ชื่อรางวัล', 'จำนวน', 'ผู้สนับสนุน'];
const WIN_HEAD = ['เวลา', 'รางวัล', 'เลข', 'ชื่อ-นามสกุล', 'id', 'สถานะ'];

function doGet(e) { return handle_(e.parameter || {}); }
function doPost(e) {
  let p = {};
  try { p = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'bad_json' }); }
  return handle_(p);
}

function handle_(p) {
  try {
    const fn = ACTIONS[p.action];
    if (!fn) return out_({ ok: false, error: 'unknown_action' });
    return out_(fn(p));
  } catch (err) {
    return out_({ ok: false, error: String(err.message || err) });
  }
}

const ACTIONS = {
  config: () => ({ ok: true, venue: venue_(), regOpen: regOpen_(), count: Math.max(0, sheet_(SH_ATT, ATT_HEAD).getLastRow() - 1) }),
  register: register_,
  ticket: p => {
    const r = rows_(SH_ATT).find(a => a.id === String(p.id || ''));
    if (!r) return { ok: false, error: 'not_found' };
    return { ok: true, ticket: publicTicket_(r) };
  },
  // ---- ผู้ดูแล (ต้องมี pin) ----
  login: p => (admin_(p), { ok: true }),
  state: p => { admin_(p); return stateObj_(); },
  setVenue: p => {
    admin_(p);
    const lat = Number(p.lat), lng = Number(p.lng), rad = Number(p.radius || 300);
    if (!isFinite(lat) || !isFinite(lng)) throw new Error('bad_location');
    props_().setProperties({ VENUE_LAT: String(lat), VENUE_LNG: String(lng), VENUE_RADIUS: String(rad) });
    return { ok: true, venue: venue_() };
  },
  setPrizes: p => {
    admin_(p);
    const list = (p.prizes || []).filter(x => x && String(x.name || '').trim());
    const sh = sheet_(SH_PRZ, PRZ_HEAD);
    if (p.mode !== 'append') sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), PRZ_HEAD.length).clearContent();
    const start = p.mode === 'append' ? sh.getLastRow() : 1;
    const vals = list.map((x, i) => [start + i, String(x.name).trim(), Math.max(1, parseInt(x.qty, 10) || 1), String(x.sponsor || '').trim()]);
    if (vals.length) sh.getRange(sh.getLastRow() + 1, 1, vals.length, PRZ_HEAD.length).setValues(vals);
    return stateObj_();
  },
  setRegOpen: p => {
    admin_(p);
    if (p.open && !venue_().set) throw new Error('ตั้งจุดจัดงานก่อนเปิดรับลงทะเบียน');
    props_().setProperty('REG_OPEN', p.open ? '1' : '0');
    return stateObj_();
  },
  // ล้างข้อมูล: what = attendees (รวมผลการสุ่ม) | prizes | winners
  clearData: p => {
    admin_(p);
    if (p.confirm !== 'ยืนยัน') throw new Error('ต้องพิมพ์คำว่า ยืนยัน ก่อน');
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      const wipe = (name, head) => { const sh = sheet_(name, head); if (sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1); };
      if (p.what === 'attendees') { wipe(SH_ATT, ATT_HEAD); wipe(SH_WIN, WIN_HEAD); }
      else if (p.what === 'prizes') wipe(SH_PRZ, PRZ_HEAD);
      else if (p.what === 'winners') wipe(SH_WIN, WIN_HEAD);
      else throw new Error('ไม่รู้จักข้อมูลที่จะล้าง');
      return stateObj_();
    } finally { lock.releaseLock(); }
  },
  draw: draw_,
  drawMany: drawMany_,
  drawPrize: drawPrize_,
  // เจ้าของเลขไม่อยู่: ทำเครื่องหมาย "ข้าม" เลขนี้จะไม่ถูกสุ่มอีก และรางวัลกลับมาให้สุ่มใหม่
  // ส่ง id มาเพื่อข้ามคนที่ระบุ ถ้าไม่ส่ง จะข้ามคนล่าสุด
  skipWin: p => {
    admin_(p);
    const lock = LockService.getScriptLock(); lock.waitLock(10000);
    try {
      const sh = sheet_(SH_WIN, WIN_HEAD);
      const vals = sh.getDataRange().getValues();
      const id = String(p.id || '');
      for (let i = vals.length - 1; i >= 1; i--) {
        if (vals[i][2] !== '' && vals[i][5] !== SKIP && (!id || String(vals[i][4]) === id)) { sh.getRange(i + 1, 6, 1, 1).setValues([[SKIP]]); break; }
      }
      return stateObj_();
    } finally { lock.releaseLock(); }
  },
};
const SKIP = 'ข้าม';
const PENDING = 'รอสุ่มรางวัล';

function register_(p) {
  const name = String(p.name || '').trim().slice(0, 120);
  const email = String(p.email || '').trim().toLowerCase().slice(0, 200);
  const group = String(p.group || '').trim().slice(0, 120);
  if (!name) throw new Error('ต้องกรอกชื่อ');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('อีเมลไม่ถูกต้อง');

  const lat = Number(p.lat), lng = Number(p.lng), acc = Number(p.accuracy);
  const hasLoc = isFinite(lat) && isFinite(lng) && p.lat !== null && p.lat !== '';
  const v = venue_();
  let dist = '', onSite = 'ไม่ทราบ';
  if (hasLoc && v.set) {
    dist = Math.round(haversine_(lat, lng, v.lat, v.lng));
    // เผื่อความคลาดเคลื่อนของ GPS ไม่เกิน 200 ม.
    onSite = dist <= v.radius + Math.min(isFinite(acc) ? acc : 0, 200) ? 'ใช่' : 'ไม่ใช่';
  }
  if (!regOpen_()) throw new Error('ขณะนี้ปิดรับลงทะเบียน');
  if (v.mode === 'block' && !v.set) throw new Error('ผู้จัดยังไม่ได้ตั้งจุดจัดงาน');
  if (v.mode === 'block' && onSite !== 'ใช่') {
    throw new Error(hasLoc ? 'ตำแหน่งของคุณอยู่นอกบริเวณงาน กรุณาลงทะเบียนที่หน้างาน' : 'ต้องอนุญาตให้ใช้ตำแหน่งเพื่อยืนยันว่าอยู่ที่งาน');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rows = rows_(SH_ATT);
    const dup = rows.find(r => r.email === email);
    if (dup) return { ok: true, existing: true, ticket: publicTicket_(dup) };
    const used = new Set(rows.map(r => r.number));
    if (used.size >= 9999) throw new Error('เลขเต็มแล้ว');
    let n;
    do { n = String(Math.floor(Math.random() * 9999) + 1).padStart(4, '0'); } while (used.has(n));
    const id = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    const now = new Date();
    sheet_(SH_ATT, ATT_HEAD).appendRow([id, "'" + n, name, email, group,
      hasLoc ? lat : '', hasLoc ? lng : '', isFinite(acc) ? Math.round(acc) : '', dist, onSite, now]);
    return { ok: true, existing: false, ticket: publicTicket_({ id, number: n, name, group, created: now }) };
  } finally { lock.releaseLock(); }
}

// เลขที่ยังไม่เคยออก (รวมเลขที่ถูกข้ามด้วย จะไม่ออกซ้ำ)
function pool_(st) {
  const won = new Set(st.winners.map(w => w.number));
  return st.attendees.filter(a => !won.has(a.number));
}
function shuffle_(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function left_(st, name) {
  const p = st.prizes.filter(x => x.name === name).reduce((s, x) => s + x.qty, 0);
  return p - st.winners.filter(w => w.prize === name && !w.skipped).length;
}
// สุ่ม 1 รางวัลจากที่เหลือ โอกาสตามจำนวนชิ้นที่เหลือ
function randomPrize_(st) {
  const names = [...new Set(st.prizes.map(x => x.name))].map(n => ({ n, left: left_(st, n) })).filter(x => x.left > 0);
  const tot = names.reduce((s, x) => s + x.left, 0);
  if (!tot) throw new Error('รางวัลหมดแล้ว');
  let r = Math.random() * tot;
  for (const x of names) { if ((r -= x.left) < 0) return x.n; }
  return names[names.length - 1].n;
}
const pub_ = a => ({ id: a.id, number: a.number, name: a.name, group: a.group });

// สุ่ม 1 คน (ระบุรางวัล) ส่ง decoys = จำนวนเลขหลอกสำหรับโหมดคัดออก (ไม่บันทึก)
function draw_(p) {
  admin_(p);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const st = stateObj_();
    const pool = shuffle_(pool_(st));
    if (!pool.length) throw new Error('ไม่มีเลขเหลือให้สุ่ม');
    const pick = pool[0];
    const prize = String(p.prize || '').slice(0, 200);
    sheet_(SH_WIN, WIN_HEAD).appendRow([new Date(), prize, "'" + pick.number, pick.name, pick.id, '']);
    const s2 = stateObj_();
    s2.picked = Object.assign(pub_(pick), { prize });
    s2.decoys = pool.slice(1, 1 + Math.min(20, Math.max(0, parseInt(p.decoys, 10) || 0))).map(pub_);
    return s2;
  } finally { lock.releaseLock(); }
}

// สุ่มหลายคนพร้อมกัน: มี prize = ทุกคนได้รางวัลนี้, ไม่มี prize = รอให้ผู้โชคดีมากดสุ่มรางวัลเอง
function drawMany_(p) {
  admin_(p);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const st = stateObj_();
    const prize = String(p.prize || '').slice(0, 200);
    let n = Math.max(1, Math.min(100, parseInt(p.n, 10) || 1));
    if (prize) { const l = left_(st, prize); if (l <= 0) throw new Error('รางวัลนี้หมดแล้ว'); n = Math.min(n, l); }
    const pool = shuffle_(pool_(st));
    if (!pool.length) throw new Error('ไม่มีเลขเหลือให้สุ่ม');
    const picks = pool.slice(0, n), now = new Date();
    const rows = picks.map(a => [now, prize, "'" + a.number, a.name, a.id, prize ? '' : PENDING]);
    const sh = sheet_(SH_WIN, WIN_HEAD);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, WIN_HEAD.length).setValues(rows);
    const s2 = stateObj_();
    s2.picks = picks.map(a => Object.assign(pub_(a), { prize }));
    return s2;
  } finally { lock.releaseLock(); }
}

// สุ่มรางวัล: ส่ง id = ให้รางวัลแก่ผู้โชคดีที่รอสุ่มรางวัล, ไม่ส่ง = แค่สุ่มชื่อรางวัล (ยังไม่บันทึก)
function drawPrize_(p) {
  admin_(p);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const st = stateObj_();
    const prize = randomPrize_(st);
    const id = String(p.id || '');
    if (!id) return Object.assign(st, { prize });
    const sh = sheet_(SH_WIN, WIN_HEAD);
    const vals = sh.getDataRange().getValues();
    for (let i = vals.length - 1; i >= 1; i--) {
      if (String(vals[i][4]) === id && vals[i][5] === PENDING) {
        sh.getRange(i + 1, 1, 1, 6).setValues([[new Date(), prize, vals[i][2], vals[i][3], vals[i][4], '']]);
        const s2 = stateObj_(); s2.prize = prize; return s2;
      }
    }
    throw new Error('ไม่พบผู้โชคดีที่รอสุ่มรางวัล');
  } finally { lock.releaseLock(); }
}

// ---------- helpers ----------
function stateObj_() {
  const attendees = rows_(SH_ATT).map(r => ({ id: r.id, number: r.number, name: r.name, group: r.group, onSite: r.onSite, dist: r.dist, created: r.created }));
  const prizes = sheet_(SH_PRZ, PRZ_HEAD).getDataRange().getValues().slice(1)
    .filter(r => String(r[1]).trim()).map(r => ({ order: Number(r[0]) || 0, name: String(r[1]), qty: Number(r[2]) || 1, sponsor: String(r[3] || '') }));
  const winners = sheet_(SH_WIN, WIN_HEAD).getDataRange().getValues().slice(1)
    .filter(r => r[2] !== '').map(r => ({ time: r[0], prize: String(r[1]), number: String(r[2]).replace(/^'/, '').padStart(4, '0'), name: String(r[3]), id: String(r[4]), skipped: r[5] === SKIP, pending: r[5] === PENDING }));
  return { ok: true, attendees, prizes, winners, venue: venue_(), regOpen: regOpen_() };
}

function rows_(name) {
  return sheet_(name, ATT_HEAD).getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({
    id: String(r[0]), number: String(r[1]).replace(/^'/, '').padStart(4, '0'), name: String(r[2]), email: String(r[3]).toLowerCase(),
    group: String(r[4]), dist: r[8], onSite: String(r[9]), created: r[10],
  }));
}

function publicTicket_(r) {
  return { id: r.id, number: r.number, name: r.name, group: r.group || '', created: r.created };
}

function sheet_(name, head) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function regOpen_() { return props_().getProperty('REG_OPEN') === '1'; }

function props_() { return PropertiesService.getScriptProperties(); }

function venue_() {
  const p = props_().getProperties();
  const lat = Number(p.VENUE_LAT), lng = Number(p.VENUE_LNG);
  return {
    set: p.VENUE_LAT !== undefined && isFinite(lat) && isFinite(lng),
    lat, lng,
    radius: Number(p.VENUE_RADIUS) || 300,
    mode: p.LOCATION_MODE === 'flag' ? 'flag' : 'block',
    eventName: p.EVENT_NAME || 'สวัสดีปีใหม่ 2570 โรงเรียนนางรอง',
  };
}

function admin_(p) {
  const pin = props_().getProperty('ADMIN_PIN');
  if (!pin) throw new Error('ยังไม่ได้ตั้ง ADMIN_PIN ใน Script Properties');
  if (String(p.pin || '') !== pin) throw new Error('รหัสผู้ดูแลไม่ถูกต้อง');
}

function haversine_(a1, o1, a2, o2) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dA = rad(a2 - a1), dO = rad(o2 - o1);
  const h = Math.sin(dA / 2) ** 2 + Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(dO / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/** รันครั้งแรกจากเมนู Run เพื่อสร้างแท็บและขอสิทธิ์ */
function setup() {
  sheet_(SH_ATT, ATT_HEAD); sheet_(SH_PRZ, PRZ_HEAD); sheet_(SH_WIN, WIN_HEAD);
  if (!props_().getProperty('ADMIN_PIN')) props_().setProperty('ADMIN_PIN', String(Math.floor(100000 + Math.random() * 900000)));
  Logger.log('ADMIN_PIN = ' + props_().getProperty('ADMIN_PIN'));
}
