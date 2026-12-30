// Darina ordering system — zero dependencies (Node 22+ built-ins only)
// Customer site: /    Restaurant board: /board    One shared SQLite database.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const BOARD_PASSWORD = process.env.BOARD_PASSWORD || '';
if(!BOARD_PASSWORD) console.warn('WARNING: BOARD_PASSWORD env var is not set — board login is disabled');
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'darina.db');
const db = new DatabaseSync(DB_PATH);
db.exec(`CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, customer TEXT, phone TEXT,
  address TEXT, note TEXT, items TEXT, total REAL, has_unpriced INTEGER,
  status TEXT DEFAULT 'new', created_at TEXT DEFAULT (datetime('now','localtime')))`);
db.exec("CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT)");
db.exec("CREATE TABLE IF NOT EXISTS menu_overrides(name TEXT PRIMARY KEY,price REAL,available INTEGER DEFAULT 1)");
try{db.exec("ALTER TABLE orders ADD COLUMN reject_reason TEXT DEFAULT ''")}catch(e){}
try{db.exec("ALTER TABLE orders ADD COLUMN track_token TEXT")}catch(e){}
function dubaiParts(){const p={};new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
 .formatToParts(new Date()).forEach(x=>p[x.type]=x.value);
 if(p.hour==='24')p.hour='00';
 return {date:p.year+'-'+p.month+'-'+p.day,time:p.hour+':'+p.minute+':'+p.second,hour:+p.hour};}
function dubaiNow(){const d=dubaiParts();return d.date+' '+d.time;}
function getSettings(){const d={open:'1',prep_minutes:'30',delivery_fee:'7',min_order:'0'};
 db.prepare('SELECT k,v FROM settings').all().forEach(r=>d[r.k]=r.v);
 const dp=dubaiParts();
 return {open:d.open==='1',prepMinutes:+d.prep_minutes||30,deliveryFee:+d.delivery_fee||0,minOrder:+d.min_order||0,
  dubaiHour:dp.hour,dubaiTime:dp.date+' '+dp.time,openNow:(dp.hour>=12||dp.hour<5)}}
const rateMap=new Map();
const ipRateMap=new Map();
const loginRateMap=new Map();
function makeBoardToken(){const exp=Date.now()+30*24*3600*1000;
 const sig=crypto.createHmac('sha256',BOARD_PASSWORD).update('darina-board:'+exp).digest('hex');
 return exp+'.'+sig;}
function validBoardToken(t){if(!BOARD_PASSWORD||!t)return false;
 const i=t.indexOf('.');if(i<0)return false;
 const exp=+t.slice(0,i),sig=t.slice(i+1);
 if(!exp||exp<Date.now())return false;
 const want=crypto.createHmac('sha256',BOARD_PASSWORD).update('darina-board:'+exp).digest('hex');
 const a=Buffer.from(sig),b=Buffer.from(want);
 return a.length===b.length&&crypto.timingSafeEqual(a,b);}
function clientIp(req){const xff=String(req.headers['x-forwarded-for']||'').split(',')[0].trim();
 return xff||req.socket.remoteAddress||'unknown';}

