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
  const MODES = ["lo","ex","hi"], L = {}, rows = [], srcs = {}, warn = new Set();
  MODES.forEach(m => L[m] = {...(cfg.base || {})});
  const temp = {lo:0, ex:0, hi:0}, had = new Map(), fronts = {}, grown = {}, sold = {};
  const note = (key, o, m, v, b) => { const s = srcs[key] = srcs[key] || {key, ...o, tot:{lo:0, ex:0, hi:0}, by:{}, cnt:[]}; s.tot[m] += v; if (m === "ex") s.by[b] = (s.by[b] || 0) + v; return s; };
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
        row:() => Math.min(n, +cfg.row || 0), equipped:() => Bd.field.filter(x => x.eq > 0).length, bench:() => Bd.bench.length,
        tiers:() => new Set(Bd.field.filter(x => x.bonds.includes("维多利亚")).map(x => x.tier || x.id)).size,
        sell:() => Bd.field.reduce((a, x) => a + sell(x), 0), ownSell:() => sell(u),
      }[e.tr];
      return [v ? v() : 1, SURE.has(e.tr) || e.tr === "ownSell"];
    };
    const act = (Bd, b) => Bd.level(b) > 0 && Bd.uses.has(b);
    const bondsOf = (us, Bd, needActive) => [...new Set(us.flatMap(x => x.bonds))].filter(b => Bd.uses.has(b) && (!needActive || Bd.level(b) > 0));
    // 朝向的那一格：玩家指定优先，否则挑收益最大的队友
    const worth = (e, u, x, Bd) => {
      const own = new Set(bondsOf([u], Bd, true)), ab = bondsOf([x], Bd, true);
      if (e.k === "regain") return x.fx.filter(f => f.at === "gain" && f.k === "add").reduce((a, f) => a + f.n * (f.bonds ? f.bonds.length : ab.length), 0);
      if (e.k === "copy") return x.fx.filter(f => f.at === "prep" && f.k === "add").reduce((a, f) => a + count(f, x, Bd)[0] * f.n * (f.bonds ? f.bonds.filter(b => act(Bd, b)).length : ab.length), 0);
      const inB = x.fx.filter(f => f.at === "battle" && f.k === "add");
      if (e.k === "amp") return inB.reduce((a, f) => a + Math.min(count(f, x, Bd)[0], f.cap ? Math.ceil(f.cap / f.n) : 99) * (f.bonds ? f.bonds.filter(b => act(Bd, b)).length : ab.length), 0);
      if (e.k === "cap") return e.bonds.some(b => x.bonds.includes(b)) ? inB.reduce((a, f) => a + f.cap * (f.bonds ? f.bonds.filter(b => act(Bd, b)).length : ab.length), 0) : 0;
      if (e.trOf === "front") return ab.length * Math.min(e.cap / e.n, x.casts(cfg.secs(r)));
      return ab.filter(b => !own.has(b)).length;
    };
    const frontOf = (e, u, Bd) => {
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
        const hit = f.to === "near" ? x !== u : f.to === "share" ? x !== u && x.bonds.some(b => u.bonds.includes(b)) : (x === u || frontOf(f, x, Bd).includes(u)) && f.bonds.some(b => u.bonds.includes(b));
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
      const s = srcs[u.name + "|" + (o.tag || e.at) + "|" + e.tr]; if (s && !s.cnt.some(c => c[0] === r)) s.cnt.push([r, n]);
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
      B.field.forEach(u => u.fx.forEach(e => {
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
      if (act(B, "阿戈尔")){ const ov = cfg.ov["吞噬"], food = B.field.filter(u => !u.bonds.includes("阿戈尔")).map(u => u.tier || 1).sort((a, b) => a - b).slice(0, ag).reduce((a, x) => a + x, 0);
        const set = ov !== undefined && ov !== "", v = set ? Math.max(0, +ov || 0) : food;
        flat("吞噬", {name:"【阿戈尔】吞噬（被吞噬者等阶合计）", ovKey:"吞噬", at:"battle", tr:"eat", guess:food}, B, "阿戈尔", v, set); }
      if (cfg.strat === "重点监护"){ const lv = lvAt(r), k = lv >= 5 ? 3 : lv >= 3 ? 2 : 1, by = {}; B.field.forEach(u => u.tier && (by[u.tier] = by[u.tier] || []).push(u));
        Object.values(by).forEach(us => us.forEach(u => bondsOf([u], B, true).forEach(b => flat("策略重点监护", {name:"策略「重点监护」（随机，取平均）", at:"battle", tr:"strat"}, B, b, k / us.length, false)))); }
    }
    rows.push({r, boss, key:B.key, ready, end:{lo:{...L.lo}, ex:{...L.ex}, hi:{...L.hi}}, before, temp:{...temp}});
  }
  return {rows, final:rows.length ? rows[rows.length - 1].end : {lo:{}, ex:{}, hi:{}}, srcs:Object.values(srcs).sort((a, b) => b.tot.ex - a.tot.ex), fronts, warn:[...warn]};
}
return {parse, run, trigLabel, lvAt};
})();
