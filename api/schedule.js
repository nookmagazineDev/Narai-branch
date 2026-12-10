// ตารางงาน (ลงตารางสัปดาห์ / ประวัติ / อนุมัติ OT) — ตัวส่งต่อไปยัง office-server ที่ออฟฟิศ
//
// ไฟล์นี้ "ไม่ต่อฐานข้อมูลเอง" อีกต่อไป เพราะไฟร์วอลล์ของออฟฟิศเปิดพอร์ต 1433 ให้เฉพาะ IP ในไทย
// แต่ฟังก์ชันบน Vercel วิ่งมาจากต่างประเทศ จึงต่อไม่ติดและกดบันทึกตารางไม่ได้มาตลอด
// (ดูที่มาใน src/utils/scheduleDrafts.js ที่ทำระบบเก็บร่างไว้กันข้อมูลหายระหว่างรอแก้เรื่องนี้)
//
// เส้นทางใหม่เดินอ้อมผ่านทางที่เปิดอยู่แล้วและใช้งานได้ทุกวัน (หน้ายอดขาย/สต๊อกใช้ทางนี้อยู่)
//
//   เบราว์เซอร์ -> /api/schedule (ไฟล์นี้) -> office-server :8787/schedule -> SQL Server (localhost)
//
// ตรรกะ SQL ทั้งหมดย้ายไปอยู่ที่ office-server/schedule.js แล้ว ที่นี่เหลือแค่ส่ง body ต่อ
// และส่งคำตอบกลับตามเดิมทุกตัวอักษร หน้าเว็บจึงไม่ต้องแก้อะไรเลย (ดู SQL_ACTIONS ใน src/services/api.js)

import { USAGE_API_BASE, fetchUpstream, applyCors, replyUpstreamError } from '../lib/upstream.js';

/* action ที่แค่อ่าน — ยิงซ้ำได้ปลอดภัยเมื่อ office-server ตอบ 5xx หรือเน็ตสะดุด
   ที่เหลือคือคำสั่งเขียน ห้ามลองใหม่ให้อัตโนมัติ เพราะคำสั่งอาจถึงปลายทางแล้วแต่คำตอบหายกลางทาง
   (ตัวตารางเขียนทับตามคีย์อยู่แล้ว แต่ hr_timesheet_log เป็นแบบต่อท้าย จะได้ประวัติซ้ำ)
   login ไม่อยู่ในลิสต์นี้ทั้งที่เป็นการตรวจรหัส เพราะมันเขียน hr_user ด้วยตอนย้ายคนเข้ามาจากชีท */
const READ_ONLY = new Set([
  'ping',
  'getBranches',
  'getBranchList',
  'getScheduleEmployees',
  'getEmployees',
  'getBranchStats',
  'getDailySales',
  'getHistoryData',
  // ล็อกตารางงานรายสาขา (ดู office-server/schedule-lock.js)
  'getScheduleLocks',
  // หน้านับสต๊อก (ยังไม่เปิดใช้จากหน้าเว็บ — ดู docs/stock-sql-migration.md)
  'getStockItems',
  'stockPulse',
  'getStockTotal',
  'getItemPrices',
  'getItemRegistry',
  'stockStatus',
  'getAvgPerHead',
  'getBranchPercent',
  'getClosingItems',
  'getMonthEndClosing',
  'getMonthEndRows',
  'getSupCost',
  'getSupCostRows',
  'getStockCountRows',
  // ยูนิฟอร์มพนักงาน (ดู office-server/uniform.js)
  'getUniformItems',
  'getUniformSummary',
  'getEmployeeUniform',
  // หน้าสแกนเข้า-ออก: เวลาที่แก้ไขแทนเวลาสแกน (ดู office-server/attendance.js)
  'getScanFixes',
  // พนักงาน (ดู office-server/employee-hr.js)
  'getNextHrCode',
  'getEmployeeProfiles',
  'getEmployeeMovements',
  'getBranchTransfers',
  // หน้ารายชื่อพนักงาน: สัญชาติ + เอกสารพนักงานต่างชาติ (ดู office-server/employee-doc.js)
  'getEmployeeDocs',
  // งานสโตร์/โกดัง เรียกจากแอป storefct (ดู office-server/storework.js)
  'getGoodsToReceive',
  'getStoreReceivingStatus',
  'getStoreFetchedLog',
  'getStoreCancelledDocs',
  'getStoreFulfillmentDetail',
  'getStoreReceivingDetail',
  'getStorePendingEditApprovals',
  // เมนูครัวกลาง เรียกจากแอป storefct (ดู office-server/kitchen.js)
  'getKitchenItems',
  'getKitchenRecipes',
  'getKitchenRecipe',
  'getProductionPlans',
  'getProductionOrders',
  'getBranchDemand',
  'getOrderMaterials',
  'getMaterialIssues',
  'getKitchenBalance',
  'getKitchenCountHistory',
  'getKitchenStockCard',
  'getProductionReport',
  'getProductionRunHistory',
  'getLeftoverLinks',
  'getMenuLeftovers',
]);

