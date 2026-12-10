/* global __BUILD_ID__ */
import { branchCodes } from '../utils/branchAlias';

// ---------------------------------------------------------------------------
// ทุก action ส่งไปที่ /api/schedule -> office-server -> SQL Server (เครื่อง 203.154.185.48)
//
// เดิมหน้าเว็บคุยกับ Google Apps Script (อ่าน/เขียนชีท) แล้วย้ายมา SQL ทีละกลุ่มผ่านลิสต์ SQL_ACTIONS
// ตอนนี้ย้ายครบทุก action แล้ว รวมถึงล็อกอิน — ไม่มีทางถอยไปชีทอีก ลิสต์นั้นจึงเลิกใช้
// ผู้ใช้สาขาสร้าง/กำหนดสาขา/ตั้งรหัสที่เว็บ office เมนู HR > login สาขา (ตาราง hr_user)
// ---------------------------------------------------------------------------
const SQL_ENDPOINT = '/api/schedule';

/* ───────────── จับเครื่องที่ยังถือไฟล์ชุดเก่าค้างอยู่ ─────────────
   เส้นทางของแต่ละ action ถูก "ฝังอยู่ในไฟล์ JavaScript ที่เบราว์เซอร์โหลดไป" ไม่ใช่ค่าที่ถามเซิร์ฟเวอร์
   ตอนใช้งาน สมัยที่ยังย้ายไม่ครบ เครื่องที่แคชไฟล์ชุดเก่าไว้ (หรือเปิดจาก bookmark ของ deployment เก่า)
   จึงยังยิงไป Apps Script แล้วอ่าน-เขียนชีทต่อไปได้เงียบ ๆ
   เคสจริง: สาขา CRM นับสต๊อกวันที่ 20/09/2026 ลงชีท ส่วนแอดมินดู SQL เห็นแค่ 17/09 ไม่มีอะไรฟ้อง

   /api/schedule ตอบ header x-app-build = รุ่นที่ deploy อยู่จริง เทียบกับรุ่นที่ฝังมากับไฟล์นี้
   ต่างกันเมื่อไหร่ = ไฟล์ชุดนี้เก่าแล้ว ต้องบอกผู้ใช้ให้โหลดใหม่ ไม่ปล่อยให้ทำงานต่อแบบไม่รู้ตัว */
const BUILD_ID = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';
let staleBuild = false;

/** ไฟล์ที่เบราว์เซอร์ถืออยู่เก่ากว่าที่ deploy อยู่จริงหรือยัง */
export const isStaleBuild = () => staleBuild;

function checkBuild(response) {
  // 'dev' = รันในเครื่องนักพัฒนา (ยังไม่มีรหัสรุ่นจริง) ไม่ต้องเทียบ
  if (staleBuild || BUILD_ID === 'dev') return;
  let served;
  try {
    served = response.headers.get('x-app-build') || '';
  } catch {
    return;   // บางเบราว์เซอร์/โหมดอ่าน header ไม่ได้ ไม่ใช่เรื่องที่ต้องทำให้คำขอล้ม
  }
  if (!served || served === 'dev' || served === BUILD_ID) return;
  staleBuild = true;
  console.warn(`หน้าเว็บนี้เป็นไฟล์รุ่น ${BUILD_ID.slice(0, 7)} แต่เซิร์ฟเวอร์ให้บริการรุ่น ${served.slice(0, 7)} แล้ว`);
  try {
    window.dispatchEvent(new CustomEvent('app-stale-build', { detail: { loaded: BUILD_ID, served } }));
  } catch {
    // ไม่มี window (เทส/SSR) — แค่ตั้งธงไว้ก็พอ
  }
}

// ---------------------------------------------------------------------------
// รายชื่อพนักงาน: SQL (hr_employee) เป็นตัวหลัก
//
// เดิม Google Sheet เป็นตัวหลักแล้ว SQL คัดลอกตาม (อ่านชีทเบื้องหลังแล้วซิงก์เข้า SQL ทุกครั้งที่เปิดหน้า)
// ตอนนี้ เพิ่มพนักงาน / แจ้งลาออก / LOGA / รูป เขียน SQL ตรง (office-server/employee-hr.js)
// จึงเลิกอ่านชีทและเลิกคัดลอก — ชีทที่ไม่มีใครอัปเดตแล้วจะไปเขียนทับข้อมูลใหม่ใน SQL
// ---------------------------------------------------------------------------

