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
 *   WALL_OPEN    1 = เปิดรับรูปขึ้นจอ (กดจากหน้าผู้ดูแล)
 *   WALL_FOLDER  id โฟลเดอร์ Google Drive ที่เก็บรูป (ระบบสร้างให้เอง)
 *
 * ฟังก์ชันรูปขึ้นจอใช้ Google Drive: หลังวางโค้ดนี้ ให้กด Run > setup อีกครั้งเพื่ออนุญาตสิทธิ์ Drive
 */

const SH_ATT = 'ผู้ลงทะเบียน';
const SH_PRZ = 'รางวัล';
const SH_WIN = 'ผู้ได้รางวัล';
const ATT_HEAD = ['id', 'เลข', 'ชื่อ-นามสกุล', 'อีเมล', 'หน่วยงาน', 'lat', 'lng', 'ความแม่นยำ(ม.)', 'ระยะจากงาน(ม.)', 'อยู่ในงาน', 'เวลาลงทะเบียน'];
const PRZ_HEAD = ['ลำดับ', 'ชื่อรางวัล', 'จำนวน', 'ผู้สนับสนุน'];
const WIN_HEAD = ['เวลา', 'รางวัล', 'เลข', 'ชื่อ-นามสกุล', 'id', 'สถานะ', 'รับของแล้ว'];
const SH_WALL = 'รูปขึ้นจอ';
const WALL_HEAD = ['id', 'เวลาส่ง', 'ชื่อผู้ส่ง', 'ข้อความ', 'วินาที', 'ยอด(บาท)', 'รูป', 'สลิป', 'รหัสในสลิป', 'สถานะ', 'เวลาเริ่มแสดง', 'หมายเหตุ'];
const SH_BG = 'พื้นหลังจอ';
const BG_HEAD = ['fileId', 'เวลา', 'ชื่อไฟล์'];
// แพ็กเกจเวลาขึ้นจอ: วินาที -> บาท
const WALL_PLANS = { 60: 5, 90: 10 };
const SH_CAND = 'ผู้เข้าประกวด';
const CAND_HEAD = ['id', 'ชื่อ', 'รูป', 'เวลาเพิ่ม'];
const SH_VOTE = 'โหวต';
const VOTE_HEAD = ['อีเมล', 'id ผู้เข้าประกวด', 'เวลา'];
const W_WAIT = 'รอตรวจ', W_OK = 'อนุมัติ', W_NO = 'ไม่อนุมัติ', W_SHOW = 'กำลังแสดง', W_DONE = 'แสดงแล้ว';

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
  config: () => ({ ok: true, venue: venue_(), regOpen: regOpen_(), count: Math.max(0, sheet_(SH_ATT, ATT_HEAD).getLastRow() - 1), countdownAt: props_().getProperty('COUNTDOWN_AT') || '' }),
  setCountdown: p => { admin_(p); const t = new Date(p.at); if (isNaN(t)) throw new Error('เวลาไม่ถูกต้อง'); props_().setProperty('COUNTDOWN_AT', t.toISOString()); return { ok: true, countdownAt: t.toISOString() }; },
  // ---- รับรางวัล: สแกนบัตร (id) หรือพิมพ์เลข (number) ----
  claim: claim_,
  // ---- ตรวจความพร้อม ----
  health: health_,
  // ---- โหวต ----
  voteInfo: () => ({ ok: true, open: props_().getProperty('VOTE_OPEN') === '1', title: voteTitle_(), cands: cands_() }),
  vote: vote_,
  voteAdmin: p => { admin_(p); return voteState_(); },
  setVote: p => { admin_(p); if (p.open !== undefined) props_().setProperty('VOTE_OPEN', p.open ? '1' : '0'); if (p.title) props_().setProperty('VOTE_TITLE', String(p.title).slice(0, 80)); return voteState_(); },
  candAdd: p => {
    admin_(p);
    const name = String(p.name || '').trim().slice(0, 80); if (!name) throw new Error('กรุณากรอกชื่อผู้เข้าประกวด');
    const photo = p.image ? saveImg_(p.image, 'cand-' + Date.now(), true) : '';
    sheet_(SH_CAND, CAND_HEAD).appendRow([Utilities.getUuid().slice(0, 8), name, photo, new Date()]);
    return voteState_();
  },
  candDel: p => {
    admin_(p);
    const sh = sheet_(SH_CAND, CAND_HEAD), v = sh.getDataRange().getValues();
    for (let i = v.length - 1; i >= 1; i--) if (String(v[i][0]) === String(p.id)) sh.deleteRow(i + 1);
    return voteState_();
  },
  register: register_,
  adminRegister: adminRegister_,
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
  // ล้างข้อมูล: what = attendees (รวมผลการสุ่ม) | prizes | winners | wall
  clearData: p => {
    admin_(p);
    if (p.confirm !== 'ยืนยัน') throw new Error('ต้องพิมพ์คำว่า ยืนยัน ก่อน');
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      const wipe = (name, head) => { const sh = sheet_(name, head); if (sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1); };
      if (p.what === 'attendees') { wipe(SH_ATT, ATT_HEAD); wipe(SH_WIN, WIN_HEAD); }
      else if (p.what === 'prizes') wipe(SH_PRZ, PRZ_HEAD);
      else if (p.what === 'winners') wipe(SH_WIN, WIN_HEAD);
      else if (p.what === 'votes') wipe(SH_VOTE, VOTE_HEAD);
      else if (p.what === 'wall') wipe(SH_WALL, WALL_HEAD); // ไฟล์รูปยังอยู่ในโฟลเดอร์ Drive
      else throw new Error('ไม่รู้จักข้อมูลที่จะล้าง');
      return stateObj_();
    } finally { lock.releaseLock(); }
  },
  draw: draw_,
  // ---- รูปขึ้นจอ ----
  wallInfo: () => ({ ok: true, open: wallOpen_(), plans: WALL_PLANS }),
  wallSubmit: wallSubmit_,
  wallStatus: p => {
    const all = wallRows_(), w = all.find(x => x.id === String(p.id || ''));
    if (!w) return { ok: false, error: 'not_found' };
    const queue = all.filter(x => x.status === W_OK);
    return { ok: true, item: { id: w.id, status: w.status, note: w.note, secs: w.secs, amount: w.amount }, ahead: w.status === W_OK ? queue.findIndex(x => x.id === w.id) + (all.some(x => x.status === W_SHOW) ? 1 : 0) : 0 };
  },
  wallAdmin: p => { admin_(p); return wallState_(); },
  wallSlip: p => {
    admin_(p);
    const w = wallRows_().find(x => x.id === String(p.id || ''));
    if (!w || !w.slip) throw new Error('ไม่พบสลิป');
    const b = DriveApp.getFileById(w.slip).getBlob();
    return { ok: true, data: 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes()) };
  },
  wallReview: p => { admin_(p); wallSet_(p.id, { status: p.approve ? W_OK : W_NO, note: String(p.note || '').slice(0, 200) }); return wallState_(); },
  wallShow: p => { admin_(p); wallSet_(p.id, { status: W_SHOW, start: new Date() }); return wallState_(); },
  wallDone: p => { admin_(p); wallSet_(p.id, { status: W_DONE }); return wallState_(); },
  setWallOpen: p => { admin_(p); props_().setProperty('WALL_OPEN', p.open ? '1' : '0'); return wallState_(); },
  bgAdd: p => {
    admin_(p);
    const id = saveImg_(p.image, 'bg-' + Date.now(), true);
    sheet_(SH_BG, BG_HEAD).appendRow([id, new Date(), String(p.name || '').slice(0, 100)]);
    return wallState_();
  },
  bgDel: p => {
    admin_(p);
    const sh = sheet_(SH_BG, BG_HEAD), vals = sh.getDataRange().getValues();
    for (let i = vals.length - 1; i >= 1; i--) if (String(vals[i][0]) === String(p.fileId)) { sh.deleteRow(i + 1); try { DriveApp.getFileById(String(p.fileId)).setTrashed(true); } catch (e) {} }
    return wallState_();
  },
  setBgSecs: p => { admin_(p); props_().setProperty('BG_SECS', String(Math.max(3, Math.min(120, parseInt(p.secs, 10) || 8)))); return wallState_(); },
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
    const n = newNumber_(rows);
    const id = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    const now = new Date();
    sheet_(SH_ATT, ATT_HEAD).appendRow([id, "'" + n, name, email, group,
      hasLoc ? lat : '', hasLoc ? lng : '', isFinite(acc) ? Math.round(acc) : '', dist, onSite, now]);
    return { ok: true, existing: false, ticket: publicTicket_({ id, number: n, name, group, created: now }) };
  } finally { lock.releaseLock(); }
}

