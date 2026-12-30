// Darina ordering system — zero dependencies (Node 22+ built-ins only)
// Customer site: /    Restaurant board: /board    One shared SQLite database.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const BOARD_PASSWORD = process.env.BOARD_PASSWORD || 'darina-6002-5229';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'darina.db');
const db = new DatabaseSync(DB_PATH);
db.exec(`CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, customer TEXT, phone TEXT,
  address TEXT, note TEXT, items TEXT, total REAL, has_unpriced INTEGER,
  status TEXT DEFAULT 'new', created_at TEXT DEFAULT (datetime('now','localtime')))`);
const sessions = new Set();

const MENU = [
  {id:1, cat:'المشاوي', name:'مشاوي تركية مشكلة', desc:'تشكيلة مشاوي على الفحم مع خبز وسلطات', price:85, img:'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=600&q=80'},
  {id:2, cat:'المشاوي', name:'عرايس لحم', desc:'خبز محشو لحم متبل ومشوي على الفحم', price:null, img:'https://images.unsplash.com/photo-1603360946369-dc9bb6258143?w=600&q=80'},
  {id:3, cat:'المشاوي', name:'طوشكا دجاج', desc:'دجاج متبل مشوي على الطريقة التركية', price:22.5, img:'https://images.unsplash.com/photo-1598103442097-8b74394b95c6?w=600&q=80'},
  {id:4, cat:'الشاورما', name:'شاورما تركية في خبز لبناني', desc:'شاورما على السيخ مع ثومية ومخلل', price:null, img:'https://images.unsplash.com/photo-1529006557810-274b9b2fc783?w=600&q=80'},
  {id:5, cat:'الشاورما', name:'وجبة شاورما لحم مقطعة', desc:'شاورما لحم مع بطاطس وثومية وخبز', price:35.1, img:'https://images.unsplash.com/photo-1561651823-34feb02250e4?w=600&q=80'},
  {id:6, cat:'وجبات', name:'وجبة دارينا العائلية', desc:'تشكيلة عائلية من المشاوي والشاورما', price:null, img:'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=600&q=80'},
  {id:7, cat:'إضافات', name:'بطاطس مقلية', desc:'بطاطس ذهبية مقرمشة', price:10, img:'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=600&q=80'},
  {id:8, cat:'إضافات', name:'سلطة مشكلة', desc:'خضار طازجة يوميًا', price:12, img:'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=600&q=80'},
  {id:9, cat:'مشروبات', name:'مشروبات غازية', desc:'علبة باردة', price:5, img:'https://images.unsplash.com/photo-1554866585-cd94860890b7?w=600&q=80'},
];
const DELIVERY_FEE = 7;

function json(res, code, obj){ res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(obj)); }
function body(req){ return new Promise(r=>{let d='';req.on('data',c=>d+=c);req.on('end',()=>{try{r(JSON.parse(d||'{}'))}catch{r({})}})}); }
function authed(req){ const t=(req.headers.authorization||'').replace('Bearer ',''); return sessions.has(t); }
function serve(res, file){ const p=path.join(__dirname,'public',file);
  if(!fs.existsSync(p)){res.writeHead(404);return res.end('not found');}
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); res.end(fs.readFileSync(p)); }

