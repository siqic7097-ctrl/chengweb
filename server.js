'use strict';
/* 快印小店 - 商家小工具样板独立版
 * 零外部依赖，只用 Node 内置模块。Node >= 18。
 * 环境变量: PORT (默认3000, 可设80), ADMIN_PASSWORD (商家后台密码), DATA_FILE, UPLOAD_DIR
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '3000', 10);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'kuaiyin2026';
const ROOT = __dirname;
let DATA_FILE = process.env.DATA_FILE || ((process.env.VERCEL||process.env.NETLIFY||process.env.AWS_LAMBDA_FUNCTION_NAME) ? '/tmp/data.json' : path.join(ROOT, 'data.json'));
let UPLOAD_DIR = process.env.UPLOAD_DIR || ((process.env.VERCEL||process.env.NETLIFY||process.env.AWS_LAMBDA_FUNCTION_NAME) ? '/tmp/uploads' : path.join(ROOT, 'uploads'));
const MAX_FILE = 20 * 1024 * 1024;
const ALLOWED_EXT = ['.pdf','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.jpg','.jpeg','.png','.gif','.webp','.bmp','.zip','.rar','.7z'];

const OPTIONS = {
  sizes:  [ {id:'a5',label:'A5',mult:0.7}, {id:'a4',label:'A4',mult:1}, {id:'a3',label:'A3',mult:1.8}, {id:'custom',label:'自己填尺寸',mult:1} ],
  colors: [ {id:'color',label:'彩色',mult:1}, {id:'bw',label:'黑白',mult:0.6} ],
  papers: [ {id:'标准纸',label:'标准纸',mult:1}, {id:'加厚纸',label:'加厚纸',mult:1.3}, {id:'特种纸',label:'特种纸',mult:1.8} ],
  sides:  [ {id:'single',label:'单面',mult:1}, {id:'double',label:'双面',mult:1.6} ],
  crafts: [ {id:'覆膜',label:'覆膜',add:0.20}, {id:'烫金',label:'烫金',add:1.50}, {id:'圆角',label:'圆角',add:0.10}, {id:'打孔',label:'打孔',add:0.05} ],
  // 批量折扣: 总量达到门槛的折扣率（满5000八折/满1000八五折/满500九折/满100九五折）
  discounts: [ {min:5000,rate:0.2}, {min:1000,rate:0.15}, {min:500,rate:0.1}, {min:100,rate:0.05} ],
  rushRate: 0.3,
  deliveryFee: 12
};
const STATUSES = ['待处理','待报价','已报价','制作中','已完成','已取件','已取消'];

function seed() {
  const now = new Date().toISOString();
  return {
    shopName: '快印小店',
    products: [
      {id:'mingpian', name:'名片',           desc:'90×54mm 常用尺寸',     price:0.30, unit:'张'},
      {id:'chuandan', name:'传单/宣传单',     desc:'A4/A5 宣传单页',        price:0.80, unit:'张'},
      {id:'haibao',   name:'海报',           desc:'写真喷绘大幅面',        price:15,   unit:'张'},
      {id:'buganjiao',name:'不干胶贴纸',      desc:'标签 / 封口贴',         price:0.60, unit:'张'},
      {id:'huace',    name:'画册',           desc:'骑马钉 / 胶装',         price:28,   unit:'本'},
      {id:'wenjian',  name:'文件打印装订',    desc:'标书 / 论文 / 资料',    price:0.50, unit:'页'},
      {id:'other',    name:'其他',           desc:'自己写，商家确认报价',  price:0,    unit:'份', custom:true}
    ],
    stock: [
      {id:'s1', name:'标准纸', quantity:1000, unit:'张'},
      {id:'s2', name:'加厚纸', quantity:500,  unit:'张'},
      {id:'s3', name:'特种纸', quantity:100,  unit:'张'}
    ],
    paymentQr: null,
    orders: [
      {id:'sample1', orderNo:'KP-SAMPLE-1', isSample:true, createdAt:now, name:'示例顾客', phone:'13800000000',
       productId:'mingpian', productName:'名片', customDesc:'', mode:'sheet', quantity:500, pages:1, totalUnits:500,
       size:'a4', customSize:'', color:'color', paper:'标准纸', sides:'single', crafts:[],
       rush:false, delivery:false, pickupTime:'', file:null, total:135, quotedPrice:null, paid:false, paidAt:null,
       status:'待处理', stockDeducted:false, note:'示例订单，可在商家后台一键清除'},
      {id:'sample2', orderNo:'KP-SAMPLE-2', isSample:true, createdAt:now, name:'示例顾客二', phone:'13900000000',
       productId:'other', productName:'其他', customDesc:'示例：KT板写真 60x90cm 一块', mode:'copy', quantity:1, pages:1, totalUnits:1,
       size:'custom', customSize:'60x90cm', color:'color', paper:'标准纸', sides:'single', crafts:[],
       rush:false, delivery:true, pickupTime:'', file:null, total:null, quotedPrice:null, paid:false, paidAt:null,
       status:'待报价', stockDeducted:false, note:'示例订单，可在商家后台一键清除'}
    ]
  };
}

let db;
function load() {
  try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { db = seed(); save(); }
  try { fs.mkdirSync(UPLOAD_DIR, {recursive:true}); } catch { UPLOAD_DIR='/tmp/uploads'; fs.mkdirSync(UPLOAD_DIR,{recursive:true}); }
}
function save() {
  try {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    if (DATA_FILE !== '/tmp/data.json') { DATA_FILE = '/tmp/data.json'; UPLOAD_DIR = '/tmp/uploads'; save(); }
  }
}
/* 旧版数据迁移：商品说明/库存改名/付款字段，保留店名、已改价格与订单 */
function normalizeDb() {
  const defaults = seed();
  if (!db || typeof db !== 'object') db = defaults;
  db.shopName = db.shopName || defaults.shopName;
  if (!('paymentQr' in db)) db.paymentQr = null;
  const oldProducts = Array.isArray(db.products) ? db.products : [];
  db.products = defaults.products.map(d => {
    const old = oldProducts.find(x => x.id === d.id);
    return old ? {...d, price: (typeof old.price === 'number' && old.price >= 0) ? old.price : d.price} : d;
  });
  const paperMap = {'普通纸':'标准纸','铜版纸':'加厚纸','哑粉纸':'加厚纸','标准纸':'标准纸','加厚纸':'加厚纸','特种纸':'特种纸'};
  const merged = [];
  for (const item of (Array.isArray(db.stock) ? db.stock : [])) {
    const name = paperMap[item.name] || item.name;
    const exist = merged.find(x => x.name === name);
    if (exist) exist.quantity += Math.max(0, parseInt(item.quantity,10)||0);
    else merged.push({...item, name, quantity: Math.max(0, parseInt(item.quantity,10)||0), unit: item.unit || '张'});
  }
  for (const d of defaults.stock) if (!merged.find(x => x.name === d.name)) merged.push(d);
  db.stock = merged;
  const sizeMap = {standard:'a4', large:'a3', small:'a5', a5:'a5', a4:'a4', a3:'a3', custom:'custom'};
  db.orders = (Array.isArray(db.orders) ? db.orders : []).map(o => ({
    ...o,
    productName: (db.products.find(x => x.id === o.productId) || {}).name || o.productName,
    size: sizeMap[o.size] || 'a4',
    customSize: o.customSize || '',
    paper: paperMap[o.paper] || o.paper || '标准纸',
    paid: !!o.paid,
    paidAt: o.paidAt || null
  }));
}
load();
normalizeDb();