function newNumber_(rows) {
  const used = new Set(rows.map(r => r.number));
  if (used.size >= 9999) throw new Error('เลขเต็มแล้ว');
  let n;
  do { n = String(Math.floor(Math.random() * 9999) + 1).padStart(4, '0'); } while (used.has(n));
  return n;
}

// เจ้าหน้าที่เพิ่มชื่อให้คนที่ไม่มีมือถือ: ไม่ตรวจตำแหน่ง อีเมลไม่บังคับ เพิ่มได้แม้ปิดรับลงทะเบียน
// ชื่อซ้ำ: ส่ง dupName กลับไปให้ยืนยันก่อน (ส่ง force:true เพื่อเพิ่มต่อ)
function adminRegister_(p) {
  admin_(p);
  const name = String(p.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const email = String(p.email || '').trim().toLowerCase().slice(0, 200);
  const group = String(p.group || '').trim().slice(0, 120);
  if (!name) throw new Error('ต้องกรอกชื่อ');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('อีเมลไม่ถูกต้อง (เว้นว่างได้)');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rows = rows_(SH_ATT);
    if (email) { const dup = rows.find(r => r.email === email); if (dup) return { ok: true, existing: true, ticket: publicTicket_(dup) }; }
    const key = name.replace(/\s+/g, ' ');
    const same = rows.find(r => String(r.name).trim().replace(/\s+/g, ' ') === key);
    if (same && !p.force) return { ok: true, dupName: publicTicket_(same) };
    const n = newNumber_(rows);
    const id = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    const now = new Date();
    sheet_(SH_ATT, ATT_HEAD).appendRow([id, "'" + n, name, email, group, '', '', '', '', 'เจ้าหน้าที่เพิ่ม', now]);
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
    const rows = picks.map(a => [now, prize, "'" + a.number, a.name, a.id, prize ? '' : PENDING, '']);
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

// ---------- รับรางวัล ----------
function claim_(p) {
  admin_(p);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const att = rows_(SH_ATT);
    const num = String(p.number || '').replace(/\D/g, '');
    const a = p.id ? att.find(x => x.id === String(p.id)) : att.find(x => num && x.number === num.padStart(4, '0'));
    if (!a) return { ok: true, found: false };
    const sh = sheet_(SH_WIN, WIN_HEAD);
    if (sh.getRange(1, 7).getValue() === '') sh.getRange(1, 7).setValue(WIN_HEAD[6]).setFontWeight('bold');
    const v = sh.getDataRange().getValues(), wins = [], now = new Date();
    for (let i = 1; i < v.length; i++) {
      if (String(v[i][4]) !== a.id || v[i][5] === SKIP) continue;
      const w = { prize: String(v[i][1]), pending: v[i][5] === PENDING, claimed: v[i][6] ? new Date(v[i][6]).getTime() : 0, now: false };
      if (p.confirm && !w.pending && w.prize && !w.claimed) { sh.getRange(i + 1, 7).setValue(now); w.claimed = now.getTime(); w.now = true; }
      wins.push(w);
    }
    return { ok: true, found: true, attendee: pub_(a), wins };
  } finally { lock.releaseLock(); }
}

// ---------- ตรวจความพร้อม ----------
function health_(p) {
  admin_(p);
  const c = [], add = (name, ok, msg, warn) => c.push({ name, ok, warn: !!warn, msg });
  try { const st = stateObj_();
    add('เชื่อม Google Sheet', true, 'ผู้ลงทะเบียน ' + st.attendees.length + ' คน');
    add('จุดจัดงาน', st.venue.set, st.venue.set ? 'รัศมี ' + st.venue.radius + ' ม.' : 'ยังไม่ได้ตั้ง กดตั้งที่สถานที่จัดงาน');
    const q = st.prizes.reduce((s, x) => s + x.qty, 0);
    add('รางวัล', q > 0, q ? st.prizes.length + ' รายการ ' + q + ' ชิ้น' : 'ยังไม่มีรางวัล');
    add('เปิดรับลงทะเบียน', st.regOpen, st.regOpen ? 'เปิดอยู่' : 'ปิดอยู่ (เปิดเมื่อพร้อม)', !st.regOpen);
    const test = rows_(SH_ATT).filter(a => /@example\.com$/i.test(a.email)).length;
    add('ข้อมูลทดสอบ', !test, test ? 'ยังมีรายชื่อทดสอบ ' + test + ' คน (ล้างก่อนงาน)' : 'ไม่มี', !!test);
    add('ผลการสุ่มค้าง', !st.winners.length, st.winners.length ? 'มีผลการสุ่มแล้ว ' + st.winners.length + ' รายการ' : 'ยังไม่มี', !!st.winners.length);
  } catch (e) { add('เชื่อม Google Sheet', false, String(e.message || e)); }
  try {
    const f = folder_(); const t = f.createFile(Utilities.newBlob('ok', 'text/plain', 'health-check.txt'));
    t.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); t.setTrashed(true);
    add('Google Drive (รูปขึ้นจอ)', true, 'โฟลเดอร์ "' + f.getName() + '" พร้อม');
  } catch (e) { add('Google Drive (รูปขึ้นจอ)', false, 'ใช้ไม่ได้: ' + (e.message || e) + ' (กด Run > setup เพื่ออนุญาตสิทธิ์)'); }
  const w = wallState_();
  add('พื้นหลังจอรูป', w.bgs.length > 0, w.bgs.length ? w.bgs.length + ' รูป' : 'ยังไม่มี (จอจะแสดงตราโรงเรียน)', !w.bgs.length);
  const cd = props_().getProperty('COUNTDOWN_AT');
  add('เวลานับถอยหลัง', !!cd, cd ? Utilities.formatDate(new Date(cd), 'Asia/Bangkok', 'd/M/yyyy HH:mm') : 'ใช้ค่าเริ่มต้น เที่ยงคืน 1 ม.ค. 2570', !cd);
  return { ok: true, checks: c, time: new Date().getTime() };
}

