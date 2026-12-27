// Tabi 2.0 platform APIs: owner broadcasts, moderated feedback and Stripe Billing.
const enc = new TextEncoder();
const uid = () => crypto.randomUUID();
const iso = () => new Date().toISOString();
const json = (data, status=200) => new Response(JSON.stringify(data), {status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const fail = (status,message) => json({ok:false,error:message},status);
const PLANS = {
 plus:{label:"Tabi Plus",priceEnv:"STRIPE_PRICE_PLUS",features:["До 250 сообщений в сутки","До 35 сообщений в минуту","Управление подпиской"]},
 pro:{label:"Tabi Pro",priceEnv:"STRIPE_PRICE_PRO",features:["До 1000 сообщений в сутки","До 60 сообщений в минуту","Все доступные инструменты Tabi"]}
};
const isOwner = user => user && user.role==="owner";
function categoryFor(value) {
 const t=String(value).toLowerCase();
 if(/ошибк|баг|не работает|вылет|завис|краш|сломал/.test(t)) return "bug";
 if(/предлагаю|предложени|добавьте|добавить|улучшить|хотелось бы/.test(t)) return "suggestion";
 if(/вопрос|как сделать|почему|можно ли|не понимаю/.test(t)) return "question";
 if(/ужас|плохо|разочар|не понрав|недоволен|неудоб/.test(t)) return "negative";
 if(/спасибо|класс|отлично|нравится|супер|люблю|хорошо/.test(t)) return "positive";
 return "other";
}
const blocked=[
 [/сука|блядь|блять|ебать|нахуй|пизд\w*|мудак|долбоеб|fuck|shit|bitch|asshole/i,"Ненормативная лексика"],
 [/убью тебя|сдохни|найду тебя и|угрожаю|kill you|death threat/i,"Угрозы и призывы к насилию"],
 [/купить наркотики|казино|заработок без вложений|крипто сигнал|https?:\/\/|www\./i,"Спам или внешняя реклама"],
 [/nigger|ниггер|чурка|жид|пидор/i,"Оскорбления и разжигание ненависти"]
];
function moderate(value) {
 const text=String(value||"").trim();
 if(text.length<5) return {ok:false,reason:"Отзыв слишком короткий"};
 if(text.length>1200) return {ok:false,reason:"Максимум 1200 символов"};
 const compact=text.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/[\\s\\p{P}\\p{S}\\p{Cf}_]+/gu,"");
 const blockedWords=["сука","блядь","блять","ебать","нахуй","пизд","мудак","долбоеб","fuck","shit","bitch","asshole","убьютебя","сдохни","угрожаю","kill you","nigger","ниггер","чурка","жид","пидор"];
 if(blockedWords.some(word=>compact.includes(word.replace(/\\s/g,"")))) return {ok:false,reason:"Ненормативная лексика, оскорбления или угрозы"};
 if(/https?:\\/\\/|www\\./i.test(text)) return {ok:false,reason:"Ссылки и внешняя реклама запрещены"};
 if(/(.)\\1{9,}/u.test(text)) return {ok:false,reason:"Похоже на спам"};
 return {ok:true,reason:null};
}
async function stripeRequest(secret,path,params) {
 const response=await fetch("https://api.stripe.com/v1/"+path,{method:"POST",headers:{authorization:"Bearer "+secret,"content-type":"application/x-www-form-urlencoded"},body:params.toString()});
 const data=await response.json().catch(()=>({}));
 if(!response.ok) throw new Error(data?.error?.message||"Платёжный сервис отклонил запрос");
 return data;
}
function hex(bytes){return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join("");}
async function verifyStripeSignature(raw,header,secret) {
 if(!header||!secret) return false;
 const parts=Object.fromEntries(header.split(",").map(p=>{const i=p.indexOf("=");return i>0?[p.slice(0,i),p.slice(i+1)]:["",""]}).filter(p=>p[0]));
 const ts=Number(parts.t);
 if(!Number.isFinite(ts)||Math.abs(Date.now()/1000-ts)>300) return false;
 const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const digest=hex(await crypto.subtle.sign("HMAC",key,enc.encode(parts.t+"."+raw)));
 return (header.match(/(?:^|,)v1=([a-f0-9]+)/g)||[]).some(part=>{
  const candidate=part.slice(part.indexOf("v1=")+3); if(candidate.length!==digest.length)return false;
  let diff=0;for(let i=0;i<digest.length;i++)diff|=digest.charCodeAt(i)^candidate.charCodeAt(i);return diff===0;
 });
}
async function processStripeEvent(event,env) {
 const obj=event.data?.object||{};
 if(event.type==="checkout.session.completed"&&obj.mode==="subscription") {
  const userId=obj.metadata?.user_id||obj.client_reference_id;
  if(userId&&obj.customer) await env.DB.prepare("INSERT INTO billing_customers(user_id,stripe_customer_id) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET stripe_customer_id=excluded.stripe_customer_id").bind(userId,obj.customer).run();
 }
 if(event.type?.startsWith("customer.subscription.")) {
  const customer=obj.customer||null;
  const found=customer?await env.DB.prepare("SELECT user_id FROM billing_customers WHERE stripe_customer_id=?").bind(customer).first():null;
  const userId=obj.metadata?.user_id||found?.user_id;
  const priceId=obj.items?.data?.[0]?.price?.id||null;
  const planKey=priceId&&priceId===env.STRIPE_PRICE_PRO?"pro":"plus";
  if(userId&&obj.id) await env.DB.prepare("INSERT INTO subscriptions(id,user_id,stripe_customer_id,stripe_subscription_id,stripe_price_id,plan_key,status,current_period_end,cancel_at_period_end) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(stripe_subscription_id) DO UPDATE SET user_id=excluded.user_id,stripe_customer_id=excluded.stripe_customer_id,stripe_price_id=excluded.stripe_price_id,plan_key=excluded.plan_key,status=excluded.status,current_period_end=excluded.current_period_end,cancel_at_period_end=excluded.cancel_at_period_end,updated_at=datetime('now')")
   .bind(uid(),userId,customer,obj.id,priceId,planKey,obj.status||"incomplete",obj.current_period_end?new Date(obj.current_period_end*1000).toISOString():null,obj.cancel_at_period_end?1:0).run();
 }
 if(event.type==="invoice.paid"&&obj.id) {
  const sub=typeof obj.subscription==="string"?obj.subscription:obj.subscription?.id||null;
  const customer=typeof obj.customer==="string"?obj.customer:obj.customer?.id||null;
  const found=sub?await env.DB.prepare("SELECT user_id FROM subscriptions WHERE stripe_subscription_id=?").bind(sub).first():null;
  await env.DB.prepare("INSERT OR IGNORE INTO billing_transactions(id,stripe_invoice_id,stripe_customer_id,stripe_subscription_id,user_id,amount_paid,currency,status,paid_at) VALUES(?,?,?,?,?,?,?,?,?)")
   .bind(uid(),obj.id,customer,sub,found?.user_id||null,Number(obj.amount_paid||0),String(obj.currency||"eur").toUpperCase(),"paid",obj.status_transitions?.paid_at?new Date(obj.status_transitions.paid_at*1000).toISOString():iso()).run();
 }
 if(event.type?.startsWith("payout.")&&obj.id) await env.DB.prepare("INSERT INTO billing_payouts(stripe_payout_id,amount,currency,status,arrival_date,failure_code) VALUES(?,?,?,?,?,?) ON CONFLICT(stripe_payout_id) DO UPDATE SET status=excluded.status,arrival_date=excluded.arrival_date,failure_code=excluded.failure_code,updated_at=datetime('now')")
  .bind(obj.id,Number(obj.amount||0),String(obj.currency||"eur").toUpperCase(),obj.status||event.type.slice(7),obj.arrival_date?new Date(obj.arrival_date*1000).toISOString():null,obj.failure_code||null).run();
}
export async function handleStripeWebhook(request,env) {
 if(!env.DB||!env.STRIPE_WEBHOOK_SECRET)return fail(503,"Stripe webhook не настроен");
 const raw=await request.text();
 if(!await verifyStripeSignature(raw,request.headers.get("stripe-signature"),env.STRIPE_WEBHOOK_SECRET))return fail(400,"Недействительная подпись Stripe");
 let event;try{event=JSON.parse(raw)}catch{return fail(400,"Некорректное событие Stripe")}
 if(!event.id||!event.type)return fail(400,"Неполное событие Stripe");
 const inserted=await env.DB.prepare("INSERT OR IGNORE INTO billing_events(stripe_event_id,event_type) VALUES(?,?)").bind(event.id,event.type).run();
 if(!inserted.meta?.changes)return json({received:true,duplicate:true});
 try{await processStripeEvent(event,env)}catch(e){await env.DB.prepare("DELETE FROM billing_events WHERE stripe_event_id=?").bind(event.id).run();console.error("stripe_webhook",String(e?.message||e));return fail(500,"Событие не обработано; Stripe повторит доставку")}
 return json({received:true});
}
export async function handlePlatformApi({request,env,user,path,body}) {
 const method=request.method;
 if(path==="/api/announcements"&&method==="GET"){
  const rows=await env.DB.prepare("SELECT id,title,body,created_at FROM announcements WHERE status='published' ORDER BY created_at DESC LIMIT 50").all();
  return json({ok:true,announcements:rows.results});
 }
 if(path==="/api/super-saturday"&&method==="POST"){
  if(!isOwner(user))return fail(403,"Только владелец может публиковать Admin Event");
  const title=String(body.title||"").trim().slice(0,100),content=String(body.body||"").trim().slice(0,2000);
  if(!title||content.length<2)return fail(400,"Нужны заголовок и текст объявления");
  const id=uid();await env.DB.prepare("INSERT INTO announcements(id,author_user_id,title,body) VALUES(?,?,?,?)").bind(id,user.id,title,content).run();
  return json({ok:true,id},201);
 }
 if(path==="/api/feedback"&&method==="GET"){
  const rows=await env.DB.prepare("SELECT f.id,f.category,f.body,f.created_at,u.display_name FROM feedback f JOIN users u ON u.id=f.user_id WHERE f.status='approved' ORDER BY f.created_at DESC LIMIT 100").all();
  return json({ok:true,feedback:rows.results});
 }
 if(path==="/api/feedback"&&method==="POST"){
  const text=String(body.body||"").trim(),verdict=moderate(text);
  const recent=await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE user_id=? AND created_at>datetime('now','-10 minutes')").bind(user.id).first();
  if((recent?.n||0)>=3)return fail(429,"Не более трёх отзывов за 10 минут");
  const id=uid(),category=categoryFor(text),status=verdict.ok?"pending":"rejected";
  await env.DB.prepare("INSERT INTO feedback(id,user_id,category,body,status,moderation_reason) VALUES(?,?,?,?,?,?)").bind(id,user.id,category,text.slice(0,1200),status,verdict.reason).run();
  return json({ok:true,id,category,status,message:verdict.ok?"Отзыв отправлен владельцу на проверку.":"Отзыв отклонён: "+verdict.reason},201);
 }
 if(path==="/api/admin/feedback"&&method==="GET"){
  if(!isOwner(user))return fail(403,"Только владелец");
  const rows=await env.DB.prepare("SELECT f.id,f.category,f.body,f.status,f.moderation_reason,f.created_at,u.display_name,u.email FROM feedback f JOIN users u ON u.id=f.user_id ORDER BY CASE f.status WHEN 'pending' THEN 0 ELSE 1 END,f.created_at DESC LIMIT 250").all();
  return json({ok:true,feedback:rows.results});
 }
 const fm=path.match(/^\/api\/admin\/feedback\/([\w-]+)$/);
 if(fm&&method==="PATCH"){
  if(!isOwner(user))return fail(403,"Только владелец");
  const status=["approved","rejected","pending"].includes(body.status)?body.status:null;
  const category=["positive","negative","bug","suggestion","question","other"].includes(body.category)?body.category:null;
  if(!status&&!category)return fail(400,"Нет допустимого изменения");
  await env.DB.prepare("UPDATE feedback SET status=COALESCE(?,status),category=COALESCE(?,category),moderated_by=?,moderated_at=? WHERE id=?").bind(status,category,user.id,iso(),fm[1]).run();
  return json({ok:true});
 }
 if(path==="/api/billing/plans"&&method==="GET")return json({ok:true,plans:Object.entries(PLANS).map(([key,p])=>({key,label:p.label,features:p.features,available:Boolean(env.STRIPE_SECRET_KEY&&env[p.priceEnv])}))});
 if(path==="/api/billing/checkout"&&method==="POST"){
  if(!env.STRIPE_SECRET_KEY)return fail(503,"Платёжная система ещё не подключена");
  const key=String(body.plan||""),plan=PLANS[key],price=plan&&env[plan.priceEnv];
  if(!plan||!price)return fail(400,"Тариф ещё не настроен");
  const origin="https://tabigat-studio.github.io/tabi";
  const params=new URLSearchParams({mode:"subscription",success_url:origin+"/?billing=success",cancel_url:origin+"/?billing=cancel",customer_email:user.email,client_reference_id:user.id,"line_items[0][price]":price,"line_items[0][quantity]":"1","metadata[user_id]":user.id,"subscription_data[metadata][user_id]":user.id});
  try{const session=await stripeRequest(env.STRIPE_SECRET_KEY,"checkout/sessions",params);return json({ok:true,url:session.url})}catch(e){return fail(502,"Checkout не создан: "+String(e.message).slice(0,150))}
 }
 if(path==="/api/billing/portal"&&method==="POST"){
  if(!env.STRIPE_SECRET_KEY)return fail(503,"Платёжная система не подключена");
  const customer=await env.DB.prepare("SELECT stripe_customer_id FROM billing_customers WHERE user_id=?").bind(user.id).first();
  if(!customer)return fail(404,"Платёжный профиль ещё не создан");
  try{const session=await stripeRequest(env.STRIPE_SECRET_KEY,"billing_portal/sessions",new URLSearchParams({customer:customer.stripe_customer_id,return_url:"https://tabigat-studio.github.io/tabi/"}));return json({ok:true,url:session.url})}catch{return fail(502,"Не удалось открыть управление подпиской")}
 }
 if(path==="/api/entitlements"&&method==="GET"){
  const row=await env.DB.prepare("SELECT plan_key,status,current_period_end FROM subscriptions WHERE user_id=? AND status IN ('active','trialing') AND (current_period_end IS NULL OR current_period_end>?) ORDER BY updated_at DESC LIMIT 1").bind(user.id,iso()).first();
  const plan=user.role==="owner"?"owner":(row?.plan_key||"free");
  return json({ok:true,plan,message_limit_per_day:plan==="owner"?null:plan==="pro"?1000:plan==="plus"?250:50,rate_limit_per_minute:plan==="owner"?null:plan==="pro"?60:plan==="plus"?35:20});
 }
 if(path==="/api/billing/me"&&method==="GET"){
  const row=await env.DB.prepare("SELECT plan_key,status,current_period_end,cancel_at_period_end FROM subscriptions WHERE user_id=? ORDER BY updated_at DESC LIMIT 1").bind(user.id).first();
  return json({ok:true,subscription:row||null});
 }
 if(path==="/api/admin/billing"&&method==="GET"){
  if(!isOwner(user))return fail(403,"Только владелец");
  const [subs,revenue,tx,payouts]=await Promise.all([
   env.DB.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE status IN ('active','trialing')").first(),
   env.DB.prepare("SELECT COALESCE(SUM(amount_paid),0) AS total FROM billing_transactions WHERE status='paid'").first(),
   env.DB.prepare("SELECT amount_paid,currency,status,paid_at,stripe_invoice_id FROM billing_transactions ORDER BY created_at DESC LIMIT 50").all(),
   env.DB.prepare("SELECT amount,currency,status,arrival_date,failure_code,stripe_payout_id FROM billing_payouts ORDER BY updated_at DESC LIMIT 30").all()
  ]);
  return json({ok:true,active_subscriptions:subs?.n||0,gross_paid_minor:revenue?.total||0,currency:"EUR",transactions:tx.results,payouts:payouts.results,payout_management_url:"https://dashboard.stripe.com/balances/overview"});
 }
 return null;
}