const MENU = [
  {id:"lebanese", cat:"shawarma", name:"شاورما تركية في خبز لبناني", desc:"شاورما دجاج أو لحم في خبز لبناني تقليدي مع صوصات أصلية من اختيارك.", price:18},
  {id:"saj", cat:"shawarma", name:"شاورما تركية صاج", desc:"شاورما دجاج أو لحم ملفوفة في خبز صاج فاخر مع صوص ومخلل.", price:20},
  {id:"family", cat:"shawarma", name:"وجبة دارينا العائلية", desc:"خمسة سندويشات شاورما لحم أو دجاج مقطعة مع بطاطس مقرمشة وصوص من اختيارك — تكفي العيلة كلها.", price:95},
  {id:"chicken-cutten", cat:"shawarma", name:"وجبة شاورما دجاج مقطعة", desc:"سندويش شاورما دجاج مزدوج مقطع مع بطاطس ذهبية ومخلل وتشكيلة صوصات.", price:32},
  {id:"lamb-cutten", cat:"shawarma", name:"وجبة شاورما لحم مقطعة", desc:"سندويش شاورما لحم مزدوج مقطع مع بطاطس ذهبية وخضار مخللة وصوصات.", price:35.10},
  {id:"mix-cutten", cat:"shawarma", name:"وجبة شاورما مشكلة مقطعة", desc:"سندويشات شاورما دجاج ولحم مقطعة مع بطاطس مقرمشة ومخلل وصوصات.", price:31.50},
  {id:"toshka-chicken", cat:"shawarma", name:"طوشكا دجاج", desc:"شاورما دجاج طرية مع موزاريلا كريمية وصوص ثوم في خبز صاج وبطاطس مقرمشة.", price:22.50},
  {id:"toshka-lamb", cat:"shawarma", name:"طوشكا لحم", desc:"شاورما لحم مع جبن موزاريلا وصوص ثوم في خبز صاج محمص وبطاطس.", price:28.80},
  {id:"toshka-mix", cat:"shawarma", name:"طوشكا مشكل", desc:"ميكس شاورما دجاج ولحم مع موزاريلا وصوص ثوم في صاج محمص وبطاطس.", price:36},
  {id:"iskender-meal", cat:"shawarma", name:"وجبة إسكندر", desc:"شاورما لحم أو دجاج مقطعة فوق خبز بيتا مع صوصنا الأحمر المميز وزبدة سايحة.", price:42},
  {id:"iskender-sand", cat:"shawarma", name:"سندويش إسكندر", desc:"شاورما دجاج أو لحم على خبز إسكندر تركي مع صوص أحمر وزبدة سايحة.", price:24},
  {id:"sujuk", cat:"shawarma", name:"شاورما سجق", desc:"سجق مقطع في خبز صب طازج مع صوص تارتار وطماطم ومخلل خيار.", price:13.50},
  {id:"mixed-grill", cat:"grills", name:"مشاوي تركية مشكلة", desc:"تشكيلة مشاوي تركية على الفحم: كباب وتكا وشيش طاووق مع بطاطس وخبز وخضار مشوية.", price:85},
  {id:"ribs-meal", cat:"grills", name:"وجبة دارينا جريل مع الريش", desc:"مشاوينا المشكلة المميزة مع ريش لحم، وتتقدم مع شوربة.", price:110},
  {id:"lamb-ribs", cat:"grills", name:"ريش لحم ضأن", desc:"ريش لحم ضأن متبلة ومشوية على الفحم لحد ما تاخد لونها الدهبي.", price:75},
  {id:"charcoal-chicken", cat:"grills", name:"دجاج مشوي على الفحم", desc:"دجاج متبل بالأعشاب والثوم والليمون ومشوي على الفحم مع خضار طازجة.", price:45},
  {id:"tikka-kuzu", cat:"grills", name:"تكا لحم غنم", desc:"مكعبات لحم غنم متبلة بالأعشاب ومشوية على الفحم، وتتقدم مع شوربة وخضار.", price:55},
  {id:"chicken-kebab", cat:"grills", name:"كباب دجاج", desc:"كباب دجاج على أسياخ بوصفتنا التركية الأصلية مع خضار مشوية على الفحم.", price:38},
  {id:"tawook", cat:"grills", name:"شيش طاووق", desc:"مكعبات صدر دجاج متبلة على الطريقة التركية ومشوية على أسياخ مع خضار مشوية.", price:38},
  {id:"ananazk", cat:"grills", name:"أنانازك كباب", desc:"كباب لحم مفروم متبل بالأعشاب على الطريقة التركية.", price:48},
  {id:"cherry-kebab", cat:"grills", name:"كباب الكرز", desc:"كباب لحم مع صوص الكرز الحلو والحامض — من أشهر أطباق المطبخ التركي.", price:52},
  {id:"arayes-lamb", cat:"grills", name:"عرايس لحم", desc:"خبز محشي لحم مفروم متبل وبصل وتوابل، مشوي لحد القرمشة الدهبية.", price:28},
  {id:"arayes-chicken", cat:"grills", name:"عرايس دجاج", desc:"خبز محشي دجاج مفروم متبل وتوابل، مشوي ومقرمش.", price:24},
  {id:"tawook-sand", cat:"grills", name:"سندويش شيش طاووق", desc:"مكعبات دجاج متبلة مع توابل وصوص ثوم ومخلل وبطاطس.", price:13.50},
  {id:"ananazek-sand", cat:"grills", name:"سندويش كباب أنانازك", desc:"لحم مفروم متبل بالأعشاب في خبز مع خضار طازجة وبصل وطماطم وبقدونس وصوص ثوم ومخلل.", price:14.40},
  {id:"tikka-sand", cat:"grills", name:"سندويش تكا لحم ضأن", desc:"مكعبات لحم ضأن طرية متبلة في خبز مع خضار وبصل وطماطم وبقدونس وصوص ثوم ومخلل.", price:16.20},
  {id:"burger", cat:"sand", name:"برجر دارينا المدخن", desc:"قطعة لحم مدخنة على طريقتنا في خبز برجر طازج.", price:18},
  {id:"dogu", cat:"salads", name:"سلطة دوغو", desc:"سلطة تركية منعشة بالطماطم والخضار الطازجة والليمون.", price:22.50},
  {id:"hummus-meat", cat:"salads", name:"حمص باللحم", desc:"حمص كريمي بالطحينة والليمون فوقه لحم ضأن متبل وزيت زيتون وبقدونس.", price:31.50},
  {id:"bulgur", cat:"salads", name:"برغل تركي", desc:"برغل مع طماطم طازجة وزيت زيتون وخلطة توابلنا السرية.", price:11.70},
  {id:"hummus", cat:"salads", name:"حمص", desc:"حمص كريمي بالطحينة وعصير الليمون — كلاسيكي ما يتنسيش.", price:15},
  {id:"motabbal", cat:"salads", name:"متبل", desc:"باذنجان مشوي مهروس بالطحينة والثوم والليمون بطعم مدخن غني.", price:16},
  {id:"soft", cat:"drinks", name:"مشروبات غازية", desc:"مشروب غازي منعش، متوفر بأنواع مختلفة.", price:4.50},
  {id:"water", cat:"drinks", name:"مياه 500 مل", desc:"زجاجة مياه معدنية 500 مل.", price:2.70},
];
const DELIVERY_FEE = 7;