const BKK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
});

/**
 * วันที่จากชีท -> 'YYYY-MM-DD' ให้อยู่รูปเดียวกับที่ SQL ส่งมา
 *
 * Apps Script ส่งวันที่มาเป็น ISO เต็ม ซึ่งเป็นเที่ยงคืนเวลาไทย = 17:00 UTC ของ "วันก่อนหน้า"
 * ตัด 10 ตัวแรกตรงๆ วันเริ่มงานจะถอยหลังไป 1 วันทุกคน จึงต้องแปลงตามเวลาไทย
 * อ่านไม่ออกก็คืนค่าเดิม (ชีทเก่าบางแถวกรอกเป็นข้อความ) ไม่ทิ้งข้อมูลของผู้ใช้
 */
const normalizeDate = (v) => {
  if (!v) return '';
  const t = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? t : BKK_DATE.format(d);
};

/**
 * ลิงก์รูปพนักงาน — รูปที่อัปหลังย้ายมา SQL เก็บบนเครื่องออฟฟิศเป็น 'file:photos/xxx.jpg'
 * เปิดผ่าน /api/schedule?file=... (Vercel ส่งต่อไป office-server) ส่วนรูปเก่าบน Google Drive เป็นลิงก์ตรงตามเดิม
 */
const photoHref = (v) => {
  const s = String(v ?? '').trim();
  return s.startsWith('file:') ? `${SQL_ENDPOINT}?file=${encodeURIComponent(s.slice(5))}` : s;
};

/**
 * ลิงก์เต็ม (มีโดเมน) ของไฟล์ที่ office-server คืนมาเป็น 'file:...'
 * ใช้กับค่าที่จะถูกบันทึกแล้วเปิดจากเว็บอื่น เช่น รูปหลักฐานรับของที่แอปคลังเปิดดู
 * ลิงก์แบบ /api/... เฉยๆ จะไปเปิดบนโดเมนของแอปคลังแล้วหาไฟล์ไม่เจอ
 */
export const fileHref = (v) => {
  const href = photoHref(v);
  if (!href.startsWith('/')) return href;
  try {
    return new URL(href, window.location.origin).href;
  } catch {
    return href;
  }
};

/**
 * ปรับรูปข้อมูลพนักงานให้เป็นชุดเดียวกันไม่ว่ามาจากทางไหน
 *
 * ชีทสองคำสั่งเรียกฟิลด์ชื่อไม่เหมือนกัน (getEmployees ให้ fullName, getScheduleEmployees ให้ name)
 * และแต่ละทางรู้ข้อมูลคนละส่วน หน้าเว็บจึงเคยต้องจำว่า "หน้านี้ต้องอ่านฟิลด์ชื่อไหน"
 * ตรงนี้เติมให้ครบทั้งสองชื่อและใส่ค่าว่างให้ฟิลด์ที่ทางนั้นไม่มี หน้าเว็บจะได้ไม่ต้องรู้ที่มา
 */
const normalizeEmployee = (e) => {
  const name = String(e?.name ?? e?.fullName ?? '').trim();
  // ทุกสาขาที่คนนี้สังกัด — ชีทส่งมาเป็นข้อความช่องเดียว ('SUM, IPR') ส่วน SQL ส่งมาเป็นอาเรย์แล้ว
  // คนทั่วไปได้รหัสเดียว หน้าเว็บจึงเช็ค "คนของสองร้าน" ด้วย branches.length > 1 ได้ที่เดียวจบ
  const branches = branchCodes(
    Array.isArray(e?.branches) ? e.branches.join(',') : (e?.branches ?? e?.branch)
  );
  return {
    ...e,
    hrCode: String(e?.hrCode ?? '').trim(),
    name,
    fullName: name,
    branch: e?.branch ?? '',
    branches,
    type: e?.type ?? e?.empType ?? '',
    empType: e?.empType ?? e?.type ?? '',
    position: e?.position ?? '',
    status: e?.status ?? '',
    dailyWage: e?.dailyWage ?? '',
    startDate: normalizeDate(e?.startDate),
    loga: e?.loga ?? '',
    newCode: e?.newCode ?? '',
    photoUrl: photoHref(e?.photoUrl),
  };
};

