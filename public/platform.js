(() => {
 "use strict";
 const API="https://tabi.mrmalyuskinyt.workers.dev";
 const $=id=>document.getElementById(id);
 const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n};
 let owner=false,active="news",me=null;
 const labels={positive:"Хороший отзыв",negative:"Плохой отзыв",bug:"Ошибка в игре/сервисе",suggestion:"Предложение",question:"Вопрос",other:"Другое"};
 async function api(path,options={}) {
  const r=await fetch(API+path,{...options,credentials:"include",headers:{"content-type":"application/json",...(options.headers||{})}});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.error||"Ошибка запроса");
  return d;
 }
 function add(parent,tag,cls,text){const n=el(tag,cls,text);parent.append(n);return n}
 function itemList(parent,rows,empty) {
  parent.replaceChildren();
  if(!rows?.length){add(parent,"div","platform-empty",empty);return}
  for(const row of rows){
   const card=add(parent,"article","platform-item");
   const head=add(card,"div","platform-row");
   add(head,"span","platform-pill",labels[row.category]||row.category||"Объявление");
   if(row.status)add(head,"span","platform-meta",row.status);
   add(card,"h3","",row.title||"");
   add(card,"p","",row.body||"");
   add(card,"div","platform-meta",row.display_name?row.display_name+" · ":""+(row.email?row.email+" · ":"")+new Date(row.created_at).toLocaleString());
   if(row.id&&owner&&active==="moderation"&&row.status==="pending"){
    const actions=add(card,"div","platform-row");
    const ok=add(actions,"button","platform-action primary","Одобрить");
    const no=add(actions,"button","platform-action platform-danger","Отклонить");
    ok.onclick=()=>moderate(row.id,"approved");no.onclick=()=>moderate(row.id,"rejected");
   }
  }
 }
 async function moderate(id,status){
  try{await api("/api/admin/feedback/"+id,{method:"PATCH",body:JSON.stringify({status})});await loadModeration()}
  catch(e){alert(e.message)}
 }
 function section(id){return $("platform-content").querySelector('[data-section="'+id+'"]')}
 async function loadNews(){
  const target=section("news");target.replaceChildren();
  if(owner){
   const card=add(target,"section","platform-card");
   add(card,"h3","","Опубликовать Admin Event");
   const form=add(card,"form","platform-form");form.innerHTML='<input name="title" maxlength="100" placeholder="Заголовок объявления" required><textarea name="body" maxlength="2000" placeholder="Сообщение для всех пользователей" required></textarea><button class="platform-action primary" type="submit">Опубликовать для всех</button>';
   form.onsubmit=async e=>{e.preventDefault();const f=new FormData(form);try{await api("/api/super-saturday",{method:"POST",body:JSON.stringify({title:f.get("title"),body:f.get("body")})});form.reset();await loadNews()}catch(err){alert(err.message)}};
  }
  const data=await api("/api/announcements");
  add(target,"h3","","Объявления для всех");
  itemList(add(target,"div","platform-list"),data.announcements.map(x=>({...x,category:"📣 Super Saturday"})),"Пока нет объявлений.");
 }
 async function loadFeedback(){
  const target=section("feedback");target.replaceChildren();
  const card=add(target,"section","platform-card");add(card,"h3","","Оставить отзыв");
  add(card,"p","platform-muted","Отзыв сначала проверяется фильтром и владельцем. Публично он появится только после одобрения.");
  const form=add(card,"form","platform-form");form.innerHTML='<textarea name="body" maxlength="1200" placeholder="Опиши впечатление, предложение или ошибку. Без оскорблений и ссылок." required></textarea><button class="platform-action primary" type="submit">Отправить на проверку</button><div class="platform-muted" aria-live="polite"></div>';
  form.onsubmit=async e=>{e.preventDefault();const msg=form.querySelector("div");try{const d=await api("/api/feedback",{method:"POST",body:JSON.stringify({body:new FormData(form).get("body")})});msg.textContent=d.message+" Категория: "+(labels[d.category]||d.category);form.reset()}catch(err){msg.textContent=err.message}};
  const data=await api("/api/feedback");add(target,"h3","","Опубликованные отзывы");
  itemList(add(target,"div","platform-list"),data.feedback,"Пока нет опубликованных отзывов.");
 }
 async function loadPlans(){
  const target=section("billing");target.replaceChildren();
  const meData=await api("/api/billing/me");
  const current=meData.subscription;
  const summary=add(target,"section","platform-card");add(summary,"h3","","Моя подписка");
  add(summary,"p","platform-muted",current?((current.plan_key||"").toUpperCase()+" · "+current.status+" · до "+(current.current_period_end?new Date(current.current_period_end).toLocaleDateString():"—")):"Активной подписки пока нет.");
  const actions=add(summary,"div","platform-row");
  const manage=add(actions,"button","platform-action","Управлять подпиской");
  manage.onclick=async()=>{try{const d=await api("/api/billing/portal",{method:"POST",body:"{}"});location.href=d.url}catch(e){alert(e.message)}};
  const data=await api("/api/billing/plans");
  add(target,"h3","","Тарифы Tabi");
  const grid=add(target,"div","platform-stats");
  for(const plan of data.plans){
   const card=add(grid,"article","platform-stat");add(card,"h3","",plan.label);
   for(const f of plan.features)add(card,"p","platform-muted","• "+f);
   const button=add(card,"button","platform-action primary",plan.available?"Оформить подписку":"Скоро будет доступно");
   button.disabled=!plan.available;
   button.onclick=async()=>{try{const d=await api("/api/billing/checkout",{method:"POST",body:JSON.stringify({plan:plan.key})});location.href=d.url}catch(e){alert(e.message)}};
  }
  add(target,"p","platform-muted","Оплата проходит на защищённой странице платёжного провайдера. Tabi не хранит данные банковских карт.");
 }
 async function loadModeration(){
  const target=section("moderation");target.replaceChildren();
  const data=await api("/api/admin/feedback");
  add(target,"h3","","Очередь отзывов");
  itemList(add(target,"div","platform-list"),data.feedback,"Новых отзывов нет.");
 }
 async function loadOwnerBilling(){
  const target=section("owner");target.replaceChildren();
  const data=await api("/api/admin/billing");
  const stats=add(target,"div","platform-stats");
  add(stats,"div","platform-stat","Активные подписки").append(el("strong","",String(data.active_subscriptions)));
  add(stats,"div","platform-stat","Оплачено, всего").append(el("strong","",new Intl.NumberFormat("de-DE",{style:"currency",currency:"EUR"}).format(data.gross_paid_minor/100)));
  add(stats,"div","platform-stat","Выплаты").append(el("strong","",String(data.payouts.length)));
  const link=add(target,"a","platform-action primary","Открыть выплаты в Stripe Dashboard");link.href=data.payout_management_url;link.target="_blank";link.rel="noopener noreferrer";
  add(target,"h3","","Последние платежи");
  const tx=add(target,"div","platform-list");
  itemList(tx,data.transactions.map(x=>({category:"Платёж",title:new Intl.NumberFormat("de-DE",{style:"currency",currency:(x.currency||"EUR").toUpperCase()}).format(x.amount_paid/100),body:x.status,created_at:x.paid_at||""})),"Платежей пока нет.");
  add(target,"h3","","Последние выплаты");
  itemList(add(target,"div","platform-list"),data.payouts.map(x=>({category:"Выплата",title:new Intl.NumberFormat("de-DE",{style:"currency",currency:(x.currency||"EUR").toUpperCase()}).format(x.amount/100),body:x.status+(x.failure_code?" · "+x.failure_code:""),created_at:x.arrival_date||""})),"Выплаты ещё не поступали.");
 }
 async function renderTab(tab){
  active=tab;
  for(const b of $("platform-tabs").querySelectorAll("button"))b.setAttribute("aria-selected",String(b.dataset.tab===tab));
  for(const s of $("platform-content").querySelectorAll("[data-section]"))s.hidden=s.dataset.section!==tab;
  try{
   if(tab==="news")await loadNews();if(tab==="feedback")await loadFeedback();if(tab==="billing")await loadPlans();
   if(tab==="moderation")await loadModeration();if(tab==="owner")await loadOwnerBilling();
  }catch(e){section(tab).replaceChildren(el("div","platform-empty",e.message))}
 }
 async function open(){
  $("platform-backdrop").hidden=false;
  try{const d=await api("/api/me");me=d.user;owner=me.role==="owner";
   $("platform-tabs").replaceChildren();
   const tabs=[["news","Super Saturday"],["feedback","Отзывы"],["billing","Подписка"]];
   if(owner)tabs.push(["moderation","Модерация"],["owner","Владелец"]);
   for(const [key,label] of tabs){const b=add($("platform-tabs"),"button","",label);b.dataset.tab=key;b.onclick=()=>renderTab(key)}
   $("platform-content").replaceChildren();
   for(const [key] of tabs){const s=add($("platform-content"),"section","platform-section");s.dataset.section=key;s.hidden=true}
   await renderTab("news");
  }catch(e){$("platform-content").replaceChildren(el("div","platform-empty",e.message))}
 }
 function init(){
  const head=document.querySelector(".chat-head");if(!head||$("platform-open"))return;
  const button=el("button","ghost-btn settings-btn","Платформа");button.id="platform-open";button.type="button";button.onclick=open;head.append(button);
  const backdrop=add(document.body,"div","platform-backdrop");backdrop.id="platform-backdrop";backdrop.hidden=true;
  const panel=add(backdrop,"section","platform-panel");panel.setAttribute("role","dialog");panel.setAttribute("aria-modal","true");panel.setAttribute("aria-label","Платформа Tabi");
  const top=add(panel,"header","platform-head");const title=add(top,"div","");
  add(title,"h2","","Платформа Tabi");add(title,"p","platform-muted","Объявления, отзывы, подписки и управление владельца.");
  const close=add(top,"button","platform-close","×");close.type="button";close.onclick=()=>backdrop.hidden=true;
  const tabs=add(panel,"nav","platform-tabs");tabs.id="platform-tabs";
  const content=add(panel,"div","platform-section");content.id="platform-content";
  backdrop.addEventListener("click",e=>{if(e.target===backdrop)backdrop.hidden=true});
  document.addEventListener("keydown",e=>{if(e.key==="Escape")backdrop.hidden=true});
 }
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();