const server = http.createServer(async (req,res)=>{
  const url = new URL(req.url, 'http://x');
  if(url.pathname==='/' ) return serve(res,'index.html');
  if(url.pathname==='/board') return serve(res,'board.html');
  if(url.pathname==='/api/menu') return json(res,200,{menu:MENU, deliveryFee:DELIVERY_FEE});
  if(url.pathname==='/api/orders' && req.method==='POST'){
    const b = await body(req);
    if(!b.customer || !b.phone || !b.address || !Array.isArray(b.items) || !b.items.length)
      return json(res,400,{ok:false,error:'الاسم والتليفون والعنوان وصنف واحد على الأقل مطلوبين'});
    let total=DELIVERY_FEE, hasUnpriced=0; const items=[];
    for(const it of b.items){ const m=MENU.find(x=>x.id===it.id);
      const qty=Math.max(1,Math.min(50,it.qty|0||1));
      const name=m?m.name:String(it.name||'').slice(0,120); if(!name) continue;
      const price=m?m.price:(it.price==null?null:Math.max(0,Number(it.price)||0));
      if(price==null) hasUnpriced=1; else total+=price*qty;
      items.push({name,qty,price}); }
    if(!items.length) return json(res,400,{ok:false,error:'أصناف غير صالحة'});
    total=Math.round(total*100)/100;
    const info=db.prepare(`INSERT INTO orders(customer,phone,address,note,items,total,has_unpriced) VALUES(?,?,?,?,?,?,?)`)
      .run(String(b.customer),String(b.phone),String(b.address),String(b.note||''),JSON.stringify(items),total,hasUnpriced);
    const code='D-'+(1000+Number(info.lastInsertRowid));
    db.prepare('UPDATE orders SET code=? WHERE id=?').run(code,info.lastInsertRowid);
    return json(res,200,{ok:true,code,total,hasUnpriced:!!hasUnpriced,deliveryFee:DELIVERY_FEE});
  }
  if(url.pathname==='/api/track'){
    const code=String(url.searchParams.get('code')||'');
    const row=db.prepare('SELECT code,status,total,created_at FROM orders WHERE code=?').get(code);
    if(!row) return json(res,404,{ok:false,error:'الطلب غير موجود'});
    return json(res,200,{ok:true,code:row.code,status:row.status,total:row.total,created_at:row.created_at});
  }
  if(url.pathname==='/api/track/confirm' && req.method==='POST'){
    const b=await body(req); const code=String(b.code||'');
    const row=db.prepare('SELECT status FROM orders WHERE code=?').get(code);
    if(!row) return json(res,404,{ok:false,error:'الطلب غير موجود'});
    if(row.status==='onway'||row.status==='preparing')
      db.prepare("UPDATE orders SET status='delivered' WHERE code=?").run(code);
    const now=db.prepare('SELECT status FROM orders WHERE code=?').get(code);
    return json(res,200,{ok:true,status:now.status});
  }
  if(url.pathname==='/api/board/login' && req.method==='POST'){
    const b=await body(req);
    if(b.password!==BOARD_PASSWORD) return json(res,401,{ok:false,error:'كلمة السر غلط'});
    const t=crypto.randomBytes(24).toString('hex'); sessions.add(t);
    return json(res,200,{ok:true,token:t});
  }
  if(url.pathname.startsWith('/api/board/')){
    if(!authed(req)) return json(res,401,{ok:false,error:'سجل دخول الأول'});
    db.prepare("UPDATE orders SET status='delivered' WHERE status='onway' AND created_at <= datetime('now','localtime','-90 minutes')").run();
    if(url.pathname==='/api/board/orders'){
      const rows=db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 100').all()
        .map(r=>({...r,items:JSON.parse(r.items)}));
      const today=db.prepare(`SELECT COUNT(*) c, COALESCE(SUM(total),0) s FROM orders WHERE date(created_at)=date('now','localtime') AND status!='rejected'`).get();
      return json(res,200,{ok:true,orders:rows,stats:{count:today.c,sales:Math.round(today.s*100)/100}});
    }
    if(url.pathname==='/api/board/status' && req.method==='POST'){
      const b=await body(req);
      const allowed=['new','preparing','onway','delivered','rejected'];
      if(!allowed.includes(b.status)) return json(res,400,{ok:false});
      db.prepare('UPDATE orders SET status=? WHERE id=?').run(b.status,b.id);
      return json(res,200,{ok:true});
    }
  }
  res.writeHead(404); res.end('not found');
});
server.listen(PORT,()=>console.log('Darina running on http://localhost:'+PORT+'  board: /board'));