/**
 * ดึงรายชื่อพนักงานของสาขา — ทุกหน้าใช้ตัวนี้ตัวเดียว (อ่าน SQL อย่างเดียว)
 *
 * @param {string} branch
 * @param {object} [options]
 * @param {boolean} [options.includeResigned] เอาคนที่ลาออกแล้วมาด้วย (หน้ารายชื่อพนักงาน)
 * fresh / onRefresh ยังรับไว้ให้หน้าที่ส่งมาไม่พัง แต่ไม่มีผลแล้ว — ไม่มีชีทให้เช็คของใหม่อีก
 */
export const fetchEmployees = async (branch, { includeResigned = false } = {}) => {
  const b = String(branch || '').trim();
  if (!b) return { status: 'success', data: [] };
  const res = await apiCall('getEmployees', { branch: b, includeResigned });
  if (res?.status !== 'success') return res;
  return { status: 'success', data: (Array.isArray(res.data) ? res.data : []).map(normalizeEmployee) };
};


/** ชื่อเดิมของ fetchEmployees() — หน้าลงตารางงานกับหน้านับสต๊อกยังเรียกชื่อนี้อยู่ */
export const fetchScheduleEmployees = (branch, options) => fetchEmployees(branch, options);

/**
 * เข้าสู่ระบบ — ตรวจกับตาราง hr_user ใน SQL (office-server/schedule.js login())
 *
 * ไม่มีทางถอยไปชีท User แล้ว: บัญชีสาขาจัดการที่เว็บ office เมนู HR > login สาขา
 * office-server ล่ม = ล็อกอินไม่ได้ ซึ่งก็ไม่ต่างจากเดิม เพราะทุกหน้าหลังล็อกอินวิ่งไป office-server หมดแล้ว
 * ลองซ้ำให้ 1 รอบเผื่อเน็ตสะดุด (login เขียน last_login_at แต่ยิงซ้ำไม่เสียหาย)
 */
export const loginUser = (username, password) =>
  apiCall('login', { username, password }, { retries: 1 });

// ---------------------------------------------------------------------------
// ผู้ใช้ที่ล็อกอินไว้ตั้งแต่แรก — ฝั่ง SQL ไม่มีการล็อกอินซ้อนอีกชั้น
// login ทำครั้งเดียวที่หน้าเข้าสู่ระบบ (loginUser() ด้านล่าง) แล้วเก็บ user ไว้ที่
// localStorage 'hr_user' (ดู src/contexts/AuthContext.jsx) ทุกคำสั่งที่วิ่งไป SQL
// จะแนบ user คนนี้ไปด้วยอัตโนมัติ เพื่อใช้เป็น "คนที่กดบันทึก" และใช้จำกัดสาขาฝั่งเซิร์ฟเวอร์
// หน้าเว็บจึงไม่ต้องส่งเอง
// ---------------------------------------------------------------------------
const sessionUser = () => {
  try {
    const raw = localStorage.getItem('hr_user');
    if (!raw) return null;
    const u = JSON.parse(raw);
    if (!u || !u.username) return null;
    return { username: String(u.username), branch: String(u.branch || ''), name: String(u.name || '') };
  } catch {
    return null; // localStorage อ่านไม่ได้/ข้อมูลเสีย — ปล่อยให้เซิร์ฟเวอร์ปฏิเสธเอง
  }
};

// ---------------------------------------------------------------------------
// ทำไมถึงชอบขึ้น "ติดต่อเซิร์ฟเวอร์ไม่ได้"
// 1) Google Apps Script จำกัดจำนวน execution ที่วิ่งพร้อมกันต่อบัญชี ถ้าหลายสาขายิงพร้อมกัน
//    (หน้าเดียวยิง 2-5 request รวด) จะโดนคิว/โดนปฏิเสธ แล้วตอบกลับเป็น "หน้า HTML" ไม่ใช่ JSON
//    -> response.json() พัง -> เด้ง error ทั้งที่เน็ตปกติ
// 2) GAS ต้องเปิดสเปรดชีตทั้งไฟล์ทุกครั้ง บางครั้งช้าเกิน 30-60 วิ ถ้าไม่มี timeout จะค้างยาว
// 3) เน็ตสาขา/มือถือหลุดชั่ววินาที = fetch เด้งทันทีโดยไม่ลองใหม่
// ตัวช่วยด้านล่างจึงมี: timeout, ลองใหม่อัตโนมัติ (เฉพาะคำสั่งอ่าน), จำกัดจำนวนที่ยิงพร้อมกัน
// และแยกให้ชัดว่า "ต่อเซิร์ฟเวอร์ไม่ได้" กับ "เซิร์ฟเวอร์ตอบว่าทำไม่ได้" คนละเรื่องกัน
// ---------------------------------------------------------------------------

