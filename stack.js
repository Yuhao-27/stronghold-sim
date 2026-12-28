// 叠层预估：把特质原文解析成“何时、触发几次、给谁加几层、上限多少”，再逐回合累计。
// 只依赖传入的数据，不碰页面，方便单独测试。
window.STACK = (() => {
"use strict";
const names = s => [...s.matchAll(/【([^】]+)】/g)].map(m => m[1]);

// 触发次数的种类：sure = 只要上场（或按填写的运营次数）就一定触发；其余靠估计
const TRIG = [
  ["cast",     /每次开启技能|开启技能时/, "开启技能"],
  ["allDeploy",/我方干员部署/, "范围内我方干员部署"],
  ["freeze",   /进入冻结|陷入冻结|敌人冻结/, "敌人被冻结"],
  ["fear",     /陷入恐惧/, "敌人陷入恐惧"],
  ["burst",    /元素损伤爆发/, "敌人元素爆发"],
  ["stun",     /沉睡或眩晕/, "周围有人沉睡/眩晕"],
  ["killArea", /攻击范围内每有一名敌人被击倒/, "范围内敌人被击倒"],
  ["killAny",  /每击倒一名敌人或我方干员/, "自己击倒单位"],
  ["kill",     /每击倒一名敌人/, "自己击倒敌人"],
  ["down",     /自身被击倒或与傀儡/, "被击倒/换傀儡"],
  ["summon",   /被击倒时召唤整备区/, "被击倒并召唤整备区干员"],
  ["alive",    /每有一名存活的我方干员/, "战斗结束时存活的干员"],
  ["deploy",   /部署时/, "部署"],
  ["acq",      /每获得过一名干员/, "本回合获得的干员"],
  ["refresh1", /首次主动刷新/, "本回合首次主动刷新"],
  ["refresh",  /每进行过1次刷新/, "本回合刷新"],
  ["spend",    /每消耗3资金/, "每消耗 3 资金"],
  ["row",      /同一行每有1名干员/, "同一行的干员"],
  ["equipped", /每有一名携带装备的干员/, "携带装备的干员"],
  ["tiers",    /每有一名不同阶的【/, "不同阶的同盟约干员"],
  ["bench",    /整备区每有一名干员/, "整备区干员"],
];
const SURE = new Set(["once","acq","refresh1","refresh","spend","row","equipped","tiers","bench","deploy","sell"]);
const TIMES = {"进入休整期时":"enter","休整期开始时":"enter","休整期结束时":"prep","刷新时":"prep","战斗开始时":"battle","战斗中":"battle","战斗结束时":"battle","获得时":"gain"};

// 解析一条特质；返回效果数组。看不懂的叠层文本返回 {k:"unknown"}
function parse(text){
  const out = [], bench = /此干员在整备区也生效/.test(text || "");
  let times = ["battle"];
  (text || "").replace(/；(?=<)/g, " / ").split(" / ").forEach(seg0 => {
    let seg = seg0.trim(), tags = [], m;
    while ((m = seg.match(/^<([^>]+)>\s*/))){ tags.push(m[1]); seg = seg.slice(m[0].length); }
    if (tags.length) times = [...new Set(tags.map(t => TIMES[t]).filter(Boolean))];
    const put = x => times.forEach(at => out.push({at, bench, ...x}));
    if (/每叠加\d+层/.test(seg) || !/层/.test(seg)){
      if (/触发身前(一|两)格的其他干员的“获得时”/.test(seg)) put({k:"regain", front:/两格/.test(seg) ? 2 : 1});
      if (/身前一格干员若为“休整期结束时”特质/.test(seg)) out.push({at:"prep", k:"copy", front:1});
      return;
    }
    if ((m = seg.match(/转化(\d+)层【乌萨斯】临时层数/))) return put({k:"convert", n:+m[1], per:/每有一名【乌萨斯】/.test(seg)});
    if ((m = seg.match(/【乌萨斯】临时层数\+(\d+)/))) return put({k:"temp", n:+m[1]});
    if ((m = seg.match(/临时层数提升至(\d+)层；[^；]*提升至(\d+)层/))) return put({k:"tempRate", n:+m[1], n6:+m[2]});
    if ((m = seg.match(/叠层上限\+(\d+)(%?)/))) return put({k:"cap", n:+m[1], pct:!!m[2],
      to:/身前一格/.test(seg) ? "front" : /相同盟约/.test(seg) ? "share" : "near", bonds:names(seg), front:/身前一格/.test(seg) ? 1 : 0});
    if ((m = seg.match(/身前一格干员提升盟约层数时，每次提升的层数额外\+(\d+)/))) return put({k:"amp", n:+m[1], front:1});
    const tr = (TRIG.find(t => t[1].test(seg)) || ["once"])[0];
    const capOf = rest => { const c = rest.match(/^（[^（）]*?至多叠加(\d+)层）/); return c ? +c[1] : 0; };
    const active = /已激活/.test(seg), found = [];
    // 华法琳：让身前一格干员获得“开启技能时叠层”
    if ((m = seg.match(/使身前一格干员获得特质“<开启技能时>使自身已激活的盟约层数\+(\d+)（每回合至多叠加(\d+)层）/)))
      return put({k:"add", to:"front", front:1, tr:"cast", trOf:"front", n:+m[1], cap:+m[2], active:true});
    if ((m = seg.match(/((?:【[^】]+】)+)叠加等同于场上所有干员售出价格(2倍)?的层数/)))
      return put({k:"add", to:"list", bonds:names(m[1]), tr:"sell", n:m[2] ? 2 : 1, cap:capOf(seg.slice(m.index + m[0].length)), active});
    if ((m = seg.match(/身前一格干员已激活的盟约叠加等同于其售出价格(2倍)?的层数/)))
      return put({k:"add", to:"self+front", front:1, tr:"ownSell", n:m[1] ? 2 : 1, cap:0, active});
    if ((m = seg.match(/等同于当前调度中心等级(两倍)?的((?:【[^】]+】)+)层数/)))
      return put({k:"add", to:"list", bonds:names(m[2]), tr:"once", lv:true, n:m[1] ? 2 : 1, cap:0, active});
    for (const x of seg.matchAll(/((?:【[^】]+】)+)(?:盟约)?层数\+(\d+)/g)){
      const rest = seg.slice(x.index + x[0].length);
      found.push({to:"list", bonds:names(x[1]), n:+x[2], cap:capOf(rest), grow:/^（每次触发后升级/.test(rest)});
    }
    const g = (re, to, extra) => { const x = !found.length && seg.match(re); if (x) found.push({to, n:+x[1], cap:capOf(seg.slice(x.index + x[0].length)), ...extra}); };
    g(/层数最多的盟约层数\+(\d+)/, "max");
    g(/已激活的附加盟约层数\+(\d+)/, "sub");
    g(/已激活的核心盟约层数\+(\d+)/, "core");
    g(/整备区每名干员已激活的盟约层数\+(\d+)/, "benchUnits");
    g(/自身及?以?及身前一格干员已激活的盟约层数\+(\d+)/, "self+front", {front:1});
    g(/自身及身后一格干员已激活的盟约层数\+(\d+)/, "self+front", {front:1, back:true});
    g(/自身及被召唤干员已激活的盟约层数\+(\d+)/, "self+summon");
    g(/自身(?:所属|已激活的?)盟约层数\+(\d+)/, "self");
    g(/自身已激活的盟约层数\+(\d+)/, "self");
    if (!found.length) return put({k:"unknown", text:seg});
    // “每名干员每回合至多”已由 capOf 读出；荒芜拉普兰德精锐：所有【叙拉古】干员都有这个效果
    const all = seg.match(/^所有【([^】]+)】干员每击倒/);
    found.forEach(f => put({k:"add", tr, active, ...(all ? {shareAll:all[1]} : {}), ...f}));
  });
  return out;
}

const trigLabel = tr => ({once:"固定触发", sell:"场上干员售价合计", ownSell:"按自身售价"})[tr] || (TRIG.find(t => t[0] === tr) || [,, tr])[2];
const lvAt = r => Math.min(6, 1 + Math.floor((r - 1) / 2));   // 调度中心等级：每 2 回合升 1 级（估）

// cfg: {first, last, base, acq, refresh, spend, row, ov, front, enemies(r), secs(r), strat}
// boardAt(r): {key, field:[U], bench:[U], level(b), total(b), core:Set, sub:Set, uses:Set}
//   U = {id, name, tier(1~6), elite, bonds:[], fx:[], fx0:[](初始特质), rec(推荐信层数), sup(补剂临时层数), casts(sec), share(伤害占比), eq}
function run(cfg, boardAt){
  const fast = !!cfg.fast, MODES = fast ? ["ex"] : ["lo","ex","hi"], L = {}, rows = [], srcs = {}, warn = new Set();
  MODES.forEach(m => L[m] = {...(cfg.base || {})});
  const temp = {lo:0, ex:0, hi:0}, had = new Map(), fronts = {}, grown = {}, sold = {};
  const note = (key, o, m, v, b) => { if (fast) return; const s = srcs[key] = srcs[key] || {key, ...o, tot:{lo:0, ex:0, hi:0}, by:{}, cnt:[]}; s.tot[m] += v; if (m === "ex") s.by[b] = (s.by[b] || 0) + v; return s; };
  const kills = r => Math.max(0, cfg.enemies(r));
  const sell = u => (/^(铸铁)$/.test(u.name) ? 2 : u.name === "温蒂" ? 3 : 1) * (u.elite ? 2 : 1) + (sold[u.id] || 0);

  for (let r = cfg.first; r <= cfg.last; r++){
    const boss = r === cfg.last, B = boardAt(r), P = r > cfg.first ? boardAt(r - 1) : null, before = {...L.ex};
    // 估计某种触发在这一回合的次数：[次数, 是否必定]
    const count = (e, u, Bd) => {
      const ov = cfg.ov[u.name];
      if (ov !== undefined && ov !== "" && e.at === "battle" && e.tr !== "once") return [Math.max(0, +ov || 0), true];
      const n = Bd.field.length, o = e.trOf === "front" ? frontOf(e, u, Bd)[0] : u, K = kills(r);
      const v = {
        once:() => 1, cast:() => o ? o.casts(cfg.secs(r)) : 0, deploy:() => 1, allDeploy:() => Math.max(0, n - 1) / 2,
        freeze:() => K * .5, fear:() => K * .5, burst:() => K * .5, stun:() => K * .5, killArea:() => K * .6,
        kill:() => K * u.share, killAny:() => K * u.share, down:() => 2, summon:() => Bd.bench.some(x => x.bonds.some(b => b === "卡西米尔" || b === "突袭")) ? 1 : 0,
        alive:() => n * .8, acq:() => +cfg.acq || 0, refresh:() => +cfg.refresh || 0, refresh1:() => +cfg.refresh > 0 ? 1 : 0, spend:() => Math.floor((+cfg.spend || 0) / 3),
        row:() => Bd.geo ? Bd.geo.row(u) : Math.min(n, +cfg.row || 0), equipped:() => Bd.field.filter(x => x.eq > 0).length, bench:() => Bd.bench.length,
        tiers:() => new Set(Bd.field.filter(x => x.bonds.includes("维多利亚")).map(x => x.tier || x.id)).size,
        sell:() => Bd.field.reduce((a, x) => a + sell(x), 0), ownSell:() => sell(u),
      }[e.tr];
      return [v ? v() : 1, SURE.has(e.tr) || e.tr === "ownSell"];
    };
    const act = (Bd, b) => Bd.level(b) > 0 && Bd.uses.has(b);
    const bondsOf = (us, Bd, needActive) => [...new Set(us.flatMap(x => x.bonds))].filter(b => Bd.uses.has(b) && (!needActive || Bd.level(b) > 0));
    // 朝向的那一格：玩家指定优先，否则挑收益最大的队友
    const wt = bs => cfg.want && cfg.want.size ? bs.reduce((a, b) => a + (cfg.want.has(b) ? 1 : .01), 0) : bs.length;   // 有目标盟约时只看目标
    const worth = (e, u, x, Bd) => {
      const own = new Set(bondsOf([u], Bd, true)), ab = bondsOf([x], Bd, true), on = f => wt(f.bonds ? f.bonds.filter(b => act(Bd, b)) : ab);
      if (e.k === "regain") return x.fx.filter(f => f.at === "gain" && f.k === "add").reduce((a, f) => a + f.n * wt(f.bonds || ab), 0);
      if (e.k === "copy") return x.fx.filter(f => f.at === "prep" && f.k === "add").reduce((a, f) => a + count(f, x, Bd)[0] * f.n * on(f), 0);
      const inB = x.fx.filter(f => f.at === "battle" && f.k === "add");
      if (e.k === "amp") return inB.reduce((a, f) => a + Math.min(count(f, x, Bd)[0], f.cap ? Math.ceil(f.cap / f.n) : 99) * on(f), 0);
      if (e.k === "cap") return e.bonds.some(b => x.bonds.includes(b)) ? inB.reduce((a, f) => a + f.cap * on(f), 0) : 0;
      if (e.trOf === "front") return wt(ab) * Math.min(e.cap / e.n, x.casts(cfg.secs(r)));
      return wt(ab.filter(b => !own.has(b)));
    };
    const frontOf = (e, u, Bd) => {
      if (Bd.geo) return Bd.geo.front(u, e.front, !!e.back);
      const pick = cfg.front[u.name];
      if (pick === "-") return [];
      const cand = Bd.field.filter(x => x !== u);
      const res = pick && cand.some(x => x.name === pick) ? [cand.find(x => x.name === pick)] : [];
      const rest = cand.filter(x => !res.includes(x)).map(x => [x, worth(e, u, x, Bd)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).map(x => x[0]);
      while (res.length < e.front && rest.length && !(pick && res.length)) res.push(rest.shift());
      fronts[u.name] = {auto:!pick, names:res.map(x => x.name), back:!!e.back};
      return res;
    };
    const capOf = (e, u, Bd) => {
      if (!e.cap || e.at !== "battle") return e.cap || Infinity;
      let pct = 0, flat = 0;
      Bd.field.forEach(x => x.fx.forEach(f => { if (f.k !== "cap") return;
        const hit = f.to === "near" ? x !== u && (!Bd.geo || Bd.geo.near(x, u)) : f.to === "share" ? x !== u && x.bonds.some(b => u.bonds.includes(b)) : (x === u || frontOf(f, x, Bd).includes(u)) && f.bonds.some(b => u.bonds.includes(b));
        if (hit) f.pct ? pct += f.n : flat += f.n; }));
      return e.cap * (1 + pct / 100) + flat;
    };
    const targets = (e, u, Bd) => {
      const pickActive = s => [...s].filter(b => act(Bd, b));
      switch (e.to){
        case "list": return e.bonds.filter(b => Bd.uses.has(b) && (!e.active || Bd.level(b) > 0));
        case "self": return bondsOf([u], Bd, e.active);
        case "front": return bondsOf(frontOf(e, u, Bd), Bd, true);
        case "self+front": return bondsOf([u, ...frontOf(e, u, Bd)], Bd, true);
        case "self+summon": return bondsOf([u, ...Bd.bench.filter(x => x.bonds.some(b => b === "卡西米尔" || b === "突袭")).slice(-1)], Bd, true);
        case "core": return pickActive(Bd.core);
        case "sub": return pickActive(Bd.sub);
        case "benchUnits": return Bd.bench.flatMap(x => bondsOf([x], Bd, true));   // 每名干员各算一次
        case "max": { const a = pickActive(Bd.uses); return a.length ? [a.reduce((p, b) => (L.ex[b] || 0) > (L.ex[p] || 0) ? b : p)] : []; }
      }
      return [];
    };
    const give = (e, u, Bd, o = {}) => {
      if (e.k === "unknown"){ warn.add(`${u.name}：${e.text}`); return; }
      if (e.k !== "add") return;
      const users = e.shareAll ? Bd.field.filter(x => x.bonds.includes(e.shareAll)) : [u];
      let [n, sure] = count(e, u, Bd);
      if (e.shareAll && !(cfg.ov[u.name] !== undefined && cfg.ov[u.name] !== "")) n = kills(r) * users.reduce((a, x) => a + x.share, 0);
      const per = e.n * (e.lv ? lvAt(r) : 1), cap = capOf(e, u, Bd), times = o.times || 1;
      const amp = e.at === "battle" ? Bd.field.reduce((a, x) => a + x.fx.filter(f => f.k === "amp" && frontOf(f, x, Bd).includes(u)).reduce((s, f) => s + f.n, 0), 0) : 0;
      const tgt = targets(e, u, Bd);
      MODES.forEach(m => {
        const t = m === "lo" && !sure ? 0 : m === "hi" && !sure && cap < Infinity ? Math.max(n, cap / per) : n;
        let v = Math.min(cap, per * t) * times;
        if (e.grow){ const g = grown[m + u.id] = grown[m + u.id] || {k:0}; v = 0; for (let i = 0; i < times; i++) v += Math.min(e.cap, ++g.k); }
        const eff = amp && v > 0 ? Math.min(t, Math.ceil(cap / per)) * amp : 0;
        tgt.forEach(b => { const add = v + eff; if (!add) return;
          L[m][b] = (L[m][b] || 0) + add;
          note(u.name + "|" + (o.tag || e.at) + "|" + e.tr, {name:u.name, tier:u.tier, at:o.tag || e.at, tr:e.tr, sure, via:o.via}, m, add, b); });
      });
      const s = !fast && srcs[u.name + "|" + (o.tag || e.at) + "|" + e.tr]; if (s && !s.cnt.some(c => c[0] === r)) s.cnt.push([r, n]);
    };
    const flat = (key, o, Bd, b, v, sure = true) => { if (v && act(Bd, b)) MODES.forEach(m => { const x = m === "lo" && !sure ? 0 : v; L[m][b] = (L[m][b] || 0) + x; note(key, {sure, ...o}, m, x, b); }); };
    const gainTimes = Bd => m => !(Bd.level("投资人") > 0) ? 1 : (L[m]["投资人"] || 0) >= 100 ? 3 : 2;

    // 1 进入休整期（上一回合的站位）
    if (P){
      P.field.concat(P.bench.map(u => ({...u, inBench:true}))).forEach(u => u.fx.forEach(e => {
        if (e.at !== "enter" || (u.inBench && !e.bench)) return;
        if (e.k === "regain") frontOf(e, u, P).forEach(x => x.fx.forEach(f => f.at === "gain" && give(f, x, P, {times:gainTimes(P)("ex"), tag:"regain", via:u.name})));
        else give(e, u, P); }));
      const conv = P.field.reduce((a, u) => a + u.fx.filter(e => e.k === "convert").reduce((s, e) => s + e.n * (e.per ? P.field.filter(x => x.bonds.includes("乌萨斯")).length : 1), 0), 0);
      if (P.uses.has("乌萨斯")) MODES.forEach(m => { const v = Math.min(conv, temp[m]); if (v){ L[m]["乌萨斯"] = (L[m]["乌萨斯"] || 0) + v; note("临时层数转化", {name:"乌萨斯临时层数转为固定", at:"enter", tr:"conv", sure:false}, m, v, "乌萨斯"); } });
      MODES.forEach(m => temp[m] = 0);
    }
    // 2 本回合新上场的干员：“获得时”。精锐 = 先后拿到 2 名初始 + 1 次精锐
    const cur = B.field.concat(B.bench);
    cur.forEach(u => {
      const old = had.get(u.id) || 0, now = u.elite ? 2 : 1; if (now <= old) return; had.set(u.id, now);
      const times = gainTimes(B)("ex"), gain = (fx, k) => fx.forEach(e => e.at === "gain" && give(e, u, B, {times:times * k}));
      if (u.elite){ gain(u.fx0, old ? 1 : 2); gain(u.fx, 1); } else gain(u.fx, 1);
    });
    // 3 休整期结束
    const prepUnits = B.field.concat(B.bench.map(u => ({...u, inBench:true})));
    prepUnits.forEach(u => u.fx.forEach(e => {
      if (e.at !== "prep" || (u.inBench && !e.bench)) return;
      if (e.k === "copy") frontOf(e, u, B).forEach(x => x.fx.forEach(f => f.at === "prep" && give(f, u, B, {tag:"copy", via:x.name})));
      else give(e, u, B); }));
    B.field.forEach(u => { if (u.rec) bondsOf([u], B, true).forEach(b => flat("卫戍推荐信|" + u.name, {name:u.name, tier:u.tier, at:"prep", tr:"卫戍推荐信"}, B, b, u.rec)); });
    if (B.level("助力") > 0) [...B.uses].forEach(b => flat("盟约助力", {name:"【助力】盟约效果", at:"prep", tr:"bond"}, B, b, B.level("助力") >= 2 ? 4 : 2));
    if (cfg.strat === "条文修正" && r >= 4 && (r - 4) % 3 === 0){ const best = B.field.slice().sort((a, b) => bondsOf([b], B, true).length - bondsOf([a], B, true).length)[0];
      if (best) bondsOf([best], B, true).forEach(b => flat("策略条文修正", {name:"策略「条文修正」", at:"prep", tr:"strat"}, B, b, 9)); }
    B.field.forEach(u => { if (/^(宴|海沫)$/.test(u.name)){ const k = u.elite ? 2 : 1, max = (u.name === "宴" ? 3 : 4) * k; sold[u.id] = Math.min(max - k, (sold[u.id] || 0) + k); } });
    const ready = {lo:{...L.lo}, ex:{...L.ex}, hi:{...L.hi}};   // 开战前
    // 4 战斗：领袖轮战斗中不能叠层
    if (!boss){
      const eaten = B.geo && act(B, "阿戈尔") ? B.geo.eaten() : new Set();   // 被【阿戈尔】吞噬的干员这一场不再叠层
      B.field.forEach(u => !eaten.has(u) && u.fx.forEach(e => {
        if (e.at !== "battle") return;
        if (e.k === "temp" && act(B, "乌萨斯")) MODES.forEach(m => temp[m] += e.n);
        else give(e, u, B); }));
      if (act(B, "乌萨斯")){
        const tr = B.field.flatMap(u => u.fx.filter(e => e.k === "tempRate"))[0], six = B.level("乌萨斯") >= 2;
        const rate = tr ? (six ? tr.n6 : tr.n) : six ? 4 : 2, share = B.field.filter(u => u.bonds.includes("乌萨斯")).reduce((a, u) => a + u.share, 0);
        const sup = B.field.filter(u => u.bonds.includes("乌萨斯")).reduce((a, u) => Math.max(a, u.sup), 0);
        temp.ex += kills(r) * share * rate + sup; temp.hi += kills(r) * rate + sup;
      }
      const ag = B.field.filter(u => u.bonds.includes("阿戈尔")).length;
      if (act(B, "阿戈尔")){ const ov = cfg.ov["吞噬"], food = B.geo ? [...eaten].reduce((a, u) => a + (u.tier || 1), 0) : B.field.filter(u => !u.bonds.includes("阿戈尔")).map(u => u.tier || 1).sort((a, b) => a - b).slice(0, ag).reduce((a, x) => a + x, 0);
        const set = ov !== undefined && ov !== "", v = set ? Math.max(0, +ov || 0) : food;
        flat("吞噬", {name:"【阿戈尔】吞噬（被吞噬者等阶合计）", ovKey:"吞噬", at:"battle", tr:"eat", guess:food}, B, "阿戈尔", v, set); }
      if (cfg.strat === "重点监护"){ const lv = lvAt(r), k = lv >= 5 ? 3 : lv >= 3 ? 2 : 1, by = {}; B.field.forEach(u => u.tier && (by[u.tier] = by[u.tier] || []).push(u));
        Object.values(by).forEach(us => us.forEach(u => bondsOf([u], B, true).forEach(b => flat("策略重点监护", {name:"策略「重点监护」（随机，取平均）", at:"battle", tr:"strat"}, B, b, k / us.length, false)))); }
    }
    rows.push({r, boss, key:B.key, ready, end:{lo:{...L.lo}, ex:{...L.ex}, hi:{...L.hi}}, before, temp:{...temp}});
  }
  return {rows, final:rows.length ? rows[rows.length - 1].end : {lo:{}, ex:{}, hi:{}}, srcs:Object.values(srcs).sort((a, b) => b.tot.ex - a.tot.ex), fronts, warn:[...warn]};
}
// ===== 站位 =====
// 地图按 PRTS「战场一览」的常规场地图片抄录：5 行 × 9 列，左边是目标点，右边出怪。
// g 地面（远近都能放）  h 高台（只能放远程位）  f 围栏格（图片上看像地面，排位时靠后用）
// o 能放但有负面地形，尽量不用  . 不能放或看不准
const MAPS = {
  "01":["hhfggggg.","h.fg.ffg.","h.fg..fg.","..gg...gg","...hhhhh."],
  "02":["hhgggggg.","h.gffggg.","h.gffg...","..gggg..g","...hhhhh."],
  "03":["hh..fggg.","h....ghh.","h.hhggff.","..ggggggg","...hhhhh."],
  "04":["hh.......","h.fggogg.","h.fggogg.","..gg...gg","...hhhhh."],
  "05":["hh..ggg..","h...gfg..","h...g.g..","..ggg.ggg","...hhhhh."],
  "06":["hh....og.","h....fof.","h...ffof.","..ggggggg","...hhhhh."],
  "09":["hhgggggg.","h.gfggg..","h.g.g.g..","..ggg.ggg","...hhhhh."],
  "10":["hh.ggggg.","h..gfggg.","h..gfgfg.","..ggggf.g","...hhhhh."],
  "11":["hhfffggg.","h.ggggff.","h.g..ggg.","..ggggf.g","...hhhhh."],
  "12":["hhffggg..","h.ggg.gg.","h.ggg.f..","..gfggggg","...hhhhh."],
};
const DIRS = [[0,1],[-1,0],[0,-1],[1,0]], ARROW = ["→","↑","←","↓"];   // 0 右 1 上 2 左 3 下
// 由每人的格子和朝向得到相邻关系。at(u) → {r,c,d} 或空
function geoOf(field, at){
  const key = (r, c) => r * 20 + c, by = new Map(), P = new Map();
  field.forEach(u => { const p = at(u); if (p){ P.set(u, p); by.set(key(p.r, p.c), u); } });
  const front = (u, n, back) => { const p = P.get(u), out = []; if (!p) return out; const [dr, dc] = DIRS[back ? (p.d + 2) % 4 : p.d];
    for (let i = 1; i <= n; i++){ const x = by.get(key(p.r + dr * i, p.c + dc * i)); if (x) out.push(x); } return out; };
  return {front, near:(a, b) => { const p = P.get(a), q = P.get(b); return !!p && !!q && Math.abs(p.r - q.r) <= 1 && Math.abs(p.c - q.c) <= 1; },
    row:u => { const p = P.get(u); let n = 0; if (p) P.forEach(q => { if (q.r === p.r) n++; }); return n; },
    // 依次吞噬身前一格，靠左、靠上的先；已被吞噬的不再吞噬别人
    eaten:() => { const out = new Set(); [...P.keys()].filter(u => u.bonds.includes("阿戈尔")).sort((a, b) => P.get(a).c - P.get(b).c || P.get(a).r - P.get(b).r)
      .forEach(u => { if (out.has(u)) return; const x = front(u, 1)[0]; if (x && !out.has(x)) out.add(x); }); return out; }};
}
// 自动排位：直接按真实得分退火（叠层会连锁加成，逐条关系估值会漏）。
// 大部分移动是"贴到某人旁边并朝向对方"；相邻关系相同的摆法得分相同，用缓存省掉重算。
// score(geo) → 得分；field 里的 U 要有 melee（近战位）
function place(field, tiles, score, opt = {}){
  const n = field.length, cells = [], at = {};
  tiles.forEach((row, r) => [...row].forEach((t, c) => { if (t !== "." && t !== undefined){ at[r * 9 + c] = cells.length; cells.push({r, c, t}); } }));
  if (cells.length < n) return null;
  const has = f => field.map(u => u.fx.some(f));
  const fr = has(e => e.front && !e.back), bk = has(e => e.back), two = has(e => e.front === 2), nearU = has(e => e.k === "cap" && e.to === "near"), rowU = has(e => e.tr === "row"), ag = field.map(u => u.bonds.includes("阿戈尔"));
  const turn = field.map((_, i) => fr[i] || bk[i] || ag[i]), ok = (i, c) => c.t !== "h" || !field[i].melee;
  const taste = (i, c) => (c.t === "o" ? -30 : c.t === "f" ? -8 : 0) + (field[i].melee ? c.c * .5 : c.t === "h" ? 2 : 0) + (field[i].tank ? c.c * .5 : 0) - (field[i].melee ? 0 : c.c * .15);
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, R = m => Math.floor(rnd() * m);
  const memo = new Map(), ix = new Map(field.map((u, i) => [u, i]));
  // 只看会影响叠层的关系：每人朝向的一两格是谁、八格内有谁、同一行几人
  const real = Q => {
    const occ = {}; Q.forEach((q, i) => occ[q.r * 9 + q.c] = i); let k = "";
    for (let i = 0; i < n; i++){ const q = Q[i];
      if (turn[i]) for (const sg of bk[i] && (ag[i] || fr[i]) ? [1, -1] : bk[i] ? [-1] : [1]) for (let s = 1; s <= (two[i] ? 2 : 1); s++){ const r = q.r + DIRS[q.d][0] * s * sg, c = q.c + DIRS[q.d][1] * s * sg; k += (r < 0 || c < 0 || r > 4 || c > 8 ? "" : occ[r * 9 + c] ?? "") + ","; }
      if (nearU[i]) for (let j = 0; j < n; j++) if (j !== i && Math.abs(Q[j].r - q.r) <= 1 && Math.abs(Q[j].c - q.c) <= 1) k += "n" + j;
      if (rowU[i]) k += "r" + Q.reduce((a, x) => a + (x.r === q.r), 0);
      k += ";"; }
    // 阿戈尔按从左到右、从上到下的顺序吞噬
    if (ag.some(Boolean)) k += Q.map((q, i) => i).filter(i => ag[i]).sort((a, b) => Q[a].c - Q[b].c || Q[a].r - Q[b].r).join(".");
    let v = memo.get(k); if (v === undefined){ const g = geoOf(field, u => Q[ix.get(u)]); v = score(g); if (opt.keep && ag.some(Boolean)) g.eaten().forEach(x => v -= opt.keep(x)); memo.set(k, v); }
    return v; };
  const small = Q => Q.reduce((a, q, i) => a + taste(i, q), 0) * 1e-3;   // 层数一样时才看：近战靠前、少用围栏和负面地形
  const order = field.map((_, i) => i).sort((a, b) => field[b].melee - field[a].melee), movers = order.filter(i => turn[i] || nearU[i]);
  // 把 i 放到格子 k（占了别人就互换），不合法返回 null
  const put = (Q, i, k, d) => { const c = cells[k]; if (!ok(i, c)) return null; const j = Q.findIndex(q => q.r === c.r && q.c === c.c), N = Q.slice();
    if (j >= 0 && j !== i){ if (!ok(j, Q[i])) return null; N[j] = {...Q[i], d:Q[j].d}; } N[i] = {...c, d}; return N; };
  let top = null, topV = -Infinity; const runs = opt.runs || 4, steps = opt.steps || 3000;
  for (let run = 0; run < runs; run++){
    const free = cells.map((_, i) => i), Q0 = Array(n);
    for (const i of order){ const c = free.filter(k => ok(i, cells[k])); if (!c.length) return null; const k = c[R(c.length)]; Q0[i] = {...cells[k], d:turn[i] ? R(4) : 0}; free.splice(free.indexOf(k), 1); }
    let Q = Q0, v = real(Q) + small(Q), bq = Q, bv = v, T = Math.max(1, Math.min(60, Math.abs(v) * .08)); const cool = Math.pow(.002 / T, 1 / steps);
    for (let s = 0; s < steps; s++, T *= cool){
      let N, x = rnd();
      if (movers.length && x < .55){ // 定向：i 去 j 旁边，朝向（或背对）j；或反过来把 j 拉到 i 面前
        const i = movers[R(movers.length)], j = R(n); if (i === j) continue; const d = R(4), sg = bk[i] && !(fr[i] || ag[i] && rnd() < .5) ? -1 : 1, st = two[i] && rnd() < .4 ? 2 : 1, dr = DIRS[d][0] * sg * st, dc = DIRS[d][1] * sg * st, pull = rnd() < .5;
        const b = pull ? Q[i] : Q[j], r = b.r + (pull ? dr : -dr), c = b.c + (pull ? dc : -dc); if (r < 0 || c < 0 || r > 4 || c > 8 || at[r * 9 + c] === undefined) continue;
        N = put(Q, pull ? j : i, at[r * 9 + c], pull ? Q[j].d : d); if (N && pull) N[i] = {...N[i], d};
      } else { const i = R(n); if (turn[i] && x < .7){ N = Q.slice(); N[i] = {...Q[i], d:R(4)}; } else N = put(Q, i, R(cells.length), Q[i].d); }
      if (!N) continue; const w = real(N) + small(N);
      if (w >= v || rnd() < Math.exp((w - v) / T)){ Q = N; v = w; if (v > bv + 1e-9){ bv = v; bq = Q; } }
    }
    // 收尾：每人试所有格子和朝向
    for (let go = true, p = 0; go && p < 4; p++){ go = false; for (let i = 0; i < n; i++) for (let k = 0; k < cells.length; k++) for (let d = 0; d < (turn[i] ? 4 : 1); d++){ const N = put(bq, i, k, d); if (!N) break; const w = real(N) + small(N); if (w > bv + 1e-9){ bv = w; bq = N; go = true; } } }
    if (bv > topV + 1e-9){ topV = bv; top = bq; }
  }
  return top.map(q => ({r:q.r, c:q.c, d:q.d}));
}
// ===== 阵容搜索 =====
// M: {pool:[U], lock:[U], n(上场人数), nb(整备区人数), board(field, bench)→盟约状态, want:Set(空=所有已激活), rounds:N, cfg, dmgRef, balance}
// 用 3 个回合推算整段：首回合 + (N-2)×平常回合 + 领袖轮
function quick(M, field, bench, geo){
  const B = M.board(field, bench); if (geo) B.geo = geo;
  const N = M.rounds, R = run({...M.cfg, fast:true, want:M.want, first:1, last:Math.min(3, N)}, () => B).rows, e = i => R[i].end.ex, out = {};
  const last = R.length - 1;
  Object.keys(e(last)).forEach(b => { if (B.level(b) > 0) out[b] = N <= 3 ? e(last)[b] : e(0)[b] || 0; });
  if (N > 3) Object.keys(out).forEach(b => out[b] += (N - 2) * ((e(1)[b] || 0) - (e(0)[b] || 0)) + (e(2)[b] || 0) - (e(1)[b] || 0));
  return out;
}
const sumWant = (M, L) => Object.entries(L).reduce((a, [b, v]) => a + (!M.want.size || M.want.has(b) ? v : 0), 0);
function teamScore(M, field, bench){
  const s = sumWant(M, quick(M, field, bench));
  if (!M.balance) return s;
  return s * (.45 + .55 * Math.min(1, field.reduce((a, u) => a + u.dmg, 0) / M.dmgRef));   // 兼顾输出：伤害不够时打折
}
// 退火：分几次重启，每次 yield 一下进度，页面不会卡住
function* search(M, opt = {}){
  const all = M.pool, lock = M.lock || [], n = M.n, nb = M.nb, runs = opt.runs || 6, steps = opt.steps || 2500, found = new Map();
  let seed = opt.seed || 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, pick = a => a[Math.floor(rnd() * a.length)];
  let pool = all, byB = {}, ban = [], top = null; const index = () => { byB = {}; pool.forEach(u => u.bonds.forEach(b => (byB[b] = byB[b] || []).push(u))); }; index();
  const free = n - lock.length, themes = M.themes(byB), keep = (T, v) => { const k = T.slice(0, n).map(u => u.name).sort().join("|"); if (!found.has(k) || found.get(k).v < v) found.set(k, {v, ban, field:T.slice(0, n), bench:T.slice(n)}); };
  if (free <= 0 && !nb) { const T = lock.slice(0, n); keep(T, teamScore(M, T, [])); yield 1; return [...found.values()]; }
  for (let k = 0; k < runs; k++){
    // 有几轮避开目前最好那套里的两个人，好给出有差别的方案
    ban = (k % 3 === 2 || M.want.size && k % 2) && top && all.length > n + nb + 6 ? [0, 1].map(() => pick(top.T.slice(lock.length)).name) : [];
    pool = ban.length ? all.filter(u => !ban.includes(u.name)) : all; index();
    // 起点：围绕一个主题盟约凑人，其余随机
    const th = themes[k % themes.length] || [], T = lock.slice(0, n), has = new Set(T.map(u => u.name));
    const add = u => { if (u && !has.has(u.name)){ has.add(u.name); T.push(u); return true; } };
    th.forEach(b => { let g = 0; while (T.length < n && T.filter(u => u.bonds.includes(b)).length < M.need(b) && g++ < 60) add(pick(byB[b] || pool)); });
    let g = 0; while (T.length < n + nb && g++ < 4000) add(pick(pool));
    let cur = teamScore(M, T.slice(0, n), T.slice(n)), bv = cur, best = T.slice(), t = Math.max(8, cur * .08); const cool = Math.pow(.02, 1 / steps);
    for (let s = 0; s < steps; s++, t *= cool){
      const i = lock.length + Math.floor(rnd() * (T.length - lock.length)), old = T[i]; let j = -1;
      if (nb && rnd() < .12){ j = i < n ? n + Math.floor(rnd() * nb) : lock.length + Math.floor(rnd() * free); if (j >= T.length || j === i || (j < n && j >= n)) continue; T[i] = T[j]; T[j] = old; }
      else { const u = rnd() < .7 ? pick(byB[pick(pick(T).bonds)] || pool) : pick(pool); if (has.has(u.name)) continue; T[i] = u; }
      const v = teamScore(M, T.slice(0, n), T.slice(n));
      if (v >= cur || rnd() < Math.exp((v - cur) / t)){ cur = v; if (j < 0){ has.delete(old.name); has.add(T[i].name); } if (v > bv + 1e-6){ bv = v; best = T.slice(); } }
      else if (j >= 0){ T[j] = T[i]; T[i] = old; } else T[i] = old;
      if (s % 40 === 39) yield (k + s / steps) / runs;
    }
    // 收尾：逐个位置试所有人，直到换谁都不会更好
    for (let again = true, r = 0; again && r < 4; r++){ again = false; const names = new Set(best.map(u => u.name));
      for (let i = lock.length; i < best.length; i++){ for (const u of pool){ if (names.has(u.name)) continue; const o = best[i]; best[i] = u; const v = teamScore(M, best.slice(0, n), best.slice(n));
          if (v > bv + 1e-6){ bv = v; names.delete(o.name); names.add(u.name); again = true; } else best[i] = o; } yield (k + .97) / runs; } }
    keep(best, bv); if (!top || bv > top.v) top = {v:bv, T:best.slice()};
  }
  return [...found.values()].sort((a, b) => b.v - a.v);
}
// 真实站位下的得分：先排位再算
function placedScore(M, tiles, field, bench, o){
  const P = place(field, tiles, g => sumWant(M, quick(M, field, bench, g)), {...o, keep:M.balance ? () => 1e5 : null}); if (!P) return {v:-1};
  const ix = new Map(field.map((u, i) => [u, i])), s = sumWant(M, quick(M, field, bench, geoOf(field, u => P[ix.get(u)])));
  return {P, raw:s, v:M.balance ? s * (.45 + .55 * Math.min(1, field.reduce((a, u) => a + u.dmg, 0) / M.dmgRef)) : s};
}
// 精修：粗算不知道格子够不够用，所以拿真实站位再逐个换人。每次 yield 一下，由调用方控制总时间
function* refine(M, tiles, t){
  const n = M.n, nl = (M.lock || []).length, fast = {runs:1, steps:350}; let F = t.field.slice(), B = t.bench.slice(), cur = placedScore(M, tiles, F, B, fast), seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, tried = new Set();
  yield {...t, field:F, bench:B, ...cur};
  for (let go = true; go;){ go = false;
    const names = new Set(F.concat(B).map(u => u.name)), opts = [];
    for (let i = nl; i < n + B.length; i++) for (const u of M.pool){ if (names.has(u.name) || (t.ban || []).includes(u.name)) continue; const T = F.concat(B); T[i] = u; opts.push([teamScore(M, T.slice(0, n), T.slice(n)), i, u]); }
    for (let i = nl; i < n; i++) for (let j = n; j < n + B.length; j++) opts.push([cur.v, i, null, j]);
    opts.sort((a, b) => b[0] - a[0]); yield null;
    for (const [, i, u, j] of opts.slice(0, 160)){ const T = F.concat(B); if (u) T[i] = u; else { T[i] = T[j]; T[j] = F[i]; }
      const k = T.slice(0, n).map(x => x.name).sort() + "|" + T.slice(n).map(x => x.name).sort(); if (tried.has(k)) continue; tried.add(k);
      const f = T.slice(0, n), b = T.slice(n), x = placedScore(M, tiles, f, b, fast);
      if (x.v > cur.v + 1e-6){ cur = x; F = f; B = b; go = true; yield {...t, field:F, bench:B, ...cur}; break; }
      yield null; } }
}
return {parse, run, quick, teamScore, placedScore, refine, search, trigLabel, lvAt, MAPS, DIRS, ARROW, geoOf, place};
})();