function json(res, code, obj){ res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(obj)); }
function body(req){ return new Promise(r=>{let d='';req.on('data',c=>{d+=c;if(d.length>1000000)req.destroy()});req.on('end',()=>{try{r(JSON.parse(d||'{}'))}catch{r({})}})}); }
function authed(req){ const t=(req.headers.authorization||'').replace('Bearer ',''); return validBoardToken(t); }
function serve(res, file){ const p=path.join(__dirname,'public',file);
  if(!fs.existsSync(p)){res.writeHead(404);return res.end('not found');}
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff'}); res.end(fs.readFileSync(p)); }
const MIME={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.mp3':'audio/mpeg','.svg':'image/svg+xml','.ico':'image/x-icon'};
function serveAsset(res,name){ if(!/^[A-Za-z0-9._-]+$/.test(name)){res.writeHead(400);return res.end('bad');}
  const p=path.join(__dirname,'public','assets',name);
  if(!fs.existsSync(p)){res.writeHead(404);return res.end('not found');}
  res.writeHead(200,{'Content-Type':MIME[path.extname(name).toLowerCase()]||'application/octet-stream',
   'Cache-Control':'public, max-age=604800, immutable','X-Content-Type-Options':'nosniff'});
  fs.createReadStream(p).pipe(res); }

const server = http.createServer(async (req,res)=>{
  const url = new URL(req.url, 'http://x');
  if(url.pathname==='/' ) return serve(res,'index.html');
  if(url.pathname==='/board') return serve(res,'board.html');
  if(url.pathname.startsWith('/assets/')) return serveAsset(res,url.pathname.slice(8));
  if(url.pathname==='/api/settings') return json(res,200,{ok:true,settings:getSettings()});
  if(url.pathname==='/api/menu'){const ov=db.prepare('SELECT * FROM menu_overrides').all();
   return json(res,200,{menu:MENU,deliveryFee:getSettings().deliveryFee,overrides:ov,settings:getSettings()});}
  if(url.pathname==='/api/orders' && req.method==='POST'){
    const b = await body(req);
    if(!b.customer || !b.phone || !b.address || !Array.isArray(b.items) || !b.items.length)
      return json(res,400,{ok:false,error:'الاسم والتليفون والعنوان وصنف واحد على الأقل مطلوبين'});
    const st=getSettings();
    if(!st.open) return json(res,403,{ok:false,error:'المطعم مقفول لاستقبال الطلبات حاليًا'});
    const rk=String(b.phone).replace(/\D/g,''); const now=Date.now();
    const hits=(rateMap.get(rk)||[]).filter(t=>now-t<60000);
    if(hits.length>=3) return json(res,429,{ok:false,error:'طلبات كتير في وقت قصير، استنى دقيقة وحاول تاني'});
    const ip=clientIp(req);
    const ipHits=(ipRateMap.get(ip)||[]).filter(t=>now-t<600000);
    if(ipHits.length>=10) return json(res,429,{ok:false,error:'طلبات كتير في وقت قصير، استنى شوية وحاول تاني'});
    hits.push(now); rateMap.set(rk,hits);
    ipHits.push(now); ipRateMap.set(ip,ipHits);
    let total=st.deliveryFee, hasUnpriced=0; const items=[];
    const overrides={}; db.prepare('SELECT * FROM menu_overrides').all().forEach(r=>overrides[r.name]=r);
    for(const it of b.items){
      const m=MENU.find(x=>x.id===it.id||x.name===String(it.name||'').trim());
      if(!m) return json(res,400,{ok:false,error:'صنف غير موجود في المنيو: '+String(it.name||'').slice(0,60)});
      const ov=overrides[m.name];
      if(ov&&ov.available===0) return json(res,400,{ok:false,error:'الصنف ده خلص النهاردة: '+m.name});
      const qty=Math.max(1,Math.min(50,it.qty|0||1));
      const price=(ov&&ov.price!=null)?ov.price:m.price;
      if(price==null) hasUnpriced=1; else total+=price*qty;
      items.push({name:m.name,qty,price}); }
    if(!items.length) return json(res,400,{ok:false,error:'أصناف غير صالحة'});
    total=Math.round(total*100)/100;
    if(total-st.deliveryFee<st.minOrder) return json(res,400,{ok:false,error:'الحد الأدنى للطلب '+st.minOrder+' درهم'});
    const trackToken=crypto.randomBytes(24).toString('base64url');
    const info=db.prepare(`INSERT INTO orders(customer,phone,address,note,items,total,has_unpriced,created_at,track_token) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(String(b.customer).slice(0,120),String(b.phone).slice(0,40),String(b.address).slice(0,500),String(b.note||'').slice(0,1000),JSON.stringify(items),total,hasUnpriced,dubaiNow(),trackToken);
    const code='D-'+(1000+Number(info.lastInsertRowid));
    db.prepare('UPDATE orders SET code=? WHERE id=?').run(code,info.lastInsertRowid);
    return json(res,200,{ok:true,code,trackToken,total,hasUnpriced:!!hasUnpriced,deliveryFee:st.deliveryFee,prepMinutes:st.prepMinutes});
  }
  if(url.pathname==='/api/track'){
    const tok=String(url.searchParams.get('token')||'');
    if(tok.length<20) return json(res,404,{ok:false,error:'الطلب غير موجود'});
    const row=db.prepare('SELECT code,status,total,created_at,reject_reason FROM orders WHERE track_token=?').get(tok);
    if(!row) return json(res,404,{ok:false,error:'الطلب غير موجود'});
    return json(res,200,{ok:true,code:row.code,status:row.status,total:row.total,created_at:row.created_at,rejectReason:row.reject_reason||'',prepMinutes:getSettings().prepMinutes});
  }
  if(url.pathname==='/api/track/confirm' && req.method==='POST'){
    const b=await body(req); const tok=String(b.token||'');
    if(tok.length<20) return json(res,404,{ok:false,error:'الطلب غير موجود'});
    const row=db.prepare('SELECT status FROM orders WHERE track_token=?').get(tok);
    if(!row) return json(res,404,{ok:false,error:'الطلب غير موجود'});
    if(row.status==='onway'||row.status==='preparing')
      db.prepare("UPDATE orders SET status='delivered' WHERE track_token=?").run(tok);
    const now=db.prepare('SELECT status FROM orders WHERE track_token=?').get(tok);
    return json(res,200,{ok:true,status:now.status});
  }
  if(url.pathname==='/api/board/login' && req.method==='POST'){
    const b=await body(req); const ip=clientIp(req); const nowMs=Date.now();
    const rec=loginRateMap.get(ip)||{fails:0,until:0};
    if(rec.until>nowMs) return json(res,429,{ok:false,error:'محاولات كتير غلط، استنى 5 دقائق وحاول تاني'});
    const given=Buffer.from(String(b.password||'')),want=Buffer.from(BOARD_PASSWORD);
    const okPw=!!BOARD_PASSWORD&&given.length===want.length&&crypto.timingSafeEqual(given,want);
    if(!okPw){rec.fails++;if(rec.fails>=5){rec.until=nowMs+5*60000;rec.fails=0}loginRateMap.set(ip,rec);
      return json(res,401,{ok:false,error:'كلمة السر غلط'});}
    loginRateMap.delete(ip);
    return json(res,200,{ok:true,token:makeBoardToken()});
  }
  if(url.pathname.startsWith('/api/board/')){
    if(!authed(req)) return json(res,401,{ok:false,error:'سجل دخول الأول'});
    if(url.pathname==='/api/board/orders'){
      const rows=db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 100').all()
        .map(r=>{const{track_token,...rest}=r;return{...rest,items:JSON.parse(r.items)}});
      const today=db.prepare(`SELECT COUNT(*) c, COALESCE(SUM(total),0) s FROM orders WHERE date(created_at)=? AND status!='rejected'`).get(dubaiParts().date);
      return json(res,200,{ok:true,orders:rows,stats:{count:today.c,sales:Math.round(today.s*100)/100}});
    }
    if(url.pathname==='/api/board/settings' && req.method==='POST'){
      const b=await body(req); const put=db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
      if(b.open!==undefined)put.run('open',b.open?'1':'0');
      if(b.prepMinutes!==undefined)put.run('prep_minutes',String(Math.max(5,Math.min(180,+b.prepMinutes||30))));
      if(b.deliveryFee!==undefined)put.run('delivery_fee',String(Math.max(0,+b.deliveryFee||0)));
      if(b.minOrder!==undefined)put.run('min_order',String(Math.max(0,+b.minOrder||0)));
      return json(res,200,{ok:true,settings:getSettings()});}
    if(url.pathname==='/api/board/menu' && req.method==='POST'){
      const b=await body(req); if(!b.name)return json(res,400,{ok:false});
      db.prepare('INSERT INTO menu_overrides(name,price,available) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET price=excluded.price,available=excluded.available')
        .run(String(b.name).slice(0,120),b.price==null?null:Math.max(0,+b.price||0),b.available===false?0:1);
      return json(res,200,{ok:true});}
    if(url.pathname==='/api/board/export.csv'){
      const rows=db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
      const esc=v=>{let t=String(v??'');if(/^[=+\-@\t\r]/.test(t))t="'"+t;return '"'+t.replace(/"/g,'""')+'"';};
      const csv='\ufeff'+['code,customer,phone,address,items,total,status,created_at']
        .concat(rows.map(r=>[r.code,r.customer,r.phone,r.address,r.items,r.total,r.status,r.created_at].map(esc).join(','))).join('\n');
      res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename=darina-orders.csv'});
      return res.end(csv);}
    if(url.pathname==='/api/board/status' && req.method==='POST'){
      const b=await body(req);
      const allowed=['new','preparing','onway','delivered','rejected'];
      if(!allowed.includes(b.status)) return json(res,400,{ok:false});
      db.prepare('UPDATE orders SET status=?,reject_reason=? WHERE id=?').run(b.status,String(b.reason||'').slice(0,200),b.id);
      return json(res,200,{ok:true});
    }
  }
  res.writeHead(404); res.end('not found');
});
server.listen(PORT,()=>console.log('Darina running on http://localhost:'+PORT+'  board: /board'));