const TIMEOUT_MS = 30000;      // GAS เปิดสเปรดชีตใหญ่ๆ ช้าได้ แต่ไม่ควรค้างเกินนี้ต่อหนึ่งครั้ง
const DEADLINE_MS = 70000;     // เวลารวมทั้งหมดรวมการลองใหม่ — เกินนี้ยอมแพ้ ไม่ปล่อยให้ผู้ใช้รอลอยๆ
const MIN_ATTEMPT_MS = 8000;   // เหลือเวลาน้อยกว่านี้ก็ไม่ต้องลองใหม่แล้ว ยิงไปก็ไม่ทันอยู่ดี
const MAX_CONCURRENT = 3;      // ยิงพร้อมกันเกินนี้ GAS จะเริ่มปฏิเสธ
const RETRY_DELAYS = [800, 2500, 5000]; // ms — หน่วงเพิ่มขึ้นเรื่อยๆ กันซ้ำเติมตอนเซิร์ฟเวอร์แน่น

// คำสั่งที่เป็นการ "อ่าน" อย่างเดียว ลองใหม่ได้โดยไม่เกิดข้อมูลซ้ำ
// (คำสั่งบันทึก/ส่งใบเบิก จะไม่ลองใหม่ เพราะ request อาจถึงเซิร์ฟเวอร์แล้วแต่ตอบกลับไม่ทัน)
const READ_ONLY_ACTION = /^(get|list|load|fetch|search|check|login)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class ApiError extends Error {
  // kind: 'network' = ติดต่อ/อ่านคำตอบไม่ได้ (ลองใหม่ได้), 'server' = เซิร์ฟเวอร์ตอบว่าทำไม่สำเร็จ
  // code = รหัสที่เซิร์ฟเวอร์ส่งมา (เช่น 'SCHEDULE_LOCKED') · status = HTTP status · body = คำตอบทั้งก้อน
  constructor(message, kind, cause, extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.cause = cause;
    this.code = extra.code || '';
    this.status = extra.status || 0;
    this.body = extra.body || null;
  }
}

// ข้อความ error ที่เอาไปโชว์ผู้ใช้ได้เลย — ใช้แทนการ hardcode "เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ"
// ซึ่งเดิมกลบข้อความจริงจากเซิร์ฟเวอร์จนหาสาเหตุไม่เจอ
/** เซิร์ฟเวอร์ปฏิเสธเพราะวันนั้นออฟฟิศล็อกตารางงานไว้แล้ว (HTTP 423) — ลองส่งซ้ำก็ไม่ผ่าน */
export const isScheduleLocked = (err) => err?.code === 'SCHEDULE_LOCKED' || err?.status === 423;

export const errMessage = (err, fallback = 'เกิดข้อผิดพลาด กรุณาลองใหม่อีกครั้ง') => {
  if (!err) return fallback;
  if (err.name === 'AbortError') return 'ยกเลิกการเชื่อมต่อแล้ว';
  return err.message || fallback;
};

// --- ตัวจำกัดจำนวน request ที่วิ่งพร้อมกัน ---
let active = 0;
const waiting = [];
const pump = () => {
  while (active < MAX_CONCURRENT && waiting.length) {
    active++;
    waiting.shift()();
  }
};
const acquire = () => new Promise((resolve) => { waiting.push(resolve); pump(); });
const release = () => { active--; pump(); };