// ---------- โหวต ----------
function voteTitle_() { return props_().getProperty('VOTE_TITLE') || 'โหวตชุดสวยประจำงาน'; }
function cands_() {
  return sheet_(SH_CAND, CAND_HEAD).getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({ id: String(r[0]), name: String(r[1]), photo: String(r[2] || '') }));
}
function voteState_() {
  const cands = cands_(), votes = sheet_(SH_VOTE, VOTE_HEAD).getDataRange().getValues().slice(1).filter(r => r[0]);
  const n = {}; votes.forEach(r => { n[String(r[1])] = (n[String(r[1])] || 0) + 1; });
  cands.forEach(c => { c.votes = n[c.id] || 0; });
  return { ok: true, open: props_().getProperty('VOTE_OPEN') === '1', title: voteTitle_(), cands, total: votes.filter(r => cands.some(c => c.id === String(r[1]))).length };
}
function vote_(p) {
  if (props_().getProperty('VOTE_OPEN') !== '1') throw new Error('ขณะนี้ปิดโหวต');
  const email = String(p.email || '').trim().toLowerCase();
  if (!rows_(SH_ATT).some(a => a.email === email)) throw new Error('ไม่พบอีเมลนี้ในรายชื่อผู้ลงทะเบียน ใช้อีเมลเดียวกับที่ลงทะเบียน');
  const cand = cands_().find(c => c.id === String(p.cand || ''));
  if (!cand) throw new Error('เลือกผู้เข้าประกวดก่อน');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_(SH_VOTE, VOTE_HEAD), v = sh.getDataRange().getValues();
    for (let i = 1; i < v.length; i++) if (String(v[i][0]) === email) { sh.getRange(i + 1, 2, 1, 2).setValues([[cand.id, new Date()]]); return { ok: true, changed: true, cand: cand.name }; }
    sh.appendRow([email, cand.id, new Date()]);
    return { ok: true, changed: false, cand: cand.name };
  } finally { lock.releaseLock(); }
}

