// Deterministic multilingual retrieval for Tabi's owner-curated knowledge.
// This is transparent lexical/concept matching, not a pretrained neural model.
const STOP_WORDS = new Set((
  "а без бы был была были было быть в вам вас весь во все где да для до его ее если есть еще же за здесь и из или им их к как когда кто ли мне может мы на надо наш не него нее нет ни но о об один она они оно от по под при про с со так там то ты у уже что чтобы это я " +
  "how do i create make generate erstellen generieren machen сделать создать funktioniert" +
  " " +
  "the a an and are as at be been but by for from had has have he her him his i in into is it me my of on or our she that their them there these they this to was we were what when where which who will with you your " +
  "der die das den dem des ein eine einer eines einem einen und oder aber auch als auf aus bei bis durch für gegen im in ist mit nach nicht noch nur ohne über um unter vom von vor zu zum zur ich du er sie es wir ihr man was wie wo wer wann warum"
).split(/\s+/));

const CONCEPT_GROUPS = [
  ["искусственный интеллект", "ии", "нейросеть", "нейросети", "нейросетях", "нейросетей", "нейронная сеть", "нейронные сети", "ai", "artificial intelligence", "neural network", "neuronales netzwerk", "neuronale netze", "ki", "künstliche intelligenz", "kuenstliche intelligenz"],
  ["изображение", "картинка", "фото", "рисунок", "генерация изображений", "image", "picture", "photo", "bild", "foto"],
  ["видео", "ролик", "клип", "video", "clip", "film"],
  ["музыка", "песня", "мелодия", "композиция", "music", "song", "melody", "musik", "lied"],
  ["память", "запоминание", "воспоминание", "memory", "remember", "gedächtnis", "gedaechtnis", "erinnerung"],
  ["ошибка", "баг", "неисправность", "сбой", "error", "bug", "fehler", "störung", "stoerung"],
  ["программирование", "код", "разработка", "программист", "programming", "coding", "development", "programmierung", "code"],
  ["поиск", "найти", "искать", "поисковик", "search", "find", "suche", "suchen"],
  ["обучение", "учёба", "учеба", "изучение", "тренировка", "learning", "training", "lernen", "ausbildung"],
  ["безопасность", "защита", "конфиденциальность", "security", "privacy", "sicherheit", "datenschutz"],
  ["цена", "стоимость", "price", "cost", "preis", "kosten"],
  ["владелец", "администратор", "owner", "admin", "inhaber", "administrator"]
];

function normalizeText(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/ё/g, "е")
    .replace(/[ä]/g, "ae").replace(/[ö]/g, "oe").replace(/[ü]/g, "ue").replace(/ß/g, "ss")
    .replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}
function stemToken(token) {
  let word = token;
  if (/^[а-я]+$/u.test(word)) word = word.replace(/(иями|ями|ами|ого|его|ому|ему|ыми|ими|ая|яя|ое|ее|ые|ие|ую|юю|ах|ях|ов|ев|ам|ям|ом|ем|ой|ей|ия|ья|ье|ью|ь|ы|и|а|я|у|ю|е|о)$/u, "");
  else if (/^[a-z]+$/u.test(word)) word = word.replace(/(ingly|edly|ments|ment|ation|ations|ing|ers|ies|ied|ed|es|s)$/u, "");
  return word.length >= 2 ? word : token;
}
function tokenize(value) {
  return normalizeText(value).split(" ").filter((w) => w.length > 1 && !STOP_WORDS.has(w)).map(stemToken);
}
const conceptLookup = new Map();
for (const group of CONCEPT_GROUPS) {
  const members = new Set(group.flatMap((phrase) => normalizeText(phrase).split(" ").filter(Boolean).map(stemToken)));
  for (const member of members) if (!conceptLookup.has(member)) conceptLookup.set(member, members);
}
function expandToken(token) {
  return conceptLookup.get(token) || new Set([token]);
}
function dice(a, b) {
  if (a === b) return 1;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return 0;
  const grams = (s) => { const out = new Map(); for (let i=0;i<s.length-1;i++){const g=s.slice(i,i+2);out.set(g,(out.get(g)||0)+1);} return out; };
  const x=grams(a), y=grams(b); let overlap=0,total=0;
  for(const n of x.values()) total+=n;
  for(const n of y.values()) total+=n;
  for(const [g,n] of x) overlap+=Math.min(n,y.get(g)||0);
  return total ? 2*overlap/total : 0;
}
function fieldTokens(card) {
  return { title:new Set(tokenize(card.title)), keywords:new Set(tokenize(card.keywords)), content:new Set(tokenize(card.content)) };
}
export function rankKnowledgeCards(query, cards, options = {}) {
  const terms=[...new Set(tokenize(query))];
  if(!terms.length || !Array.isArray(cards) || !cards.length) return [];
  const docs=cards.map(card=>({card,fields:fieldTokens(card)}));
  const results=[];
  for(const doc of docs){
    let score=0, matched=0; const matchedTerms=[];
    for(const term of terms){
      const variants=expandToken(term); let best=0,bestField="";
      for(const [field,weight] of [["title",4.6],["keywords",3.8],["content",1.0]]){
        let fieldBest=0;
        for(const candidate of doc.fields[field]){
          let similarity=variants.has(candidate)?1:0;
          if(!similarity) for(const variant of variants) similarity=Math.max(similarity,dice(variant,candidate));
          fieldBest=Math.max(fieldBest,similarity);
        }
        if(fieldBest*weight>best){best=fieldBest*weight;bestField=field;}
      }
      if(best>0){matched++;score+=best;matchedTerms.push({term,field:bestField});}
    }
    const nq=normalizeText(query), title=normalizeText(doc.card.title), keywords=normalizeText(doc.card.keywords);
    if(title && nq.includes(title)) score+=5;
    if(keywords && keywords.length>2 && nq.includes(keywords)) score+=2;
    const coverage=matched/terms.length;
    results.push({card:doc.card,score:score/Math.sqrt(terms.length),coverage,matchedTerms});
  }
  return results.filter(x=>x.coverage>=(options.minCoverage??0.5) && x.score>=(options.minScore??1.6))
    .sort((a,b)=>b.score-a.score || b.coverage-a.coverage).slice(0,options.limit??5);
}
export function findBestKnowledgeCard(query,cards,options={}) {
  const ranked=rankKnowledgeCards(query,cards,{...options,limit:2});
  if(!ranked.length) return null;
  if(ranked.length>1 && ranked[0].score-ranked[1].score<(options.minMargin??0.15) && ranked[0].coverage===ranked[1].coverage) return null;
  return ranked[0];
}