const requestOnce = async (action, payload, timeoutMs) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(SQL_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // _user = คนที่ล็อกอินไว้ตั้งแต่แรก แนบไปให้ฝั่ง SQL เอง จะได้ไม่ต้องล็อกอินซ้อนอีกชั้น
      body: JSON.stringify({ action, ...payload, _user: sessionUser() }),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new ApiError('เซิร์ฟเวอร์ตอบกลับช้าเกินไป (หมดเวลารอ) กรุณาลองใหม่อีกครั้ง', 'network', err);
    }
    throw new ApiError('ติดต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบสัญญาณอินเทอร์เน็ตแล้วลองใหม่', 'network', err);
  } finally {
    clearTimeout(timer);
  }

  checkBuild(response);

  // อ่านเป็น text ก่อน เพราะเวลา proxy/เซิร์ฟเวอร์ล่ม มันตอบเป็นหน้า HTML ไม่ใช่ JSON
  let text;
  try {
    text = await response.text();
  } catch (err) {
    throw new ApiError('อ่านข้อมูลจากเซิร์ฟเวอร์ไม่สำเร็จ (การเชื่อมต่อหลุดกลางคัน)', 'network', err);
  }

  let result;
  try {
    result = JSON.parse(text);
  } catch {
    result = null;
  }

  if (!result || typeof result !== 'object') {
    if (response.status === 429 || /too many|quota|exceeded|overloaded/i.test(text)) {
      throw new ApiError('มีการเรียกใช้งานพร้อมกันมากเกินไป ระบบจะลองใหม่ให้อัตโนมัติ', 'network');
    }
    throw new ApiError(`เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง (HTTP ${response.status}) — office-server อาจล่มหรือกำลังรีสตาร์ต`, 'network');
  }

  if (!response.ok) {
    throw new ApiError(
      result.message || `เซิร์ฟเวอร์ตอบกลับผิดพลาด (HTTP ${response.status})`,
      response.status >= 500 ? 'network' : 'server',
      undefined,
      { code: result.code, status: response.status, body: result },
    );
  }

  if (result.status !== 'success') {
    throw new ApiError(result.message || 'เกิดข้อผิดพลาดจากเซิร์ฟเวอร์', 'server');
  }

  return result;
};

/**
 * เรียก office-server ผ่าน /api/schedule
 * @param {string} action ชื่อคำสั่ง
 * @param {object} payload ข้อมูลที่ส่งไปด้วย
 * @param {{ retries?: number, timeoutMs?: number }} [options]
 *        retries — จำนวนครั้งที่ลองใหม่ (ค่าเริ่มต้น: คำสั่งอ่าน = 3, คำสั่งบันทึก = 0)
 */
export const apiCall = async (action, payload, options = {}) => {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const retries = options.retries ?? (READ_ONLY_ACTION.test(action) ? RETRY_DELAYS.length : 0);

  await acquire();
  const deadline = Date.now() + (options.deadlineMs ?? DEADLINE_MS);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        // ตัด timeout ของรอบนี้ไม่ให้ล้ำ deadline รวม — เดิมทุกรอบใช้ 30 วิเต็มโดยไม่สนเวลาที่ใช้ไปแล้ว
        // ทำให้ 3 รอบรวมกันเป็น ~93 วิ ทั้งที่ตั้ง deadline ไว้ 70 วิ (ผู้ใช้นั่งรอค้างเกินจริงเกือบครึ่งนาที)
        const remaining = deadline - Date.now();
        const result = await requestOnce(action, payload, Math.min(timeoutMs, remaining));
        return result;
      } catch (err) {
        // เซิร์ฟเวอร์ตอบมาแล้วว่าทำไม่ได้ (เช่น รหัสผ่านผิด, ไม่พบข้อมูล) — ลองใหม่ก็ได้ผลเดิม
        const delay = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)];
        // เผื่อเวลาให้รอบใหม่ได้ยิงจริงอย่างน้อย MIN_ATTEMPT_MS ไม่งั้นเป็นการยิงซ้ำใส่ GAS ที่แน่นอยู่แล้วฟรีๆ
        // (การ abort ฝั่งเบราว์เซอร์ไม่ได้หยุด GAS ที่กำลังรัน ยิงซ้ำ = งานค้างซ้อนกันในบัญชีเดียว)
        if (err.kind === 'server' || attempt >= retries || Date.now() + delay + MIN_ATTEMPT_MS >= deadline) {
          console.error(`API Error [${action}]`, err);
          throw err;
        }
        await sleep(delay);
      }
    }
  } finally {
    release();
  }
};