// ---------- รูปขึ้นจอ ----------
function wallOpen_() { return props_().getProperty('WALL_OPEN') === '1'; }
function folder_() {
  const pr = props_(); let id = pr.getProperty('WALL_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = DriveApp.createFolder('ปีใหม่2570 รูปขึ้นจอ'); pr.setProperty('WALL_FOLDER', f.getId()); return f;
}
// รับรูปแบบ data URL (ย่อขนาดจากหน้าเว็บแล้ว) บันทึกลง Drive; share = เปิดให้คนมีลิงก์ดูได้ (สำหรับแสดงบนจอ)
function saveImg_(dataUrl, name, share) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('ไฟล์รูปไม่ถูกต้อง');
  if (m[2].length > 6 * 1024 * 1024) throw new Error('รูปใหญ่เกินไป');
  const f = folder_().createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name));
  if (share) f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return f.getId();
}
function wallRows_() {
  return sheet_(SH_WALL, WALL_HEAD).getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({
    id: String(r[0]), time: r[1], name: String(r[2]), text: String(r[3]), secs: Number(r[4]) || 60, amount: Number(r[5]) || 0,
    photo: String(r[6]), slip: String(r[7]), slipRef: String(r[8]), status: String(r[9]), start: r[10] ? new Date(r[10]).getTime() : 0, note: String(r[11] || ''),
  }));
}
function wallSet_(id, o) {
  const sh = sheet_(SH_WALL, WALL_HEAD), vals = sh.getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) if (String(vals[i][0]) === String(id)) {
    if (o.status) sh.getRange(i + 1, 10).setValue(o.status);
    if (o.start) sh.getRange(i + 1, 11).setValue(o.start);
    if (o.note !== undefined && o.note !== '') sh.getRange(i + 1, 12).setValue(o.note);
    return;
  }
  throw new Error('ไม่พบรายการ');
}
function wallState_() {
  const items = wallRows_().map(w => Object.assign({}, w, { time: w.time ? new Date(w.time).getTime() : 0 }));
  const refs = {};
  items.forEach(w => { if (w.slipRef) refs[w.slipRef] = (refs[w.slipRef] || 0) + 1; });
  items.forEach(w => { w.dupSlip = !!(w.slipRef && refs[w.slipRef] > 1); });
  const bgs = sheet_(SH_BG, BG_HEAD).getDataRange().getValues().slice(1).filter(r => r[0]).map(r => ({ fileId: String(r[0]), name: String(r[2] || '') }));
  return { ok: true, open: wallOpen_(), items, bgs, bgSecs: Number(props_().getProperty('BG_SECS')) || 8, plans: WALL_PLANS };
}
function wallSubmit_(p) {
  if (!wallOpen_()) throw new Error('ขณะนี้ปิดรับรูปขึ้นจอ');
  const name = String(p.name || '').trim().slice(0, 40), text = String(p.text || '').trim().slice(0, 100);
  const secs = Number(p.secs), amount = WALL_PLANS[secs];
  if (!name) throw new Error('กรุณากรอกชื่อผู้ส่ง');
  if (!amount) throw new Error('เลือกเวลาขึ้นจอ');
  const slipRef = String(p.slipRef || '').slice(0, 300);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (slipRef && wallRows_().some(w => w.slipRef === slipRef && w.status !== W_NO)) throw new Error('สลิปนี้ถูกใช้ส่งรูปไปแล้ว');
    const id = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
    const photo = saveImg_(p.photo, 'photo-' + id, true);
    const slip = saveImg_(p.slip, 'slip-' + id, false);
    sheet_(SH_WALL, WALL_HEAD).appendRow([id, new Date(), name, text, secs, amount, photo, slip, slipRef, W_WAIT, '', '']);
    return { ok: true, id };
  } finally { lock.releaseLock(); }
}