/** host ของ office-server ที่ deployment นี้ชี้ไป — ค่าเสียรูปก็ต้องไม่ทำให้คำขอล้ม */
const upstreamHost = () => {
  try {
    return new URL(USAGE_API_BASE).host;
  } catch {
    return 'invalid';
  }
};

async function sendEmployeePhoto(req, res) {
  const path = String(req.query.file || '');
  if (!/^(photos|receive)\/[^/\\]+$/.test(path) || path.includes('..')) {
    return res.status(400).json({ status: 'error', message: 'path ไม่ถูกต้อง' });
  }
  const headers = {};
  if (process.env.USAGE_API_TOKEN) headers['x-api-token'] = process.env.USAGE_API_TOKEN;
  try {
    const r = await fetchUpstream(`${USAGE_API_BASE}/employee-files?path=${encodeURIComponent(path)}`, {
      timeoutMs: 15000, retries: 1, headers,
    });
    if (!r.ok) return res.status(r.status).json({ status: 'error', message: 'ไม่พบรูป' });
    res.setHeader('Content-Type', r.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    return res.status(200).send(Buffer.from(await r.arrayBuffer()));
  } catch (error) {
    return replyUpstreamError(res, error, 'schedule:employee-photo');
  }
}

export default async function handler(req, res) {
  if (applyCors(req, res)) return;
  // รุ่นที่ deploy อยู่ตอนนี้ — หน้าเว็บเอาไปเทียบกับรหัสรุ่นที่ฝังมากับไฟล์ของตัวเอง
  // ต่างกันเมื่อไหร่แปลว่าเบราว์เซอร์ถือไฟล์ชุดเก่าค้างอยู่ (ดู src/services/api.js)
  // ใส่เป็น header ของ endpoint ที่หน้าเว็บเรียกอยู่แล้ว จะได้ไม่ต้องเพิ่มไฟล์ใน api/
  // (Vercel Hobby จำกัด serverless function ไว้ 12 ตัว ตอนนี้เต็มพอดี)
  res.setHeader('x-app-build', process.env.VERCEL_GIT_COMMIT_SHA || 'dev');
  // ปลายทางที่ไฟล์นี้ส่งต่อไปจริง ๆ ของ deployment ที่กำลังให้บริการอยู่
  //
  // env USAGE_API_BASE ถูกอ่านตอน deploy การแก้ค่าในหน้า Settings จึงยังไม่มีผลจนกว่าจะ Redeploy
  // และถ้าตั้งค่าไว้เฉพาะ Preview ตัว Production ก็ยังใช้ค่าเดิมต่อไปเงียบ ๆ — อาการที่ได้คือ
  // หน้าเว็บรุ่นใหม่ยิงไป office-server เครื่องเก่า แล้วขึ้นว่า "ไม่รู้จักคำสั่ง ..." ทั้งที่แก้ env ไปแล้ว
  // บอกเป็น header ไว้ตรงนี้ จะได้ตอบได้จากภายนอกโดยไม่ต้องเปิดหน้า Settings
  // เอาเฉพาะ host ไม่ใส่ path/token
  res.setHeader('x-upstream', upstreamHost());
  // รูปที่เก็บบนเครื่องออฟฟิศ: GET /api/schedule?file=photos/xxx.jpg (ดู office-server/employee-hr.js)
  // เปิดให้เฉพาะโฟลเดอร์ photos (รูปพนักงาน) กับ receive (รูปหลักฐานหน้ารับสินค้า — แอปคลังเปิดลิงก์นี้ด้วย)
  // ไฟล์แนบเอกสาร (attachments) เป็นข้อมูลส่วนตัว ดูได้ที่เว็บออฟฟิศเท่านั้น
  // อยู่ในไฟล์นี้แทนไฟล์ใหม่เพราะ Vercel Hobby จำกัด serverless function ไว้ 12 ตัว (เต็มแล้ว)
  if (req.method === 'GET' && req.query?.file) return sendEmployeePhoto(req, res);
  if (req.method !== 'POST') {
    return res.status(405).json({ status: 'error', message: 'รองรับเฉพาะ POST' });
  }

  // body อาจมาเป็นข้อความล้วนถ้า Content-Type ไม่ใช่ application/json
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ status: 'error', message: 'รูปแบบข้อมูลที่ส่งมาไม่ถูกต้อง' });
    }
  }
  body = body || {};
  const action = String(body.action || '').trim();

  // ฝั่งหน้าเว็บรอสูงสุด 30 วิต่อหนึ่งครั้ง (TIMEOUT_MS ใน src/services/api.js)
  // ตรงนี้จึงต้องยอมแพ้ก่อนหน้านั้น ไม่งั้นผู้ใช้เห็นแค่ error เน็ตกลางๆ ไม่เห็นสาเหตุจริง
  // login ต้องเผื่อเวลาให้ยาวเป็นพิเศษ: ถ้าคนนั้นยังไม่มีใน hr_user (ล็อกอินครั้งแรกหลังย้าย)
  // office-server จะไปถามชีทเดิมให้ก่อนแล้วค่อยคัดลอกเข้า SQL ซึ่งช้าตามจังหวะของ Apps Script
  // และไม่ลองใหม่ให้ เพราะรอบที่ผ่านอาจเขียนผู้ใช้ลงตารางไปแล้ว
  const opts = action === 'login'
    ? { timeoutMs: 25000, retries: 0 }
    : READ_ONLY.has(action)
      ? { timeoutMs: 12000, retries: 1, deadlineMs: 26000 }
      : { timeoutMs: 25000, retries: 0 };

  const headers = { 'Content-Type': 'application/json' };
  if (process.env.USAGE_API_TOKEN) headers['x-api-token'] = process.env.USAGE_API_TOKEN;

  try {
    const r = await fetchUpstream(`${USAGE_API_BASE}/schedule`, {
      ...opts,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    // ส่งต่อคำตอบของ office-server ทั้งรหัสสถานะและเนื้อความ
    // (401 เซสชันหมดอายุ / 403 ไม่มีสิทธิ์สาขา / 400 ข้อมูลไม่ครบ / 503 ยังไม่ได้ตั้งค่า .env)
    // ฝั่งเว็บจะได้เห็นข้อความจริงเหมือนตอนที่ยังต่อฐานข้อมูลตรงๆ
    const payload = await r.json().catch(() => null);
    if (!payload) {
      return res.status(502).json({
        status: 'error',
        message: `เซิร์ฟเวอร์ที่ออฟฟิศตอบกลับมาไม่ใช่ JSON (HTTP ${r.status})`,
      });
    }
    return res.status(r.status).json(payload);
  } catch (error) {
    return replyUpstreamError(res, error, `schedule:${action}`);
  }
}