const sessions = new Set();
function isAdmin(req) {
  const m = /(?:^|;\s*)session=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return !!(m && sessions.has(m[1]));
}
function send(res, code, obj, headers={}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8', ...headers});
  res.end(body);
}
function readBody(req, limit=32*1024*1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('请求过大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const t = await readBody(req);
  return t ? JSON.parse(t) : {};
}
const round2 = n => Math.round(n * 100) / 100;
const findOpt = (list, id, fallback) => list.find(o => o.id === id) || fallback;

function countPdfPages(buf) {
  // 简单解析: 数 /Type /Page (排除 /Pages)，再兜底 /Count
  const s = buf.toString('latin1');
  const m = s.match(/\/Type\s*\/Page(?![s\w])/g);
  if (m && m.length) return m.length;
  const c = /\/Count\s+(\d+)/.exec(s);
  return c ? parseInt(c[1], 10) : null;
}

/* 后端复算总价，不信任前端金额。返回明细或 {custom:true} */
function priceOrder(input, product) {
  const quantity = Math.max(1, parseInt(input.quantity, 10) || 1);
  const pages = Math.max(1, parseInt(input.pages, 10) || 1);
  const mode = input.mode === 'copy' ? 'copy' : 'sheet';
  const totalUnits = mode === 'copy' ? quantity * pages : quantity;
  if (product.custom) return {custom:true, quantity, pages, mode, totalUnits, total:null};
  const size = findOpt(OPTIONS.sizes, input.size, OPTIONS.sizes.find(x=>x.id==='a4'));
  const color = findOpt(OPTIONS.colors, input.color, OPTIONS.colors[0]);
  const paper = findOpt(OPTIONS.papers, input.paper, OPTIONS.papers[0]);
  const sides = findOpt(OPTIONS.sides, input.sides, OPTIONS.sides[0]);
  const crafts = (Array.isArray(input.crafts) ? input.crafts : [])
    .map(id => OPTIONS.crafts.find(c => c.id === id)).filter(Boolean);
  const craftAdd = crafts.reduce((a,c) => a + c.add, 0);
  const unitPrice = product.price * size.mult * color.mult * paper.mult * sides.mult + craftAdd;
  let subtotal = unitPrice * totalUnits;
  const disc = OPTIONS.discounts.find(d => totalUnits >= d.min);
  const discountRate = disc ? disc.rate : 0;
  subtotal *= (1 - discountRate);
  if (input.rush) subtotal *= (1 + OPTIONS.rushRate);
  const total = round2(subtotal + (input.delivery ? OPTIONS.deliveryFee : 0));
  return {custom:false, quantity, pages, mode, totalUnits,
    size:size.id, color:color.id, paper:paper.id, sides:sides.id,
    crafts:crafts.map(c=>c.id), unitPrice:round2(unitPrice), discountRate, total};
}

function publicState() {
  return {shopName: db.shopName, products: db.products, options: OPTIONS, statuses: STATUSES, paymentQr: db.paymentQr || null};
}
function safeOrder(o) { // 顾客查单可见字段，不泄露姓名/电话/文件
  return {orderNo:o.orderNo, createdAt:o.createdAt, productName:o.productName, customDesc:o.customDesc,
    quantity:o.quantity, pages:o.pages, mode:o.mode, totalUnits:o.totalUnits,
    size:o.size, customSize:o.customSize||'', paper:o.paper, rush:o.rush, delivery:o.delivery, pickupTime:o.pickupTime,
    total:o.total, quotedPrice:o.quotedPrice, status:o.status, paid:!!o.paid, paidAt:o.paidAt||null,
    paymentQr: db.paymentQr || null,
    payNote:'微信/支付宝扫码付，付款备注订单号 ' + o.orderNo};
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/' || p === '/index.html') {
      const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'));
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
      return res.end(html);
    }
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, publicState());

    if (p === '/api/orders' && req.method === 'POST') {
      const input = await readJson(req);
      const product = db.products.find(x => x.id === input.productId);
      if (!product) return send(res, 400, {error:'请选择打印类型'});
      const name = String(input.name||'').trim(), phone = String(input.phone||'').trim();
      if (!name || !/^1[3-9]\d{9}$/.test(phone)) return send(res, 400, {error:'请填写姓名和正确的11位手机号'});
      if (product.custom && !String(input.customDesc||'').trim()) return send(res, 400, {error:'请填写你的需求，商家会报价'});

      let fileInfo = null, pdfPages = null;
      if (input.file && input.file.dataBase64) {
        const ext = path.extname(String(input.file.name||'')).toLowerCase();
        if (!ALLOWED_EXT.includes(ext)) return send(res, 400, {error:'文件类型不支持，支持 PDF/Word/Excel/PPT/图片/压缩包'});
        const buf = Buffer.from(input.file.dataBase64, 'base64');
        if (buf.length > MAX_FILE) return send(res, 400, {error:'文件超过20MB'});
        if (ext === '.pdf') pdfPages = countPdfPages(buf);
        const stored = Date.now() + '-' + crypto.randomBytes(4).toString('hex') + ext;
        fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf);
        fileInfo = {originalName: path.basename(String(input.file.name)), storedName: stored, size: buf.length};
      }
      // PDF 页数以服务端解析为准
      if (pdfPages) input.pages = pdfPages;
      const priced = priceOrder(input, product);
      const order = {
        id: crypto.randomUUID(),
        orderNo: 'KP' + new Date().toISOString().slice(0,10).replace(/-/g,'') + '-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
        isSample:false, createdAt:new Date().toISOString(), name, phone,
        productId:product.id, productName:product.name,
        customDesc:String(input.customDesc||'').trim(),
        ...priced,
        size: priced.size || input.size || 'a4', customSize: String(input.customSize||'').trim().slice(0,60), color: priced.color || input.color || 'color',
        paper: priced.paper || input.paper || '标准纸', sides: priced.sides || input.sides || 'single',
        crafts: priced.crafts || [], rush:!!input.rush, delivery:!!input.delivery,
        pickupTime:String(input.pickupTime||''), file:fileInfo, quotedPrice:null, paid:false, paidAt:null,
        status: product.custom ? '待报价' : '待处理', stockDeducted:false,
        note:String(input.note||'').trim()
      };
      db.orders.unshift(order); save();
      return send(res, 201, {orderNo:order.orderNo, total:order.total, status:order.status, paid:false,
        pickupTime:order.pickupTime, paymentQr: db.paymentQr || null, pdfPages,
        payNote:'微信/支付宝扫码付，付款备注订单号 ' + order.orderNo,
        message: product.custom ? '已提交，商家确认报价后扫码付款，凭订单号+电话查询' : '下单成功，请扫码付款'});
    }

    if (p === '/api/orders/lookup' && req.method === 'GET') {
      const code = (url.searchParams.get('code')||'').trim();
      const phone = (url.searchParams.get('phone')||'').trim();
      const o = db.orders.find(x => x.orderNo === code && x.phone === phone);
      if (!o) return send(res, 404, {error:'没找到订单，请核对订单号和电话'});
      return send(res, 200, safeOrder(o));
    }

    /* ---------- 商家后台 ---------- */
    if (p === '/api/admin/login' && req.method === 'POST') {
      const {password} = await readJson(req);
      if (password !== ADMIN_PASSWORD) return send(res, 401, {error:'密码不对'});
      const token = crypto.randomBytes(24).toString('hex');
      sessions.add(token);
      return send(res, 200, {ok:true}, {'Set-Cookie':`session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400`});
    }
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return send(res, 401, {error:'请先登录商家后台'});
      if (p === '/api/admin/logout' && req.method === 'POST') {
        const m = /(?:^|;\s*)session=([a-f0-9]+)/.exec(req.headers.cookie||'');
        if (m) sessions.delete(m[1]);
        return send(res, 200, {ok:true}, {'Set-Cookie':'session=; HttpOnly; Path=/; Max-Age=0'});
      }
      if (p === '/api/admin/state' && req.method === 'GET') {
        return send(res, 200, {...publicState(), stock: db.stock, orders: db.orders});
      }
      if (p === '/api/admin/file' && req.method === 'GET') {
        const o = db.orders.find(x => x.id === url.searchParams.get('id'));
        if (!o || !o.file) return send(res, 404, {error:'无文件'});
        const fp = path.join(UPLOAD_DIR, path.basename(o.file.storedName));
        if (!fs.existsSync(fp)) return send(res, 404, {error:'文件已不存在'});
        res.writeHead(200, {'Content-Type':'application/octet-stream',
          'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(o.file.originalName)}`});
        return fs.createReadStream(fp).pipe(res);
      }
      const body = await readJson(req);
      if (p === '/api/admin/shop') {
        db.shopName = String(body.shopName||'').trim() || db.shopName; save();
        return send(res, 200, {ok:true, shopName:db.shopName});
      }
      if (p === '/api/admin/price') {
        const prod = db.products.find(x => x.id === body.productId);
        const price = parseFloat(body.price);
        if (!prod || !(price >= 0)) return send(res, 400, {error:'价格不对'});
        prod.price = round2(price); save();
        return send(res, 200, {ok:true, products:db.products});
      }
      if (p === '/api/admin/stock') {
        let item = db.stock.find(x => x.id === body.id || x.name === body.name);
        if (!item) {
          if (!String(body.name||'').trim()) return send(res, 400, {error:'请填纸张名称'});
          item = {id:'s'+Date.now(), name:String(body.name).trim(), quantity:0, unit:'张'};
          db.stock.push(item);
        }
        if (body.quantity !== undefined) item.quantity = Math.max(0, parseInt(body.quantity,10)||0);
        else item.quantity = Math.max(0, item.quantity + (parseInt(body.delta,10)||0));
        save(); return send(res, 200, {ok:true, stock:db.stock});
      }
      if (p === '/api/admin/order/quote') {
        const o = db.orders.find(x => x.id === body.id);
        const price = parseFloat(body.price);
        if (!o || !(price >= 0)) return send(res, 400, {error:'报价不对'});
        o.quotedPrice = round2(price); o.total = o.quotedPrice;
        if (o.status === '待报价') o.status = '已报价';
        save(); return send(res, 200, {ok:true, order:o});
      }
      if (p === '/api/admin/order/status') {
        const o = db.orders.find(x => x.id === body.id);
        if (!o || !STATUSES.includes(body.status)) return send(res, 400, {error:'状态不对'});
        const making = ['制作中','已完成','已取件'];
        const needDeduct = making.includes(body.status) && !o.stockDeducted;
        const needRefund = !making.includes(body.status) && o.stockDeducted;
        const item = db.stock.find(x => x.name === o.paper);
        if (needDeduct) {
          if (!item || item.quantity < o.totalUnits) {
            return send(res, 400, {error:`库存不足：${o.paper} 需要 ${o.totalUnits} 张，现有 ${item ? item.quantity : 0} 张，请先补库存`});
          }
          item.quantity -= o.totalUnits; o.stockDeducted = true;
        }
        if (needRefund && item) { item.quantity += o.totalUnits; o.stockDeducted = false; }
        o.status = body.status; save();
        return send(res, 200, {ok:true, order:o, stock:db.stock});
      }
      if (p === '/api/admin/order/delete') {
        const i = db.orders.findIndex(x => x.id === body.id);
        if (i < 0) return send(res, 404, {error:'订单不存在'});
        const [o] = db.orders.splice(i, 1);
        if (o.stockDeducted) { const it = db.stock.find(x=>x.name===o.paper); if (it) it.quantity += o.totalUnits; }
        if (o.file) try { fs.unlinkSync(path.join(UPLOAD_DIR, path.basename(o.file.storedName))); } catch {}
        save(); return send(res, 200, {ok:true});
      }
      if (p === '/api/admin/payment-qr') {
        if (body.remove) { db.paymentQr = null; save(); return send(res, 200, {ok:true, paymentQr:null}); }
        const dataUrl = String(body.dataUrl || '');
        const m = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
        if (!m) return send(res, 400, {error:'收款码请上传 PNG/JPG/WebP/GIF 图片'});
        if (Buffer.from(m[2], 'base64').length > 5*1024*1024) return send(res, 400, {error:'收款码图片超过5MB'});
        db.paymentQr = {dataUrl, name: String(body.name||'收款码').slice(0,80), updatedAt: new Date().toISOString()};
        save(); return send(res, 200, {ok:true, paymentQr:db.paymentQr});
      }
      if (p === '/api/admin/order/paid') {
        const o = db.orders.find(x => x.id === body.id);
        if (!o) return send(res, 404, {error:'订单不存在'});
        o.paid = !!body.paid;
        o.paidAt = o.paid ? new Date().toISOString() : null;
        save(); return send(res, 200, {ok:true, order:o});
      }
      if (p === '/api/admin/clear-sample') {
        const before = db.orders.length;
        db.orders = db.orders.filter(o => !o.isSample);
        save(); return send(res, 200, {ok:true, cleared: before - db.orders.length});
      }
      return send(res, 404, {error:'接口不存在'});
    }
    return send(res, 404, {error:'页面不存在'});
  } catch (e) {
    return send(res, 500, {error: '服务器出错：' + e.message});
  }
}

if (require.main === module) {
  http.createServer(handle).listen(PORT, () => {
    console.log(`${db.shopName} 已启动: http://0.0.0.0:${PORT}`);
  });
}
module.exports = handle;