// ---------- helpers ----------
function stateObj_() {
  const attendees = rows_(SH_ATT).map(r => ({ id: r.id, number: r.number, name: r.name, group: r.group, onSite: r.onSite, dist: r.dist, created: r.created }));
  const prizes = sheet_(SH_PRZ, PRZ_HEAD).getDataRange().getValues().slice(1)
    .filter(r => String(r[1]).trim()).map(r => ({ order: Number(r[0]) || 0, name: String(r[1]), qty: Number(r[2]) || 1, sponsor: String(r[3] || '') }));
  const winners = sheet_(SH_WIN, WIN_HEAD).getDataRange().getValues().slice(1)
    .filter(r => r[2] !== '').map(r => ({ time: r[0], prize: String(r[1]), number: String(r[2]).replace(/^'/, '').padStart(4, '0'), name: String(r[3]), id: String(r[4]), skipped: r[5] === SKIP, pending: r[5] === PENDING, claimed: r[6] ? new Date(r[6]).getTime() : 0 }));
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
  sheet_(SH_ATT, ATT_HEAD); sheet_(SH_PRZ, PRZ_HEAD); sheet_(SH_WIN, WIN_HEAD); sheet_(SH_WALL, WALL_HEAD); sheet_(SH_BG, BG_HEAD); sheet_(SH_CAND, CAND_HEAD); sheet_(SH_VOTE, VOTE_HEAD);
  const w = sheet_(SH_WIN, WIN_HEAD); if (w.getRange(1, 7).getValue() === '') w.getRange(1, 7).setValue(WIN_HEAD[6]).setFontWeight('bold');
  folder_(); // ขอสิทธิ์ Google Drive และสร้างโฟลเดอร์เก็บรูป
  if (!props_().getProperty('ADMIN_PIN')) props_().setProperty('ADMIN_PIN', String(Math.floor(100000 + Math.random() * 900000)));
  Logger.log('ADMIN_PIN = ' + props_().getProperty('ADMIN_PIN'));
}
