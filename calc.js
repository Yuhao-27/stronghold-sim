"use strict";
/* ============ 属性 / DPS 计算引擎 ============
   数据：stats.js（PRTS 干员本体页面的属性、天赋、技能、模组）
   规则：明日方舟通用公式
     攻击力 = (基础 + 固定加成) × (1 + Σ百分比加成) × Π(攻击力提升至X%)
     攻击间隔 = (基础间隔 + 间隔修正) ÷ (攻速/100)，攻速 = 100 + Σ攻速，限制在 10~600
     物理伤害 = max(攻击 − 防御, 5%攻击)；法术伤害 = max(攻击 × (1 − 法抗/100), 5%攻击)
     伤害倍率：同一来源取最大，不同来源相乘
*/
const CALC = (() => {
const ST = window.STATS;
// 各阶模拟配置（来自 PRTS「模拟配置」，与用户确认一致）
const TIERCFG = {
  "Ⅰ":{init:{e:1,lv:55,sk:4,mod:0}, elite:{e:2,lv:50,sk:7,mod:1}},
  "Ⅱ":{init:{e:1,lv:60,sk:4,mod:0}, elite:{e:2,lv:55,sk:7,mod:1}},
  "Ⅲ":{init:{e:2,lv:1, sk:4,mod:0}, elite:{e:2,lv:60,sk:7,mod:1}},
  "Ⅳ":{init:{e:2,lv:1, sk:4,mod:0}, elite:{e:2,lv:60,sk:7,mod:1}},
  "Ⅴ":{init:{e:2,lv:1, sk:4,mod:0}, elite:{e:2,lv:60,sk:7,mod:1}},
  "Ⅵ":{init:{e:2,lv:1, sk:4,mod:0}, elite:{e:2,lv:60,sk:7,mod:3}},
};
const CLASSES = ["先锋","近卫","重装","狙击","术师","医疗","辅助","特种"];
const src = name => ST.src[ST.map[name]];

/* ---------- 基础属性 ---------- */
function config(u, tier){ return TIERCFG[tier][u.elite ? "elite" : "init"]; }
function baseStats(s, e, lv){
  const kf = s.kf; const notes = [];
  let E = e;
  while (E > 0 && !kf["e"+E]) { E--; }
  if (E !== e) notes.push(`该数据源没有精英${e}数据，按精英${E}满级计算`);
  const lo = E===0 ? kf.e0_1 : kf["e"+(E-1)], hi = kf["e"+E], maxLv = kf["e"+E+"_lv"] || 1;
  let L = E!==e ? maxLv : lv;
  if (L > maxLv){ notes.push(`精英${E}最高 ${maxLv} 级，按 ${maxLv} 级计算`); L = maxLv; }
  const f = maxLv > 1 ? (L-1)/(maxLv-1) : 1;
  const r = {}; ["hp","atk","def","res"].forEach(k => r[k] = Math.round(lo[k] + (hi[k]-lo[k])*f));
  return {stats:r, e:E, lv:L, notes};
}

/* ---------- 文本解析 ---------- */
const CN = {"一":1,"两":2,"二":2,"三":3,"四":4,"五":5};
const toN = x => CN[x] ?? +x;
const subLayers = (text, L) => text.replace(/\(([-\d.]+)([+-])([\d.]+)×层数\)/g, (s,a,op,b) => {
  const v = op==="+" ? +a + +b*L : +a - +b*L; return String(Math.round(v*100)/100);
});
const STATW = {"攻击力":"atk","生命值":"hp","生命上限":"hp","最大生命值":"hp","生命力":"hp","防御力":"def","基础攻击力":"atkB","基础生命上限":"hpB"};
const INF = 9999; // “持续时间无限”
const norm = text => text.replace(/％/g, "%").replace(/\+\+/g, "+").replace(/（同类效果取最高）/g, "")
  // 其他模式专属的子句（集成战略、生息演算、【沉沦者的黑流树海】…）在卫戍协议里不生效
  .replace(/(^|[；，])\s*在(?:集成战略|生息演算|【(?!卫戍协议)[^】]*(?:之树|无终奇语|树海|战略|演算)[^】]*】)中?[，,][^；]*/g, "$1");
// 技能文本里只在特定条件下才有的部分：蓄力额外效果、第二次使用、按攻击次数增加目标，另行处理
const skillText = d => norm(d).replace(/[，]?机动盾牌防御力\+\d+%/g, "").replace(/[；\s]*蓄力(?:额外效果)?[：:].*$/, "")
  .replace(/樱桃三号停止攻击[^；]*/g, "").replace(/自身的援军防御力\+[\d.]+%，?/g, "")
  .replace(/[，；\s]*第二次及以后使用时.*$/, "").replace(/[，]每攻击\d+次后[^；]*/, "");
const CONDRE = /时|后|期间|每次|每有|每秒|每击倒|每阻挡|首次|若|当|如果|内|阻挡|被击倒|击倒|叠加/;
const ANGLE_OK = /^<(战斗中|在场\d+名[^>]*|达到\d+层|首次到达\d+层)>/;

function emptyMods(){ return {atkP:0,atkF:0,hpP:0,hpF:0,defP:0,defF:0,res:0,aspd:0,itv:0,dmg:[],atkMul:1,defIgnP:0,resIgnP:0,defIgnF:0,resIgnF:0,spRegen:0,spCostP:0,initSp:0,extra:[],weak:false,enemyResF:0,enemyDefP:0,dot:[],magicFlat:0,itvMul:1,atkSp:0,spPerAtk:0,vuln:0,hitSp:0,resP:0,prob:[],endSp:0}; }
// 按时间生效的效果：it.tm = {from 第几秒起, until 第几秒止, cast 第几次开技能起, per 每开一次技能叠一层的上限}
const TMRE = /(?:在场|在战场停留|部署后(?:经过)?)([\d.]+)秒后|部署后([\d.]+)秒内|首次触发技能后/g;

/* 解析一段效果文本 → [{mods, cond, skillOnly, desc}]，一个 seg 内的条件项合并为一个开关 */
function parseSegment(seg, ctx){
  // ctx: {layersOf(name), equipCount}
  let t = norm(seg).replace(/【(?:基础|进阶|基础&进阶)】/g, "");
  const out = [];
  let at = 0;   // 正在解析的位置，用来找前面有没有「在场 N 秒后」
  const tmOf = () => { let tm = null; if (ctx.skill) return tm;
    for (const x of t.slice(0, at).split("；").pop().matchAll(TMRE)){ tm = tm || {}; if (x[1]) tm.from = +x[1]; else if (x[2]) tm.until = +x[2]; else tm.cast = 1; } if (inLast(at)) (tm = tm || {}).until = +lx[1]; return tm; };
  // 「每在场上停留 N 秒，X+v，最多叠加 k 次」「部署后每秒 X+v（最多叠加 k 次）」：到时间才多一层
  const sx = ctx.skill ? null : /每在场上停留([\d.]+)秒[^；]*?最多(?:可以|可)?叠加(\d+)[次层]/.exec(t), gx = ctx.skill ? null : /部署后每秒[^；]*?（最多叠加(\d+)次）/.exec(t);
  const steps = sx ? Array.from({length:+sx[2]}, (_, j) => [sx[1]*(j+1), 1]) : gx ? [0,1,2,3].map(j => [gx[1]*(j+.6)/4, 1/4]) : null, stepAt = sx || gx;
  const inStep = i => !!steps && i >= stepAt.index && i < stepAt.index + stepAt[0].length;
  // 「部署后 X+v，持续 N 秒」
  const lx = ctx.skill ? null : /部署(?:后|时)(?!每)[^；]*?持续([\d.]+)秒/.exec(t), inLast = i => !!lx && i > lx.index && i < lx.index + lx[0].length;
  const push = (m, cond, skillOnly, desc, defOn) => {
    if (inStep(at)){ steps.forEach(([from, k], j) => { const mm = emptyMods(); ["atkP","atkF","hpP","hpF","defP","defF","res","aspd"].forEach(q => mm[q] = m[q] * k); out.push({m:mm, cond, skillOnly, tm:{from}, desc:j ? "" : desc + (sx ? `（每 ${sx[1]} 秒一层，最多 ${sx[2]} 层，按时间逐层计入）` : "（逐秒叠加）")}); }); return; }
    const it = {m, cond, skillOnly, desc}, tm = tmOf(); if (defOn) it.defOn = defOn;
    if (tm){ it.tm = tm; it.desc += tm.from ? `（第 ${tm.from} 秒起）` : tm.until ? `（前 ${tm.until} 秒）` : "（第一次开技能后）"; } out.push(it); };
  // 「每次攻击时/后 +X，最多叠加 N 次」：打领袖时一直打同一个目标，几秒就叠满，默认按叠满算
  const atkStack = (idx, cond, st) => cond && st.mul > 1 && /每次攻击|(?:攻击|治疗)(?:时|后)/.test(t.slice(0, idx).split(/[；]/).pop()) ? "stack" : false;
  // 每叠加N层 系数
  let factor = 1, factorDesc = "";
  const fm = t.match(/((?:【[^】]+】)+)(?:盟约)?每叠加(\d+)层/);
  if (fm){
    const names = [...fm[1].matchAll(/【([^】]+)】/g)].map(x=>x[1]);
    const sum = names.reduce((a,n)=>a+(ctx.layersOf(n)||0),0);
    factor = Math.floor(sum / +fm[2]);
    factorDesc = `（${names.join("+")} ${sum} 层 → ×${factor}）`;
  }
  const em = t.match(/每携带1件装备/);
  if (em){ factor = ctx.equipCount; factorDesc = `（携带 ${factor} 件装备）`; }
  const PROB = /([\d.]+)%\s*的?(?:几率|概率)/;
  const scan = (re, fn) => { for (const m of t.matchAll(re)){ at = m.index; fn(m); } at = 0; };
  const prefixOf = idx => {
    let p = t.slice(0, idx).replace(/<战斗中>|在场时|编入队伍时|每叠加\d+层|每携带1件装备|携带装备的/g, "");
    if (ctx.skill) p = p.replace(/开启技能时|技能开启时|开启时|技能期间|技能持续期间|之后|随后|立即[^，；]*/g, "");
    return p;
  };
  const clauseOf = idx => (t.slice(0, idx) + "\u0001").split(/[，；。：]|\s(?=\S)/).pop().replace("\u0001", "");
  const beforeClause = idx => { const a = t.slice(0, idx).split(/[，；。：]/); return a.length > 1 ? a[a.length-2] : ""; };
  // 打领袖时一定满足的条件，默认算上
  const bossOn = idx => { const x = t.slice(0, idx).split(/；/).pop().match(/仅攻击到一个敌人时|攻击目标周围没有其他敌人|首次部署时|存在(?:精英(?:及|或|、)?领袖)?敌人时|存在地面敌人时|未拥有转置能量时/); return x && !(ctx.foe === "普通" && /精英|领袖/.test(x[0])) ? "boss" : false; };
  const isCond = (idx, len) => {
    if (ctx.skill){
      const c = clauseOf(idx).replace(/<战斗中>|(?:开启技能|技能开启|开启|本次攻击|下次攻击)时|技能(?:持续)?(?:期间|时间)内?|处于技能期间|每?次?攻击(?:时|后)|部署后(?:立刻|立即)?(?:\d+秒内)?|并?在\d+秒内|同时攻击阻挡的所有敌人|阻挡数[+\-]\d/g, "").trim();
      if (/^(?:则|改为|若|当|仅)/.test(c) || CONDRE.test(c)) return true;
      if (/^攻击.*(?:以外|低于|高于).*时$/.test(beforeClause(idx))) return true;
      const af = t.slice(idx+len, idx+len+30);
      return /^[^，；]*?(最多|至多|最高)/.test(af) || /^（在\d+秒内衰减/.test(af) || /^，(?:最多|至多)(?:可以|可)?叠加/.test(af);
    }
    if (sx && inStep(idx) || inLast(idx)) return false;
    if (/^攻击(?:敌人)?时$/.test(prefixOf(idx).split(/[，；。]/).pop().trim())) return false;
    const last = t.slice(0, idx).split(/[，；]/).pop();
    const p = (/^\s*在场时/.test(last) ? last.replace(/^\s*在场时/, "") : prefixOf(idx)).replace(TMRE, "");
    if (/<[^>]+>/.test(p.replace(/<(在场\d+名[^>]*|达到\d+层|首次到达\d+层)>/g,""))) return true;
    if (CONDRE.test(p.replace(/技能期间|技能持续期间|处于技能期间/g,""))) return true;
    const after = t.slice(idx+len, idx+len+30);
    if (/^[^，；]*?(最多|至多|最高)/.test(after)) return true;
    if (/^\s*[，,]?\s*持续[\d.]+秒/.test(after)) return true;
    return false;
  };
  const stackOf = (idx, len, val) => {
    const after = t.slice(idx+len, idx+len+40);
    let m = after.match(/^[^，；]*?[，（]?(?:最多|至多)(?:可以|可)?叠加(\d+)[次层]/) || after.match(/^[^；]*?（最多叠加(\d+)[次层]/) || after.match(/^[^，；]*?最高(\d+)层/);
    if (m) return {mul:+m[1], note:`叠满 ${m[1]} 次`};
    m = after.match(/^[^，；]*?（至多\s*\+?\s*([\d.]+)%?）/);
    if (m && val) return {mul:+m[1]/val, note:`取上限 ${m[1]}`};
    return {mul:1, note:""};
  };
  const skillOnlyAt = idx => /技能期间|技能持续期间|处于技能期间/.test(prefixOf(idx));
  const enemySubj = idx => { const p = prefixOf(idx); const c = p.split(/[，；\s]/).pop(); return /敌人(?!时)|敌方单位|使其|目标(?!数)/.test(c.replace(/攻击[^，；]*?(?:敌人|目标)时/, "")); };
  // 技能里写明给别人的加成（我方单位、友方干员…）不算在自己身上
  const others = idx => !ctx.skill && /使一名[^，；]*单位/.test(clauseOf(idx)) || ctx.skill && /我方|友方|干员/.test(clauseOf(idx)) && !/自身|获得以下状态/.test(clauseOf(idx));
  // --- 属性加减 ---
  scan(/(基础攻击力|基础生命上限|攻击力|生命值|生命上限|最大生命值|生命力|防御力)((?:(?:和|、|及)(?:攻击力|生命值|生命上限|防御力|基础生命上限))*)各?\s*(?:([+\-])|提升|提高|增加)(?!至)\s*([\d.]+)(%?)/g, m => {
    if (/无视[^，；]{0,6}$/.test(t.slice(0, m.index))) return;
    if (/受到/.test(t.slice(Math.max(0,m.index-6), m.index))) return;
    if (PROB.test(clauseOf(m.index))) return; // 「N% 几率攻击力+X%」按期望另计
    if (others(m.index)) return;
    const names = [m[1], ...[...m[2].matchAll(/攻击力|生命值|生命上限|防御力|基础生命上限/g)].map(x=>x[0])];
    const sign = m[3]==="-" ? -1 : 1, pct = m[5]==="%"; let v = sign * +m[4], chg = "";
    // 「攻击力+10%，…时，改为攻击力+16%」：只补差值
    if (/改为$/.test(t.slice(0, m.index)) && names.length === 1){ const w = [...t.slice(0, m.index).matchAll(new RegExp(names[0] + "\\+([\\d.]+)%", "g"))].pop(); if (w){ chg = `${names[0]}改为+${v}%`; v -= +w[1]; } }
    if (enemySubj(m.index)){
      if (ctx.skill) return; // 技能给敌人的减益由 SP.team 按时间计算
      if (names.includes("防御力") && sign<0 && pct){ const mm = emptyMods(); mm.enemyDefP = -v; push(mm, true, false, `敌人防御 ${v}%`); }
      return;
    }
    const cond = isCond(m.index, m[0].length), st = stackOf(m.index, m[0].length, Math.abs(v));
    const mm = emptyMods();
    names.forEach(n => {
      const k = STATW[n]; const val = v * factor * (cond ? st.mul : 1);
      if (k==="atkB") mm.atkF += val; else if (k==="hpB") mm.hpF += val;
      else if (pct) mm[k+"P"] += val; else mm[k+"F"] += val;
    });
    push(mm, cond, skillOnlyAt(m.index), chg || `${names.join("、")}${v>=0?"+":""}${Math.round(v*factor*(cond?st.mul:1)*100)/100}${pct?"%":""}${factor!==1?factorDesc:""}${cond&&st.note?"（"+st.note+"）":""}`, atkStack(m.index, cond, st) || bossOn(m.index));
  });
  scan(/法术抗性\s*([+\-])\s*([\d.]+)(?![\d.%])/g, m => {
    if (/无视[^，；]{0,8}$/.test(t.slice(0, m.index))) return;
    const v = (m[1]==="-"?-1:1) * +m[2];
    if (others(m.index) || enemySubj(m.index) && ctx.skill) return;
    if (/攻击使目标/.test(t.slice(0, m.index))) return; // 逻各斯：作为全队减益统一计算
    if (enemySubj(m.index)){
      const cap = t.slice(m.index).match(/至多\s*(-?[\d.]+)/);
      const mm = emptyMods(); mm.enemyResF = cap ? Math.abs(+cap[1]) : Math.abs(v);
      push(mm, true, false, `敌人法抗 -${mm.enemyResF}${cap?"（叠满）":""}`); return;
    }
    const mm = emptyMods(); mm.res = v*factor; push(mm, isCond(m.index, m[0].length), skillOnlyAt(m.index), `法抗${v>=0?"+":""}${v*factor}`);
  });
  scan(/(?:攻击速度|攻速)\s*([+\-])\s*([\d.]+)%?/g, m => {
    const v = (m[1]==="-"?-1:1) * +m[2];
    if (others(m.index) || enemySubj(m.index)) return;
    const cond = isCond(m.index, m[0].length), st = stackOf(m.index, m[0].length, Math.abs(v));
    const mm = emptyMods(); mm.aspd = v*factor*(cond?st.mul:1);
    push(mm, cond, skillOnlyAt(m.index), `攻速${v>=0?"+":""}${Math.round(mm.aspd*100)/100}${factor!==1?factorDesc:""}${cond&&st.note?"（"+st.note+"）":""}`, atkStack(m.index, cond, st) || bossOn(m.index));
  });
  scan(/法术抗性\s*([+\-])\s*([\d.]+)%/g, m => { if (others(m.index) || enemySubj(m.index)) return;
    const mm = emptyMods(); mm.resP = (m[1]==="-"?-1:1) * +m[2]; push(mm, isCond(m.index, m[0].length), skillOnlyAt(m.index), `法抗${m[1]}${m[2]}%`); });
  // 攻击间隔按比例变化：(-80%)、(+50%)、(*0.65)、(*70%)
  scan(/攻击间隔[^，；。()（）]*?[(（]\s*(?:\*\s*([\d.]+)(%?)|([+\-])\s*([\d.]+)%)\s*[)）]/g, m => {
    const mm = emptyMods(); mm.itvMul = m[1] ? +m[1] / (m[2] ? 100 : 1) : 1 + (m[3]==="-"?-1:1) * +m[4]/100;
    push(mm, isCond(m.index, m[0].length), skillOnlyAt(m.index), `攻击间隔×${Math.round(mm.itvMul*100)/100}`);
  });
  scan(/攻击间隔[^，；。()（）]*?[(（]\s*([+\-]?[\d.]+)\s*s?\s*[)）]/g, m => {
    const mm = emptyMods(); mm.itv = +m[1]; push(mm, isCond(m.index, m[0].length), skillOnlyAt(m.index), `攻击间隔${+m[1]>=0?"+":""}${+m[1]}s`);
  });
  // --- 伤害倍率 ---
  scan(/(?:伤害(?:提升|提高)至|额外提升至)\s*([\d.]+)%/g, m => {
    if (/受到的?[^，；]{0,8}$/.test(t.slice(0,m.index))) return;
    const mm = emptyMods(); mm.dmg.push(+m[1]/100); push(mm, isCond(m.index, m[0].length) || /对[^，；]*敌人/.test(t.slice(0,m.index).split(/[，；]/).pop()), skillOnlyAt(m.index), `伤害×${+m[1]/100}`);
  });
  scan(/伤害(?:额外)?(?:提高|提升|增加)(?!至)\s*([\d.]+)%/g, m => {
    if (/受到的?[^，；]{0,8}$/.test(t.slice(0,m.index))) return;
    const mm = emptyMods(); mm.dmg.push(1 + +m[1]/100); push(mm, isCond(m.index, m[0].length) || /对[^，；]*敌人|距离/.test(t.slice(0,m.index)), skillOnlyAt(m.index) || /技能造成的$/.test(t.slice(0, m.index)), `伤害×${1 + +m[1]/100}`);
  });
  // 薇薇安娜：「造成的法术伤害+8%…攻击范围内存在精英或领袖敌人时，该效果提升至2倍」
  scan(/造成的(?:法术|物理)?伤害\s*\+\s*([\d.]+)%/g, m => {
    const k = ctx.foe !== "普通" && (t.slice(m.index).match(/存在精英或领袖敌人时，该效果提升至([\d.]+)倍/)||[])[1] || 1;
    const mm = emptyMods(); mm.dmg.push(1 + m[1]*k/100); push(mm, false, false, `伤害×${1 + m[1]*k/100}${k>1?"（领袖在范围内）":""}`);
  });
  scan(/攻击造成\s*([\d.]+)%\s*伤害/g, m => { const mm = emptyMods(); mm.dmg.push(+m[1]/100); push(mm, true, false, `伤害×${+m[1]/100}`); });
  // 「N% 几率……」一律按期望值计入
  scan(/([\d.]+)%\s*的?(?:几率|概率)(?:使?[当该]次攻击的?)?攻击力\s*(提升至|\+)\s*([\d.]+)%/g, m => {
    const mm = emptyMods(); mm.prob.push(m[2]==="+" ? {q:m[1]/100, add:+m[3]} : {q:m[1]/100, mul:m[3]/100});
    push(mm, false, skillOnlyAt(m.index), `${m[1]}% 几率攻击力${m[2]}${m[3]}%（按期望计入）`);
  });
  scan(/([\d.]+)%\s*的?(?:几率|概率)连续攻击两次/g, m => { const mm = emptyMods(); mm.dmg.push(1 + m[1]/100); push(mm, false, false, `${m[1]}% 几率连续攻击两次（按期望计入）`); });
  scan(/([\d.]+)%\s*的?(?:几率|概率)无视其?\s*([\d.]+)%\s*防御力/g, m => { const mm = emptyMods(); mm.prob.push({q:m[1]/100, ign:+m[2]}); push(mm, false, false, `${m[1]}% 几率无视 ${m[2]}% 防御（按期望计入）`); });
  if (!ctx.skill) scan(/攻击力提升至\s*([\d.]+)%/g, m => { // 技能里的「攻击力提升至 X%」是倍率，由 parseSkill 处理
    if (PROB.test(clauseOf(m.index))) return;
    if (/^攻击敌人时$/.test(clauseOf(m.index).trim())){ const mm = emptyMods(); mm.atkMul = +m[1]/100; return push(mm, false, false, `攻击力×${+m[1]/100}`); }
    const mm = emptyMods(); mm.atkMul = +m[1]/100; push(mm, true, skillOnlyAt(m.index), `攻击力×${+m[1]/100}`);
  });
  // --- 无视防御/法抗 ---
  scan(/无视(?:攻击目标|目标|其|敌人)?\s*([\d.]+)\s*(%?)点?\s*(?:的)?(防御力|防御|法术抗性)(?:和(法术抗性|防御力?))?/g, m => {
    if (PROB.test(clauseOf(m.index))) return;
    const mm = emptyMods(); const v = +m[1], pct = m[2]==="%";
    [m[3], m[4]].filter(Boolean).forEach(k => {
      const isDef = /防御/.test(k);
      if (pct) mm[isDef?"defIgnP":"resIgnP"] += v; else mm[isDef?"defIgnF":"resIgnF"] += v;
    });
    push(mm, isCond(m.index, m[0].length) || /麻痹/.test(t.slice(0,m.index)), skillOnlyAt(m.index), `无视${v}${m[2]}${m[3]}${m[4]?"和"+m[4]:""}`);
  });
  // --- 技力 ---
  scan(/技力(?:自然)?[回恢]复速度\s*\+\s*([\d.]+)/g, m => { const mm = emptyMods(); mm.spRegen = +m[1]*factor; push(mm, isCond(m.index, m[0].length), false, `技力回复+${Math.round(mm.spRegen*1000)/1000}/秒${factor!==1?factorDesc:""}`, bossOn(m.index) || (/存在炼金单元时/.test(t) ? "boss" : false)); });
  scan(/命中精英或领袖敌人时获得(\d+)点技力|攻击的敌人未被击倒时自身额外获得(\d+)点技力/g, m => { if (ctx.foe === "普通" && m[1]) return; const mm = emptyMods(); mm.spPerAtk = +(m[1]||m[2]); push(mm, false, false, `普攻每次命中领袖技力+${mm.spPerAtk}`); });
  scan(/攻击回复技能每([\d.]+)秒回复(\d+)点技力/g, m => { const mm = emptyMods(); mm.atkSp = +m[2]/+m[1]; push(mm, false, false, `攻击回复技能额外 ${Math.round(mm.atkSp*100)/100} 技力/秒`); });
  scan(/(?:技能开启所需技力|技力消耗)\s*-\s*([\d.]+)%/g, m => { const mm = emptyMods(); mm.spCostP = +m[1]; push(mm, isCond(m.index, m[0].length), false, `技力消耗-${m[1]}%`); });
  scan(/初始技力\s*\+\s*([\d.]+)/g, m => { const mm = emptyMods(); mm.initSp = +m[1]; push(mm, isCond(m.index, m[0].length), false, `初始技力+${m[1]}`); });
  scan(/部署后立即(?:随机)?获得\s*(\d+)\s*(?:[~～-]\s*(\d+))?\s*点技力/g, m => { const v = m[2] ? (+m[1] + +m[2]) / 2 : +m[1]; const mm = emptyMods(); mm.initSp = v; push(mm, false, false, `部署后技力+${v}${m[2] ? `（${m[1]}~${m[2]} 取平均）` : ""}`); });
  // --- 额外伤害 ---
  const extra = (m, n, pct, type) => {
    const mm = emptyMods(), lo = /生命值最少的(?:(\d+)名)?敌人$/.exec(t.slice(0, m.index));   // 水月：附加伤害只打生命最少的几名
    mm.extra.push({n: n ? toN(n.replace("次","")) : 1, pct:+pct, type: type==="法术"?"magic":type==="真实"?"true":"phys", ...(lo ? {tm:+(lo[1]||1)} : {})});
    push(mm, isCond(m.index, m[0].length) && !/(?:造成伤害|攻击)时\s*(?:额外)?\s*$|(?:造成伤害|每次攻击)\s*(?:额外)?\s*$|攻击和受到攻击时对目标\s*(?:额外)?$|^攻击时对攻击目标中[^，；]*$/.test(prefixOf(m.index).split(/[，；]/).pop()), skillOnlyAt(m.index), `每次命中额外 ${mm.extra[0].n}×${pct}% ${type}伤害`, bossOn(m.index));
  };
  // 攻击附带的持续伤害（中毒、流血…）：一直打同一个目标时按常驻算
  if (!ctx.skill || !/投掷|发射|召唤/.test(t)){
    scan(/(?:攻击|目标|敌人)[^；]*?每秒(?:受到|对其造成)?\s*([\d.]+)\s*点?的?(法术|真实)伤害/g, m => {
      const k = /^[^；]*?至多叠加(\d+)次/.exec(t.slice(m.index)), sec = /(\d+)秒内/.exec(m[0]);
      const mm = emptyMods(); mm.dot.push({flat:+m[1], type:m[2]==="法术"?"magic":"true", stack:k ? +k[1] : 1, sec:sec ? +sec[1] : 0});
      push(mm, false, false, `目标每秒受到 ${m[1]} 点${m[2]}伤害${k ? `（最多 ${k[1]} 层，按攻速能维持的层数算）` : ""}`); });
    if (!ctx.skill) scan(/攻击使[^；]*?流血，每秒受到相当于[^，；]{0,8}?攻击力([\d.]+)%的法术伤害/g, m => { const mm = emptyMods(); mm.dot.push({pct:+m[1], type:"magic"}); push(mm, false, false, `目标每秒受到 ${m[1]}% 攻击力法术伤害`); });
  }
  scan(/(?:额外|附带|附加)(?:造成)?\s*(一次|1次|2次|两次)?\s*(?:相当于)?(?:自身)?攻击力\s*([\d.]+)%\s*的?\s*(法术|物理|真实)伤害/g, m => extra(m, m[1], m[2], m[3]));
  scan(/(?:额外|附带|附加)(?:造成)?\s*(一次|1次|2次|两次)?\s*([\d.]+)%\s*攻击力\s*的?\s*(法术|物理|真实)伤害/g, m => extra(m, m[1], m[2], m[3]));
  // 「有X%几率额外对…造成相当于攻击力Y%的法术伤害」（逻各斯）：按期望次数 X% 计入每次攻击
  scan(/有\s*([\d.]+)%\s*的?(?:几率|概率)额外对[^，；]*?造成(?:相当于)?攻击力\s*([\d.]+)%\s*的?(法术|物理|真实)伤害/g, m => {
    const mm = emptyMods(); mm.extra.push({n: +m[1]/100, pct:+m[2], type: m[3]==="法术"?"magic":m[3]==="真实"?"true":"phys"});
    push(mm, false, skillOnlyAt(m.index), `${m[1]}% 几率额外 ${m[2]}% ${m[3]}伤害（按期望计入）`);
  });
  if (!ctx.skill) scan(/使阻挡的目标每秒受到相当于攻击力([\d.]+)%的法术伤害/g, m => { const mm = emptyMods(); mm.dot.push({pct:+m[1], type:"magic"}); push(mm, true, false, `被阻挡的目标每秒受到 ${m[1]}% 攻击力法术伤害`); });
  if (!ctx.skill) scan(/获得最高\+(\d+)攻击速度的坚忍/g, m => { const mm = emptyMods(); mm.aspd = +m[1]; push(mm, true, false, `攻速+${m[1]}（损失 70% 生命时）`); });
  if (!ctx.skill) scan(/攻击越远的敌人造成的伤害越高（最高提升([\d.]+)%）/g, m => { const mm = emptyMods(); mm.dmg.push(1 + m[1]/100); push(mm, true, false, `伤害×${1 + m[1]/100}（距离 4 格以上）`); });
  if (!ctx.skill) scan(/剩余生命值比例越低自身对其造成的伤害越高，在剩余([\d.]+)%以下生命值时伤害提高到最高([\d.]+)%/g, m => {
    const lo = m[1]/100, k = 1 + (m[2]/100 - 1) * (lo + (1 - lo)/2), mm = emptyMods(); mm.dmg.push(k); push(mm, false, false, `伤害×${Math.round(k*1000)/1000}（从满血打到 0 的平均）`); });
  scan(/阻挡[^，；]*期间[，,]?\s*敌人每秒受到相当于(?:自身)?攻击力\s*([\d.]+)%\s*的?\s*(法术|物理|真实)伤害/g, m => {
    const mm = emptyMods(); mm.dot.push({pct:+m[1], type: m[2]==="法术"?"magic":m[2]==="真实"?"true":"phys"});
    push(mm, true, false, `阻挡时被阻挡的敌人每秒受到 ${m[1]}% 攻击力${m[2]}伤害`);
  });
  if (/弱点伤害/.test(t)){ const mm = emptyMods(); mm.weak = true; push(mm, false, false, "伤害转为弱点伤害（取物理/法术较高者）"); }
  return out;
}

/* ---------- 写法特殊的技能 ----------
   通用解析读不对的技能在这里逐个指定，数值从技能描述里取（n(正则) 取第 1 组），描述改写时会报「描述已变化」。
   over: 开技能后的持续伤害 {pct|flat,type,dur,every}   more: 开启瞬间的其他伤害 {pct,n,type}   endHit: 技能结束时的伤害
   second: 第二次及以后使用时的变化 {atkP,aspd,inf,dur,hits}   mods: 技能期间的额外修正   noN: 技能外不攻击
   team: 给敌人的减益 / 给队友的加成 {k:vuln|mvuln|pvuln|defP|defF|resP|resF|inspire|atkP, v, dur(开启后几秒，缺省=技能期间)}
   todo: 没有计入的部分（界面显示「未计入」） */
const M_ = o => Object.assign(emptyMods(), o);
const plain = p => { p.hitScale = 100; p.type = ""; };
// 引星棘刺：攻击范围内有其他干员时炼金单元多留几秒
const near = (p, t, f) => { const k = +(t.match(/持续时间延长(\d+)秒/)||[0,0])[1]; p.opt = [{k:"near", t:"攻击范围内有其他干员", d:`炼金单元多持续 ${k} 秒`, need:2}]; p.fin = on => { if (on.near) f(k); }; };
const SKFIX = {
  "杰克#1": p => { p.burst = 0; p.todo = "闪避后的反击（取决于受到攻击的次数）"; },
  "深靛#1": p => { plain(p); p.todo = "束缚期间的持续伤害"; },
  "陨星#1": (p,n) => { p.team = [{k:"defF", v:n(/防御力-(\d+)/), dur:n(/(\d+)秒内防御力/)}]; },
  "泡泡#1": p => { p.todo = "受到攻击时的反伤"; },
  "雪猎#0": (p,n,t) => { p.more = [{pct:+(t.match(/攻击力(\d+)%/)||[0,0])[1], n:1, type:"物理"}]; },
  "雪猎#1": (p,n,t) => { p.more = [{pct:+(t.match(/攻击力(\d+)%/)||[0,0])[1], n:1, type:"物理"}]; },
  "复奏#1": (p,n) => { p.keepC = true; p.overT = 3; p.targets = 3; p.hits = 1; p.hitScale = n(/造成相当于攻击力(\d+)%/); p.type = "法术"; p.over = [{pct:n(/复奏攻击力(\d+)%/), type:"法术", dur:n(/(\d+)秒内每秒/)}]; },
  "Miss.Christine#0": p => plain(p),
  "波登可#1": (p,n) => { plain(p); p.over = [{pct:n(/攻击力(\d+)%/), type:"法术", dur:n(/持续(\d+)秒/)}]; },
  "承曦格雷伊#1": (p,n) => { plain(p); p.over = [{pct:n(/攻击力(\d+)%/), type:"法术", dur:n(/持续(\d+)秒/), every:n(/每([\d.]+)秒/)}]; },
  "锡人#0": (p,n) => { plain(p); p.over = [{pct:n(/攻击力(\d+)%/), type:"法术", dur:n(/在(\d+)秒内/)}]; },
  "锡人#1": (p,n) => { plain(p); p.over = [{pct:n(/攻击力(\d+)%的法术/), type:"法术", dur:n(/在(\d+)秒内/)}]; },
  "旅骨#0": (p,n) => { plain(p); p.over = [{pct:n(/攻击力(\d+)%/), type:"法术", dur:n(/在(\d+)秒内/)}]; },
  "旅骨#1": (p,n) => { plain(p); const dur = n(/在(\d+)秒内/); p.opt = [{k:"w", t:"目标重量大于等于 3", d:"每秒额外受到的那段伤害"}]; p.fin = on => { if (!on.w) p.over.length = 1; }; p.over = [{pct:n(/攻击力(\d+)%的法术伤害；/), type:"法术", dur}, {pct:n(/额外受到相当于攻击力(\d+)%/), type:"法术", dur}]; },
  "引星棘刺#0": p => plain(p),
  "引星棘刺#1": (p,n,t) => { plain(p); p.over = [{pct:n(/攻击力(\d+)%的法术/), type:"法术", dur:n(/在(\d+)秒内/)}]; near(p, t, k => { p.over[0].dur += k; }); },
  "引星棘刺#2": (p,n,t) => { plain(p); p.dropText = /./; const put = k => { const T = n(/在(\d+)秒内/) + k, up = n(/（(\d+)秒后达到最大/), avg = (a,b) => ((a+b)/2*up + b*(T-up))/T;
    p.over = [{pct:avg(n(/攻击力(\d+)%的法术/), n(/每秒伤害(\d+)%/)), type:"法术", dur:T}];
    p.team = [{k:"defP", v:avg(n(/防御力-(\d+)%/), n(/最大，攻击力-\d+%，防御力-(\d+)%/)), dur:T}, {k:"resP", v:avg(n(/法术抗性-(\d+)%/), n(/最大，.*法术抗性-(\d+)%/)), dur:T}]; }; put(0); near(p, t, put); },
  "宴#1": p => { p.type = "法术"; },
  "车尔尼#1": (p,n) => { plain(p); p.endHit = [{pct:n(/攻击力(\d+)%的法术/), n:1, type:"法术"}]; p.todo = "受击叠加的攻击力"; },
  "卡涅利安#2": (p,n) => { const v = n(/增至\+(\d+)%/), T = p.dur, avg = T <= 20 ? T/40 : 1 - 10/T; p.mods = M_({atkP:v*avg}); p.modsDesc = `攻击力 20 秒内升到 +${v}%，取平均 +${Math.round(v*avg)}%`; },
  "初雪#1": (p,n) => { p.team = [{k:"defP", v:n(/防御力-(\d+)%/)}, {k:"resP", v:n(/法术抗性-(\d+)%/)}]; },
  "极光#1": p => { p.todo = "对冻结目标的 300% 攻击"; },
  "耶拉#1": p => { p.drone = 1; },
  "荒芜拉普兰德#0": p => { p.drone = p.droneN = 1; },
  "荒芜拉普兰德#1": (p,n) => { p.drone = n(/浮游单元\+(\d+)/); },
  "荒芜拉普兰德#2": (p,n) => { plain(p); p.drone = n(/浮游单元\+(\d+)/); p.mods = M_({dot:[{pct:n(/攻击力(\d+)%的法术/), type:"magic"}]}); p.modsDesc = "浮游单元周围每秒伤害"; },
  "瑕光#2": p => plain(p),
  "缪尔赛思#1": p => { p.hits = 1; },   // 二连击是远程流形的，不是本人的
  "安哲拉#1": p => { p.noLow = true; },
  "黍#2": p => { p.todo = "敌人在播种地块上时给队友的攻击力和攻速"; },
  "忍冬#1": p => { p.burstT = 6; },
  "歌蕾蒂娅#1": p => { p.targets = 2; }, "溯光星源#1": p => { p.targets = 3; },
  "忍冬#2": (p,n) => { const v = n(/从\+(\d+)逐渐/); p.mods = M_({aspd:v/2}); p.modsDesc = `攻速从 +${v} 降到 0，取平均 +${v/2}`; },
  "伺夜#1": p => { p.hitScale = 100; },
  "伺夜#2": p => { plain(p); },
  "水灯心#1": p => { p.todo = "回旋投射物额外斩击的 4 次伤害（原文没有给倍率）"; },
  "空弦#1": (p,n) => { p.burst = n(/攻击力(\d+)%/); p.burstHits = n(/(\d+)次攻击/); p.bounce = true; plain(p); p.hits = 1; },
  "伊桑#0": p => plain(p),
  "风丸#1": (p,n,t) => { p.more = [{pct:+(t.match(/攻击力(\d+)%/)||[0,0])[1], n:1, type:"法术"}]; p.todo = "<纸偶>的攻击"; },
  "青枳#1": p => { p.second = {inf:true}; },
  "历阵锐枪芬#1": p => { p.openT = p.openT || p.dur; },
  "黑键#1": (p,n) => { p.burstAll = true; p.burst = n(/攻击力(\d+)%/); p.burstType = "法术"; plain(p); p.todo = "消耗储存能量多召唤的残影（按每次 1 个计）"; },
  "艾雅法拉#0": (p,n) => { p.second = {atkP:n(/追加攻击力\+(\d+)%/)}; },
  "艾雅法拉#1": (p,n) => { if (/周围的敌人受到一半的爆炸伤害/.test(p.desc)) p.chain = {max:99, pct:p.hitScale/2, type:"法术"}; p.team = [{k:"resP", v:n(/法术抗性-(\d+)%/), dur:n(/(\d+)秒内法术抗性/)}]; },
  "维伊#1": (p,n) => { p.dropText = /至多叠加/; const k = n(/至多叠加(\d+)层/), a = n(/攻击力\+(\d+)%/), v = n(/攻击速度\+(\d+)/); p.mods = M_({atkP:a*k, aspd:v*k}); p.modsDesc = `按叠满 ${k} 层：攻击力+${a*k}%、攻速+${v*k}`; p.keepItv = n(/小幅缩短\(-([\d.]+)\)/); p.mods.itv = -p.keepItv; },
  "温蒂#2": (p,n) => { p.burstAll = true; p.burst = n(/攻击力(\d+)%/); p.burstType = "法术"; plain(p); },
  "余#1": p => { p.hitScale = 100; p.type = "法术"; },
  "余#2": p => { p.type = ""; p.todo = "火墙附带的灼燃损伤"; },
  "灵知#2": p => { p.type = ""; p.todo = "对冻结敌人的结束伤害"; },
  "归溟幽灵鲨#2": p => plain(p),
  "水月#1": p => { p.extraT = 1; }, "水月#2": p => { p.extraT = 2; },
  "水月#0": (p,n,t) => { const a = +(t.match(/攻击力(\d+)%的法术/)||[0,0])[1], k = n(/倍率提升至([\d.]+)倍/); p.mods = M_({extra:[{n:1, pct:a*(k-1), type:"magic", tm:+(t.match(/生命值最少的(\d+)名敌人/)||[0,1])[1]}]}); p.modsDesc = `天赋伤害 ×${k}`; },
  "玛恩纳#0": (p,n) => { p.lib = 1; },
  "玛恩纳#1": (p,n) => { p.lib = 1; },
  "玛恩纳#2": (p,n) => { p.lib = 2; p.type = "物理"; p.mods = M_({extra:[{n:1, pct:n(/(\d+)%攻击力的真实/), type:"true"}]}); p.modsDesc = "附带真实伤害"; p.todo = "其他卡西米尔干员攻击附带的真实伤害"; },
  "涤火杰西卡#2": (p,n) => { p.burstAll = true; p.opt = [{k:"shield", t:"机动盾牌已部署", d:"开技能时发射一枚炮弹"}]; p.fin = on => { if (!on.shield) p.burst = 0; }; p.burst = n(/攻击力(\d+)%的物理/); p.burstType = "物理"; plain(p); },
  "白铁#0": (p,n) => { p.hitScale = n(/相当于(\d+)%的物理/); p.type = "物理"; p.todo = "支援装置给队友的加成"; },
  "白铁#1": p => { p.todo = "支援装置给队友的回技力"; },
  "白铁#2": p => { p.todo = "支援装置的群体伤害"; },
  "W#2": (p,n) => { p.delay = 3; p.burstT = 3; p.burst = n(/攻击力(\d+)%/); p.burstType = "物理"; plain(p); },
  "赫德雷#2": p => plain(p),
  "仇白#0": (p,n) => { p.keepC = true; p.delay = 2.5; p.burstAll = true; p.burst = n(/攻击力(\d+)%/); p.burstType = "法术"; plain(p); },
  "真言#1": (p,n) => { p.chain = {max:n(/其他(\d+)名敌人造成攻击力/), pct:n(/其他\d+名敌人造成攻击力(\d+)%/), type:"法术"}; },
  "空弦#0": (p,n) => { p.chain = {max:n(/最多(\d+)名其他敌人/), pct:n(/其他敌人造成攻击力(\d+)%/), type:"物理"}; },
  "维娜·维多利亚#0": (p,n) => { p.chain = {max:99, pct:n(/额外造成相当于攻击力(\d+)%的真实/), type:"真实"}; },
  "隐德来希#1": p => { p.periodAoe = true; },
  "仇白#1": (p,n) => { p.burstAll = true; p.burst = n(/攻击力(\d+)%的法术/); p.burstType = "法术"; plain(p); p.endHit = [{pct:n(/攻击力(\d+)%的物理/), n:1, type:"物理"}]; },
  "异客#2": (p,n) => { plain(p); p.over = [{pct:n(/以(\d+)%的攻击力/), type:"", dur:n(/持续(\d+)秒/), every:n(/每([\d.]+)秒/)}]; },
  "安洁莉娜#1": p => { p.noN = true; }, "安洁莉娜#2": p => { p.noN = true; },
  "怒潮凛冬#1": (p,n) => { p.second = {atkP:n(/攻击力\+(\d+)%/), inf:true}; },
  "怒潮凛冬#2": (p,n) => { const v = n(/攻击力额外\+(\d+)%/); p.dur = 9; p.charge = false; p.period = 1.8; p.hitScale = n(/攻击力(\d+)%的物理/); p.type = "物理"; p.mods = M_({atkP:v*2}); p.modsDesc = `五次锤击递增，取平均 +${v*2}%`; },
  "艾丽妮#0": p => { p.hits = 2; },
  "艾丽妮#2": (p,n) => { p.anim = 3.5; p.burstAll = true; p.burst = n(/攻击力(\d+)%的物理/); p.burstType = "物理"; p.more = [{pct:n(/造成相当于攻击力(\d+)%的物理伤害$/), n:n(/轰击(\d+)次/), type:"物理"}]; plain(p); },
  "棘刺#1": p => { p.todo = "受击时释放的尖刺"; },
  "棘刺#2": (p,n) => { p.second = {atkP:n(/攻击力\+(\d+)%/), aspd:n(/攻击速度\+(\d+)/), inf:true}; },
  "佩佩#1": (p,n) => { p.second = {aspd:n(/额外\+(\d+)/), n:n(/最多叠加(\d+)层/)}; },
  "佩佩#2": (p,n) => { const v = n(/攻击力额外\+(\d+)%/), k = n(/叠加(\d+)层/); p.mods = M_({atkP:v*k}); p.modsDesc = `按叠满 ${k} 层：攻击力+${v*k}%`; },
  "圣聆初雪#1": (p,n) => { p.hitScale = n(/攻击力(\d+)%的法术/); p.type = "法术"; p.mods = M_({dot:[{pct:n(/每秒受到攻击力(\d+)%/), type:"magic"}]}); p.modsDesc = "积雪上每秒伤害"; },
  "圣聆初雪#2": (p,n) => { p.burst = 0; p.hitScale = n(/攻击力(\d+)%的法术/); p.type = "法术"; },
  "凛御银灰#2": (p,n) => { p.team = [{k:"vuln", v:n(/(\d+)%的脆弱/)}]; },
  "歌蕾蒂娅#2": (p,n) => { plain(p); p.noAttack = true; p.over = [{pct:n(/(\d+)%攻击力的法术/), type:"法术", dur:p.dur, every:n(/每([\d.]+)秒/)}]; },
  "薇薇安娜#1": (p,n) => { p.alt = {q:n(/有(\d+)%的概率/)/100, scale:n(/变为(\d+)%攻击力/), hits:2}; p.hitScale = 100; p.hits = 1; p.type = ""; },
  "薇薇安娜#2": (p,n) => { p.second = {hits:3, dur:n(/延长至(\d+)秒/)}; },
  "铃兰#2": (p,n,t) => { p.team = [{k:"vuln", v:Math.round(+(t.match(/(\d+)%的脆弱/)||[0,0])[1] * n(/提升至([\d.]+)倍/))}]; },
  "溯光星源#2": p => { p.type = ""; },
  "贝洛内#1": (p,n,t) => { const m = t.match(/防御力降低(\d+)%（最多叠加(\d+)次）/), k = m ? m[1] * (n(/最多叠加(\d+)次/) - m[2]) : 0; if (k > 0){ p.mods = M_({enemyDefP:k}); p.modsDesc = `天赋减防上限再多 ${k}%`; p.team = [{k:"defX", v:k}]; } },
  "贝洛内#2": (p,n) => { p.alt = {q:n(/有(\d+)%的几率/)/100, scale:n(/攻击力(\d+)%的物理/), hits:1}; p.hitScale = 100; p.hits = 1; p.type = ""; },
  "隐德来希#2": (p,n) => { plain(p); p.mods = M_({extra:[{n:1, pct:n(/至少造成(\d+)%/), type:"true"}]}); p.modsDesc = "心烛传导的真实伤害，按下限计"; },
  "塞雷娅#2": (p,n) => { p.noAttack = true; p.type = ""; p.team = [{k:"mvuln", v:n(/法术伤害\+(\d+)%/)}]; },
  "老鲤#1": (p,n) => { const k = n(/最多增加(\d+)次/); p.burst = n(/造成(\d+)%的法术/) + k*n(/攻击力的(\d+)%/); p.burstType = "法术"; p.delay = 5; p.burstAll = true; plain(p); p.scaleNote = "标记按叠满算"; },
  "老鲤#2": p => { p.type = ""; },
  "可露希尔#2": (p,n) => { p.hitScale = n(/(\d+)%攻击力/); p.type = "物理"; p.hits = 1; p.targets = 1; },
  "鸿雪#1": (p,n) => { p.burst = n(/攻击力(\d+)%/); p.burstHits = n(/进行(\d+)次攻击/); p.burstType = "物理"; plain(p); p.hits = 1; },
  "夜莺#1": p => { plain(p); },
  "冻河#0": (p,n,t) => { p.over = [{pct:+(t.match(/期间每秒受到攻击力(\d+)%/)||[0,0])[1], type:"法术", dur:6}]; },
  "冻河#1": (p,n,t) => { p.dropText = /./; p.over = [{pct:+(t.match(/期间每秒受到攻击力(\d+)%/)||[0,0])[1], type:"法术", dur:6}]; p.todo = "给队友的攻速加成（取决于谁在开技能）"; },
  "冻河#2": (p,n,t) => { p.over = [{pct:+(t.match(/期间每秒受到攻击力(\d+)%/)||[0,0])[1], type:"法术", dur:6}]; p.todo = "触发型效果给队友和自己的攻击力加成"; },
  "阿米娅#1": (p,n) => { p.burst = n(/攻击力为(\d+)%/); p.burstType = "法术"; p.hitScale = 100; p.hits = 1; p.type = "真实"; p.dropText = /./; p.burstAll = true; p.perT = {atkP:n(/获得攻击力\+(\d+)%/), max:n(/最多叠加(\d+)次/)}; p.mods = M_({atkP:p.perT.atkP}); p.modsDesc = "开启时每击中 1 名敌人攻击力提升（这里显示击中 1 名）"; p.once = true; p.charge = false; },
  "烛煌#0": (p,n) => { p.burst = 0; plain(p); p.over = [{pct:n(/攻击力(\d+)%的法术/), type:"法术", dur:n(/持续(\d+)秒/)}]; },
  "烛煌#1": (p,n) => { plain(p); p.mods = M_({dot:[{pct:n(/攻击力(\d+)%的法术/), type:"magic"}]}); p.modsDesc = "灼烧地段每秒伤害"; },
  "浊心斯卡蒂#1": (p,n) => { p.team = [{k:"inspire", v:n(/(\d+)%攻击力/)}]; },
  "浊心斯卡蒂#2": (p,n) => { p.noAttack = true; p.period = 1; p.hitScale = n(/每秒受到(\d+)%攻击力/); p.type = "真实"; p.periodAoe = true; p.team = [{k:"inspire", v:n(/斯卡蒂(\d+)%攻击力/)}]; },
  "魔王#1": (p,n) => { p.noAttack = true; p.type = ""; p.hitScale = 100; p.team = [{k:"inspire", v:n(/魔王(\d+)%攻击力的鼓舞/)}]; p.todo = "“微尘”碰撞敌人的真实伤害"; },
  "华法琳#1": (p,n) => { p.team = [{k:"atkP", v:n(/攻击力\+(\d+)%/), dur:n(/持续(\d+)秒/), one:true}]; },
  "克莱门莎#1": p => { p.targets = 6; p.todo = "漩涡的持续伤害和侵蚀损伤"; },
  "克莱门莎#2": p => { p.dur = INF; p.charge = false; p.todo = "侵蚀损伤爆发时的追加攻击"; },
  "耀骑士临光#1": (p,n,t) => { p.leave = true; p.burst = +(t.match(/部署时[^；]*?造成(\d+)%攻击力的真实伤害/)||[0,0])[1]; p.burstType = "真实"; p.burstAll = true; },
  "耀骑士临光#2": (p,n) => { p.burst = n(/造成(\d+)%耀骑士/); p.burstType = "真实"; p.burstAll = true; plain(p); p.opt = [{k:"blk", t:"目标被自己或「耀阳」阻挡", d:"攻击变为真实伤害"}]; p.fin = on => { if (on.blk) p.type = "真实"; }; },
  "史尔特尔#1": (p,n) => { p.hitScale = 100; p.single = n(/提升至(\d+)%/) / 100; },
  "史尔特尔#2": (p,n,t) => { p.opt = [{k:"stay", t:"有人持续治疗，一直不倒", d:"不算退场"}]; p.fin = on => { if (!on.stay) p.stay = Math.sqrt(2 * n(/（(\d+)秒后到达/) / (n(/最大生命(\d+)%/) / 100)) + +(t.match(/(\d+)秒后强制退出战场/)||[0,0])[1]; }; },
  "维娜·维多利亚#1": (p,n) => { const v = n(/技力回复速度\+([\d.]+)/); p.dropText = /被动效果/; p.opt = [{k:"near", t:"周围有 2 名以上友方单位", d:`技力回复+${v}/秒`, need:3}]; p.fin = on => { if (on.near) p.nMods = M_({spRegen:v}); }; },
  "酒神#1": p => { plain(p); p.todo = "本能的召唤和神经损伤"; },
  "逻各斯#1": (p,n) => { const T = p.dur, k = n(/提高至(\d+)倍/), up = n(/锁定(\d+)秒后/), a = n(/攻击力(\d+)%/); p.period = n(/每([\d.]+)秒/); p.hitScale = a*((1+k)/2*up + k*(T-up))/T; p.type = "法术"; p.scaleNote = "按锁定时间平均"; },
  "锏#0": p => { p.hits = 2; },
  "锏#1": (p,n,t) => { p.hits = 2; p.sureCrit = t; p.opt = [{k:"blk", t:"目标被阻挡", d:"变为 3 次斩击"}]; p.fin = on => { if (on.blk) p.hits = 3; }; },
  "锏#2": (p,n,t) => { p.anim = 3.5; p.burstT = 6; p.burst = n(/攻击力(\d+)%的物理/); p.burstHits = n(/总计(\d+)次/); p.burstType = "物理"; p.more = [{pct:n(/一次相当于攻击力(\d+)%/), n:1, type:"物理"}]; plain(p); p.sureCrit = t; },
  "山#2": (p,n) => { p.probQ = n(/几率提升至(\d+)%/)/100; },
  "机械师#1": p => { plain(p); p.todo = "屏障被摧毁时的伤害"; },
  "塔露拉#1": p => { p.dropText = /./; plain(p); p.todo = "受击触发的反击和攻击力叠加"; },
  "蕾缪安#1": (p,n) => { const e = n(/逐渐提升至(\d+)%/); p.hitScale = e; p.period = p.ammoT = 3 + 1.2; p.scaleNote = "瞄准 3 秒 + 1.2 秒后摇，按领袖已被通缉"; },
  "蕾缪安#2": (p,n) => { p.endHit = [{pct:n(/提升至攻击力的(\d+)%/), perAmmo:true, type:"物理"}]; p.ammoT = n(/每([\d.]+)秒/); },
  "斥罪#0": p => { plain(p); },
  "遥#1": p => { p.type = ""; p.todo = "治疗时对敌人的伤害"; },
  "遥#2": p => { p.type = ""; p.hitScale = 100; p.todo = "浮空期间的伤害"; },
};
// 天赋里给全队的加成。FACTION 是不在盟约里的势力 / 队伍
const FACTION = {
  "深海猎人":["幽灵鲨","归溟幽灵鲨","斯卡蒂","浊心斯卡蒂","歌蕾蒂娅","乌尔比安","安哲拉"],
  "米诺斯":["帕拉斯","摆渡人"], "乌萨斯学生自治团":["真理","烈夏","怒潮凛冬"], "拉特兰":["空弦","蕾缪安"],
};
// 每次攻击（或那一下）打到范围内所有敌人的技能
const ALLHIT = new Set(["镜匠#0","温蒂#1","灵知#1","W#1","寒檀#1","圣聆初雪#2","塔露拉#0","机械师#0","机械师#2","烛煌#2","霍尔海雅#2","凛御银灰#2"]);
// 近战干员里技能可以打空中敌人的（PRTS 备注「可对空」）
const AIRSKILL = new Set(["忍冬#1","玛恩纳#2","艾丽妮#2","老鲤#1","锏#2","焰尾#1","凛御银灰#1","凛御银灰#2","车尔尼#1"]);
const inGroup = (o, s, g) => CLASSES.includes(g) ? s.cls === g : FACTION[g] ? FACTION[g].includes(o.name) : (o.bonds||[]).includes(g);
function teamAuras(tt, o, s, field, foe){
  // 队友天赋文本 tt 对干员 o 的加成 → [{m, text, defOn}]
  const out = [], add = (m, mods, defOn, tm, off) => out.push({m:M_(mods), text:m[0], defOn, tm, off}); let m;
  const t = norm(tt);
  for (const m of t.matchAll(/所有(?:友方)?【([^】]+)】(?:职业)?(?:势力的)?干员的?(攻击力|攻击速度)\+([\d.]+)%?/g))
    if (inGroup(o, s, m[1])) add(m, m[2] === "攻击力" ? {atkP:+m[3]} : {aspd:+m[3]});
  if ((m = t.match(/(?:全场|所有)友方单位(?:攻速|攻击速度)\+([\d.]+)/))) add(m, {aspd:+m[1]});
  if ((m = t.match(/所有【([^】]+)】干员生命值高于\d+%时获得\+([\d.]+)%攻击力/)) && inGroup(o, s, m[1])) add(m, {atkP:+m[2]});
  if ((m = t.match(/所有【([^】]+)】干员的攻击回复技能每([\d.]+)秒回复(\d+)点技力/)) && inGroup(o, s, m[1])) add(m, {atkSp:m[3]/m[2]});
  if ((m = t.match(/所有【([^】]+)】干员的技力自然回复速度\+([\d.]+)/)) && inGroup(o, s, m[1])) add(m, {spRegen:+m[2]});
  if ((m = t.match(/周围8格内所有干员攻击力\+([\d.]+)%[^；]*?攻击力额外\+([\d.]+)%/))) add(m, {atkP:+m[1] + (foe === "普通" ? 0 : +m[2])}, "aura");
  if ((m = t.match(/周围8格内的近战友方单位攻击力\+([\d.]+)%/)) && /近战/.test(s.pos||"")) add(m, {atkP:+m[1]}, "aura");
  if ((m = t.match(/所有【([^】]+)】干员的初始技力\+(\d+)，且首次触发技能后攻击速度\+(\d+)/)) && inGroup(o, s, m[1])) { add(m, {initSp:+m[2]}); add(m, {aspd:+m[3]}, false, {cast:1}); }
  if ((m = t.match(/部署后经过(\d+)秒后，使所有【([^】]+)】干员获得抵抗，且攻击力\+(\d+)%/)) && inGroup(o, s, m[2])) add(m, {atkP:+m[3]}, false, {from:+m[1]});
  if ((m = t.match(/生命上限提高(\d+)，攻击力提高(\d+)，最多叠加(\d+)次，其他【([^】]+)】干员获得(\d+)%的提高效果/)) && inGroup(o, s, m[4])) add(m, {hpF:m[1]*m[3]*m[5]/100, atkF:m[2]*m[3]*m[5]/100}, false, null, true);
  if (/所有受击回复的技能在干员攻击时也回复1点技力/.test(t)) add(t.match(/所有受击回复的技能在干员攻击时也回复1点技力/), {hitSp:1});
  if ((m = t.match(/三名相同职业干员时所有干员攻击速度\+(\d+)/))){
    const n = {}; (field||[]).forEach(v => { const c = (src(v.name)||{}).cls; if (c) n[c] = (n[c]||0) + 1; });
    if (Object.values(n).some(x => x >= 3)) add(m, {aspd:+m[1]});
    const h = t.match(/三名不同职业干员时所有干员生命上限\+(\d+)%/); if (h && Object.keys(n).length >= 3) add(h, {hpP:+h[1]});
    const w = t.match(/四名【岁】干员时所有干员攻击力\+(\d+)%且(\d+)秒获得1点技力/);
    if (w && (field||[]).filter(v => (globalThis.DATA?.operators||[]).find(x => x.name === v.name)?.bonds.includes("岁")).length >= 4) add(w, {atkP:+w[1], spRegen:1/w[2]});
  }
  if (s.cls === "术师" && (m = t.match(/随机选择一名在场的【术师】干员，自身和其的攻击力\+(\d+)%/))){ const n = (field||[]).filter(v => (src(v.name)||{}).cls === "术师").length; add([m[0] + `（${n} 名术师平均）`], {atkP:Math.round(m[1]/n*10)/10}); }
  if ((m = t.match(/重构体周围友方单位的攻击力\+([\d.]+)%/))) add(m, {atkP:+m[1]}, "aura");
  return out;
}

/* ---------- 技能参数解析 ---------- */
function parseSkill(sk, rank, who, idx, tal, s){
  const lvKey = sk.lv[rank] ? rank : Object.keys(sk.lv).map(Number).sort((a,b)=>a-b).pop();
  const L = sk.lv[lvKey]; if (!L) return null;
  const d0 = L.d, d = skillText(d0);
  const p = {rank:lvKey, desc:d0, sp:sk.sp, trig:sk.trig, init:L.i, cost:L.c, dur:L.t,
    hitScale:100, hits:1, targets:1, burst:0, burstAll:false, type:"", noAttack:false, heal:false, charge:false};
  if (/停止攻击|不攻击/.test(d) && !/樱桃三号停止攻击/.test(d)) p.noAttack = true;
  if (/改为治疗|治疗友方/.test(d) || (s && s.branch === "护佑者" && sk.sp)) p.heal = true;
  let m;
  if ((m = d.match(/(?:立即|开启技能时|技能开启时|开启时)[^；]*?造成[^；]*?攻击力\s*([\d.]+)%\s*的?(?:范围|群体)?(物理|法术|真实)?伤害/)) && !/每秒|每次/.test(m[0])){
    p.burst = +m[1]; p.burstAll = /所有敌人|范围内|周围四格敌人/.test(m[0]); if (m[2]) p.burstType = m[2];
  }
  // “受到的物理与法术伤害”指承伤或易伤，不代表输出类型；“额外造成 X% 伤害”由 parseSegment 计为附加伤害
  const rest = (p.burst ? d.replace(m[0], "") : d)
    .replace(/受到的(?:所有|全部)?(?:(?:物理|法术|真实)[与和及、或/])*(?:物理|法术|真实)伤害/g, "受到的伤害")
    .replace(/机动盾牌防御力\+\d+%/g, "").replace(/(?:额外|附带|附加)(?:造成)?(?:一次)?(?:相当于)?(?:自身)?攻击力\s*[\d.]+%\s*的?(?:物理|法术|真实|元素)伤害/g, "");
  const H = "([\\d.]+)%", T = "(?:范围|群体)?(物理|法术|真实)?";
  if ((m = rest.match(/最高\s*([\d.]+)%\s*(?:的)?攻击力的?(物理|法术|真实)?伤害/))){
    p.hitScale = +m[1]; if (m[2]) p.type = m[2]; p.scaleNote = "按最高倍率";
  } else if ((m = rest.match(new RegExp("攻击力\\s*"+H+"\\s*的?(?:(?:\\d+|[一二两三四五])\\s*(?:连击|连发|连射)|(\\d+)次攻击)")))){
    p.hitScale = +m[1]; if (m[2]) p.hits = +m[2];
  } else if ((m = rest.match(new RegExp("(?:攻击|每次)(?:造成|变为|改为)?[^，；]*?攻击力\\s*"+H+"\\s*的?"+T+"(?:伤害|群体)")))){
    p.hitScale = +m[1]; if (m[2]) p.type = m[2];
  } else if ((m = rest.match(new RegExp("相当于\\s*"+H+"\\s*攻击力的(?:(物理|法术|真实)伤害|二连击)")))){
    p.hitScale = +m[1]; if (m[2]) p.type = m[2];
  } else if ((m = rest.match(/攻击力\s*([\d.]+)%\s*的?(?:范围|群体)?(物理|法术|真实)伤害/))) { p.hitScale = +m[1]; p.type = m[2]; }
  // 「下次攻击的攻击力提升至 X%」「每次攻击的攻击力提升至 X%」是倍率
  if (p.hitScale === 100 && (m = rest.match(/(?:^|[，；\s])(?:每次攻击|下次攻击|攻击)?(?:时|的)*攻击力(?:提升|提高)至\s*([\d.]+)%/))) p.hitScale = +m[1];
  if (p.hitScale === 100 && /仅攻击到一个敌人时/.test(rest) && (m = rest.match(/对其攻击力提升至\s*([\d.]+)%/))) p.hitScale = +m[1];
  if ((m = rest.match(/连续(?:攻击|射击)\s*(\d+|两|三|四)\s*次|攻击\s*(\d+|两|三|四)\s*次(?!后)|(\d+|二|两|三|四|五)\s*(?:连击|连射|连发)|造成(两|三)次相当于/)))
    p.hits = toN(m[1]||m[2]||m[3]||m[4]);
  if ((m = rest.match(/(?:同时攻击|攻击范围内至多|可以攻击)\s*(\d+|两|三|四|五)\s*(?:个|名)?(?:目标|敌人|敌方单位)/))) p.targets = toN(m[1]);
  if ((m = rest.match(/(?:攻击对|对(?:前方|周围)[^，；]{0,3}?(?:最多)?|攻击周围最多|周围的)\s*(\d+|两|三|四|五)\s*[个名](?:地面)?(?:目标|敌人)/)) && !p.heal) p.targets = toN(m[1]);
  if (who && ALLHIT.has(who+"#"+idx) || /同时攻击阻挡的所有敌人|攻击所有阻挡的敌人/.test(rest) && who !== "塔露拉") p.targets = 99;
  if ((m = rest.match(/持续锁定(\d+)个敌人/))) p.targets = +m[1];
  if ((m = rest.match(/穿过(\d+)个目标/))) p.targets = +m[1];
  if (who && AIRSKILL.has(who+"#"+idx)) p.air = true;
  if ((m = d.match(/技能结束后(?:干员|自身)晕眩(\d+)秒/))) p.stun = +m[1];
  if ((m = rest.match(/攻击目标数\s*\+\s*(\d+)|额外攻击\s*(\d+|一|两|三)\s*(?:个|名)(?:目标|敌人)/))) p.targets = 1 + toN(m[1]||m[2]);
  if (!p.type && (m = rest.match(/伤害类型变为(物理|法术|真实)|普通攻击造成(法术)伤害/))) p.type = m[1]||m[2];
  if (!p.type && /物理伤害/.test(rest) && p.hitScale!==100) p.type = "物理";
  // 停止攻击、改为每 X 秒造成一次伤害（塔露拉「日冕重烈」召唤簇火、隐德来希「绯红壁合」）
  if (p.noAttack && !/弹药/.test(d) && (m = d.match(/每\s*([\d.]*)\s*秒[^；。]*?攻击力\s*([\d.]+)%\s*的?(?:范围|群体)?(物理|法术|真实)伤害/))){
    p.period = +m[1] || 1; p.hitScale = +m[2]; p.type = m[3]; p.periodAoe = /范围|群体|所有/.test(m[0]);
  }
  if (p.noAttack && /飞轮/.test(d) && /每秒造成/.test(d)){ p.period = 1; p.periodAoe = true; }
  if (/持续时间无限|在下列状态和初始状态间切换/.test(d)) p.dur = INF;
  if (!p.dur || p.dur <= 0) p.charge = true;
  if ((m = d.match(/攻击装有\s*(\d+)\s*发(?:弹药|子弹)/)) && !p.heal){
    p.ammo = +m[1]; p.charge = false;
    // 维伊：储存能量的跳跃伤害只在没有目标时才有，打领袖时就是普通攻击 + 攻速
    if (/储存的能量/.test(d)){ p.hitScale = 100; p.type = ""; p.todo = "按每次攻击消耗 1 发弹药估算，实际只有发射储存的能量才消耗，持续时间可能更长"; }
  }
  // 部署即生效的被动技能（「部署后 25 秒内攻击力+120%」）
  if (!sk.sp && (m = d.match(/部署后[^；]*?(\d+)秒内/) || (L.t > 0 && [0, L.t]))) p.openT = +m[1];
  if (!sk.sp) p.charge = false;
  if (who && SKFIX[who+"#"+idx]){
    const n = re => { const x = d0.match(re); if (!x) throw Error(who+" 技能"+(idx+1)+" 描述已变化："+re); return +x[1]; };
    try { SKFIX[who+"#"+idx](p, n, tal||"", d0); } catch(e){ p.fixError = e.message; }
  }
  return p;
}

/* ---------- 收集作用于某干员的效果 ---------- */
function bondNote(name, strat, L){
  switch(name){
    case "炎": return "未计入随机元素损伤及恢复加速，无法确定各元素的爆发时点。";
    case "萨尔贡": return "未计入流沙覆盖、迟钝与束缚。每5秒法伤 " + (5000+25*L) + "，技能期间每秒法伤 " + (1200+8*L) + "。";
    case "卡西米尔": return "真伤按部署和开技能后30秒内的普通攻击及技能攻击计算。未计入替补上场、额外部署和非攻击伤害触发。";
    case "叙拉古": return strat==="量体裁衣"
      ? "量体裁衣替换隐匿。65% 概率附加异常（冷却0.2秒，时长 "+(1.5+0.003*L).toFixed(3)+" 秒，麻痹除外）。同时有两种异常时每秒 "+(1400+12*L)+" 真实溅射伤害，未计入异常覆盖和溅射。"
      : "未计入隐匿、恐惧及共享保底计数触发的真实伤害。";
    case "谢拉格": return strat==="不融信念"
      ? "不融信念替换寒风。不眠雪山（雪山巨人）生命 "+Math.round(33000*(1+0.02*L))+"、攻击 "+Math.round(1500*(1+0.01*L))+"、阻挡5、技能技力14。未计入移动、形态切换与伤害。"
      : "未计入寒风的寒冷覆盖时间，对寒冷目标的加成需手动选择。";
    default: return "";
  }
}
// 写法特殊、通用解析读不对的装备：[修正, 说明, {cond 条件项, on 默认算上, skill 只在技能期间, tm}]
const hammers = f => [...new Set((f||[]).flatMap(v => (v.equips||[]).filter(e => /^(?:战栗|坚固|加速|灼燃|电流)维式重锤$/.test(e))))];
const EQFIX = {
  "源石溶剂": () => [[{atkP:40}, "攻击力+40%"]],
  "乌萨斯呼吸器": () => [[{atkP:20}, "攻击力+20%"], [{atkP:40}, "再部署 2 次后攻击力再+40%", {cond:1}]],
  "伊比利亚骨刺刀": () => [[{extra:[{n:1, pct:25, type:"magic"}]}, "每次命中额外 1×25% 法术伤害"]],
  "动能单手弩": () => [[{prob:[{q:.3, mul:1.3}]}, "30% 几率攻击力提升至130%（按期望计入）"]],
  "动能轰击弩": () => [[{prob:[{q:.3, mul:1.3}]}, "30% 几率攻击力提升至130%（按期望计入）"], [{aspd:120, extra:[{n:.3, pct:100, type:"phys"}]}, "攻速+120（叠满 60 次），叠满后每次攻击 30% 几率额外 100% 物理伤害（按期望计入）", {cond:1, on:"stack"}]],
  "汲取者之镰": () => [[{atkP:30, aspd:30}, "攻击力+30%、攻速+30"], [{atkP:30, aspd:30}, "技能期间翻倍：再+30%、+30", {skill:1}]],
  "叙拉古正装": () => [[{aspd:15}, "攻速+15（左右两侧队友的 +10 请在他们的「手动额外加成」里填）"]],
  "蜂鸣器": () => [[{hpP:40}, "生命上限+40%"]],
  "不屈弹射器": () => [[{hpP:-30}, "生命上限-30%"]],
  "歌利亚头盔": (u, ctx) => [[{hpP:25}, "生命上限+25%"], [{hpP:15}, "身前一格没有其他干员：生命上限再+15%", {cond:1, on:(ctx.field||[]).length < 2 && "pos"}]],
  "佣兵名牌": (u, ctx) => { const st = ctx.state.res, n = Math.min(8, Object.keys(st).filter(k => st[k] && st[k].level > 0).length); return n ? [[{atkP:6*n, hpP:6*n}, `${n} 种激活盟约：攻击力、生命上限+${6*n}%`]] : []; },
  "炎国短刀": () => [[{atkP:5}, "每开启一次技能攻击力+5%（最多 10 次）", {tm:{per:10}}]],
  "迅捷作战粮": (u, ctx) => { const b = ctx.unitBonds(u), my = new Set(b.base.concat(b.iso)), n = (ctx.field||[]).filter(v => { if (v.name === u.name) return false; const w = ctx.unitBonds(v); return w.base.concat(w.iso).some(x => my.has(x)); }).length; return [[{initSp:3 + 3*n}, `部署时技力+${3 + 3*n}（同盟约的其他干员 ${n} 名）`]]; },
  "终极维式重锤": (u, ctx) => { const h = hammers(ctx.field); return h.length ? [[{atkP:20*h.length, aspd:h.includes("加速维式重锤") ? 30 : 0}, `场上 ${h.length} 种特殊维式重锤：攻击力+${20*h.length}%${h.includes("加速维式重锤") ? "、攻速+30" : ""}`]] : []; },
};
function unitEffects(u, pos, ctx){
  // ctx: {state(compute结果), layersOf, lineupUnits:[{u,zone,i}], D, unitBonds}
  const notes = [];
  const list = []; // {key, src, text, cond, skillOnly, m, desc}
  const o = ctx.OPS[u.name], s = src(u.name);
  const add = (key, srcLabel, text, opts={}) => {
    let required = 0;
    text.split(/ \/ |；/).forEach((seg, si) => {
      // 同一档位分号后的子句也受人数限制。
      const gate = seg.match(/^<在场(\d+)名/);
      if (gate) required = +gate[1];
      if (opts.total < required) return;
      if (key==="bond:卡西米尔" && /真实伤害/.test(seg)) return; // 时间轴单独计算
      if (!seg.trim()) return;
      let applicable = true, forced = opts.forced;
      // <在场N名> / <达到N层>
      const m1 = seg.match(/^<在场(\d+)名/); if (m1 && opts.total !== undefined && opts.total < +m1[1]) applicable = false;
      const m2 = seg.match(/^<(?:达到|首次到达)(\d+)层>/); if (m2 && opts.layers !== undefined && opts.layers < +m2[1]) applicable = false;
      if (!applicable) return;
      let segT = opts.layers !== undefined ? subLayers(seg, opts.layers) : seg;
      // 「【X】干员…至120%，精锐【X】干员…至140%」：初始干员只拿前半句
      if (!u.elite) segT = segT.replace(/[，,]\s*精锐【[^】]+】[^，；]*/g, "");
      if (/^携带装备的/.test(segT.replace(/<[^>]*>|【(?:基础|进阶|基础&进阶)】/g, "").trim()) && !u.equips.some(Boolean)) return;
      if (/流沙/.test(segT)) return;   // 流沙只在开技能时才有，覆盖范围算不出来（见下方说明）
      const items = parseSegment(segT, {layersOf:ctx.layersOf, equipCount:u.equips.filter(Boolean).length, foe:ctx.foe});
      if (!items.length) return;
      // 范围过滤（盟约）
      if (opts.scope){
        const sc = opts.scope(segT); if (sc === false) return;
        if (sc === "cond" || sc === "aura" || sc === "enemy") items.forEach(it => { it.cond = true; if (sc !== "cond") it.defOn = sc; });
      }
      // 精锐限定
      if (/精锐【/.test(segT) && !u.elite) return;
      const k = `${key}#${si}`;
      list.push({key:k, src:srcLabel, text:segT.replace(/【(?:基础|进阶|基础&进阶)】/g,""), items, cond: items.some(it=>it.cond), defOn: (items.find(it=>it.defOn)||{}).defOn || false});
    });
  };
  const st = ctx.state.res;
  const myBonds = new Set(ctx.unitBonds(u).base.concat(ctx.unitBonds(u).iso));
  const isHarmony = myBonds.has("调和") && st["调和"].level > 0;
  const ranged = s && /远程/.test(s.pos||"");
  const cls = s ? s.cls : "";
  // 1. 盟约
  ctx.D.bonds.forEach(b => {
    const r = st[b.name]; if (!r || r.level < 1) return;
    if (b.name === "独行" && r.count !== 1) return;
    let member = myBonds.has(b.name) || (isHarmony && b.category === "核心盟约");
    if (b.name === "绝技") member = !!u.elite;
    if (pos.zone !== "field") return;
    const L = ctx.layersOf(b.name);
    if (member && r.total >= 6){
      const note = bondNote(b.name, ctx.strat?.name, L);
      if (note) notes.push("【"+b.name+"】"+note);
      if (b.name==="卡西米尔"){
        const m = b.effect.match(/部署后(\d+)秒内攻击时附带攻击力([\d.]+)%的真实伤害/);
        if (m) list.push({key:"kazWindow", src:"盟约【卡西米尔】", text:m[0], cond:false,
          items:[{m:emptyMods(), cond:false, desc:"按攻击时间计入，窗口刷新不叠加", seconds:+m[1], ratio:+m[2]/100}]});
        else notes.push("未计入卡西米尔真实伤害，效果格式已变化");
      }
    }
    if (b.name === "伊比利亚" && member){   // 命中叠加的持续伤害。上限 10 层是挂在目标身上的，按场上【伊比利亚】干员平分
      const m = subLayers(b.effect, L).match(/每秒受到([\d.]+)%攻击力（至多叠加(\d+)次）的持续法术伤害，持续(\d+)秒/), n = Math.max(1, (ctx.field||[]).filter(v => ctx.OPS[v.name].bonds.includes(b.name)).length), k = r.total >= 6 ? 2 : 1;
      if (m) list.push({key:"bond:伊比利亚#dot", src:"盟约【伊比利亚】", text:m[0], cond:false, defOn:false, items:[{m:M_({dot:[{pct:m[1]*k, type:"magic", stack:m[2]/n, sec:+m[3]}]}), cond:false, skillOnly:false, desc:`目标每秒受到 ${Math.round(m[1]*k*100)/100}% 攻击力法术伤害 × 最多 ${Math.round(m[2]/n*10)/10} 层（目标身上共 ${m[2]} 层，${n} 名干员平分）`}]});
    }
    if (b.name === "迅捷"){
      const q = member && subLayers(b.effect, L).match(/有([\d.]+)%概率立刻回复(\d+)点技力/), a = subLayers(b.effect, L).match(/<达到(\d+)层>所有干员技能结束时有等概率额外回复(\d+)点技力/), p0 = subLayers(b.effect, L).match(/有([\d.]+)%概率/);
      const v = (q ? Math.min(1, q[1]/100) * q[2] : 0) + (a && p0 && L >= +a[1] ? Math.min(1, p0[1]/100) * a[2] : 0);
      if (v > 0) list.push({key:"bond:迅捷#sp", src:"盟约【迅捷】", text:b.effect.split(" / ")[0], cond:false, defOn:false, items:[{m:M_({endSp:v}), cond:false, skillOnly:false, desc:`每次技能结束时平均回 ${Math.round(v*10)/10} 技力（按几率期望）`}]});
    }
    const zjEnh = b.name === "精准" && r.total >= 3 && ranged && !member;
    add("bond:"+b.name, `盟约【${b.name}】`, b.effect, {total:r.total, layers:L, scope: seg => {
      if (/所有干员|所有地面干员/.test(seg) && !/所有【/.test(seg)) return /地面/.test(seg) && ranged ? false : true;
      if (/精锐状态的干员/.test(seg)) return !!u.elite;
      if (/场上所有敌人/.test(seg)) return "enemy";
      if (member) return true;
      if (zjEnh) return true;
      // 「【X】干员及周围N格的干员」：本工具不知道站位，默认按站在 X 旁边算（可以取消勾选）
      if (/周围\d+格|相邻/.test(seg) && /【[^】]+】干员及/.test(seg)) return "aura";
      return false;
    }});
  });
  list.forEach(r => { const m = r.key === "bond:卡西米尔#0" && r.text.match(/每次有干员部署时【卡西米尔】干员攻击力\+([\d.]+)%（至多\+([\d.]+)%）/); if (!m) return;
    const n = (ctx.field||[]).length, v = Math.min(+m[2], m[1]*n); r.cond = r.defOn = false;
    r.items = [{m:M_({atkP:v}), cond:false, skillOnly:false, desc:`攻击力+${Math.round(v*100)/100}%（开场部署 ${n} 名干员，每名 +${m[1]}%，上限 ${m[2]}%）`}]; });
  list.forEach(r => { if (/^bond:莱塔尼亚#/.test(r.key) && /一个乐部/.test(r.text)) r.items = r.items.filter(it => !it.m.aspd); });
  for (let i = list.length - 1; i >= 0; i--) if (!list[i].items.length) list.splice(i, 1);
  // 1.4 领袖模拟：小怪被击倒带来的效果（平均值）
  const F = ctx.fight;
  if (F && pos.zone === "field"){
    if (F.leAura > 0 && myBonds.has("莱塔尼亚")){ const mm = emptyMods(); mm.aspd = F.leAura; list.push({key:"fight:le", src:"「一个乐部」在场", text:"每个「一个乐部」在场时【莱塔尼亚】干员攻速+20（可叠加），这里取战斗中的平均个数", items:[{m:mm, cond:false, skillOnly:false, desc:`攻速+${Math.round(F.leAura*10)/10}（平均 ${Math.round(F.leAura/2)/10} 个乐部）`}], cond:false, defOn:false}); }
    const drum = u.equips.filter(e => e === "莱塔尼亚小鼓").length;
    if (F.killRate > 0 && drum){ const mm = emptyMods(); mm.spRegen = 2 * F.killRate; list.push({key:"fight:drum", src:"装备「莱塔尼亚小鼓」", text:"攻击范围内每次有单位被击倒时回复2技力", items:[{m:mm, cond:false, skillOnly:false, desc:`技力回复+${Math.round(mm.spRegen*100)/100}/秒（按小怪击倒数）`}], cond:false, defOn:false}); }
  }
  // 1.5 其他战场干员天赋挂在敌人身上的减益：「攻击使目标…受到的法术伤害提高 N 点」
  if (pos.zone === "field") (ctx.field || []).forEach(v => {
    const vs = src(v.name), vo = ctx.OPS[v.name]; if (!vs || !vo) return;
    const tt = activeTalents(v, vo, vs).map(x => x.text).join("；");
    if (v.name !== u.name || /三名相同职业干员时|攻击力的精力充沛/.test(tt)) teamAuras(tt, o, s || {}, ctx.field, ctx.foe).forEach((a, i) => {
      const on = a.defOn || false, cd = !!on || !!a.off;
      list.push({key:"team:"+v.name+"#"+i, src:`队友天赋（${v.name}）`, text:a.text, items:[{m:a.m, cond:cd, defOn:on, skillOnly:false, ...(a.tm ? {tm:a.tm} : {}),
        desc:[a.off && "叠满后", a.m.hpP && `生命上限+${a.m.hpP}%`, a.m.hpF && `生命上限+${a.m.hpF}`, a.m.atkF && `攻击力+${a.m.atkF}`, a.m.atkP && `攻击力+${a.m.atkP}%`, a.m.aspd && `攻速+${a.m.aspd}`, a.m.spRegen && `技力回复+${a.m.spRegen}/秒`, a.m.atkSp && `攻击回复技能额外 ${a.m.atkSp} 技力/秒`, a.m.initSp && `初始技力+${a.m.initSp}`, a.m.hitSp && "受击回复技能攻击时也回 1 技力"].filter(Boolean).join("，") + (a.tm ? a.tm.cast ? "（第一次开技能后）" : `（第 ${a.tm.from} 秒起）` : "")}], cond:cd, defOn:on});
    });
    const foe = (key, text, mods, desc) => list.push({key, src:`天赋（${v.name}）`, text, items:[{m:M_(mods), cond:true, defOn:"enemy", skillOnly:false, desc}], cond:true, defOn:"enemy"});
    const mm = tt.match(/攻击使目标[^；]*?法术抗性-(\d+)[^；]*?受到的法术伤害提高\s*(\d+)\s*点/);
    if (mm) foe("foe:"+v.name, mm[0], {magicFlat:+mm[2], enemyResF:+mm[1]}, `敌人法抗 -${mm[1]}，受到的法术伤害每次 +${mm[2]}`);
    const dd = tt.match(/攻击使目标[^；]*?防御力降低(\d+)%（最多叠加(\d+)次）/);
    if (dd) foe("foe:"+v.name, dd[0], {enemyDefP:dd[1]*dd[2]}, `敌人防御 -${dd[1]*dd[2]}%（叠满）`);
    const vv = tt.match(/攻击范围内的敌人受到(\d+)%的脆弱效果[^；]*?提升至(\d+)%/);
    // 需要敌人被寒冷 / 停顿 / 残血才有的脆弱：领袖常常免疫，默认不算，可以自己勾上
    const cv = tt.match(/范围内寒冷的敌人受到(\d+)%的脆弱|生命少于40%时，令其获得(\d+)%的脆弱|被停顿的敌人[^；]*?(\d+)%的脆弱/);
    if (cv){ const x = +(cv[1]||cv[2]||cv[3]); list.push({key:"foe:"+v.name, src:`天赋（${v.name}）`, text:cv[0], items:[{m:M_({vuln:x}), cond:true, skillOnly:false, desc:`敌人受到的伤害 +${x}%`}], cond:true, defOn:false});
      if (/冻结的敌人脆弱效果提升至2倍/.test(tt)) list.push({key:"foe:"+v.name+"#ice", src:`天赋（${v.name}）`, text:"范围内冻结的敌人脆弱效果提升至2倍", items:[{m:M_({vuln:2*x}), cond:true, skillOnly:false, desc:`敌人受到的伤害 +${2*x}%（被冻结时，和寒冷取高的）`}], cond:true, defOn:false}); }
    if (vv){ const T = +(vv[0].match(/停留超过(\d+)秒/)||[0,7])[1] + (F && F.pre || 0);
      list.push({key:"foe:"+v.name, src:`天赋（${v.name}）`, text:vv[0], cond:true, defOn:"enemy", items:[{m:M_({vuln:+vv[1]}), tm:{until:T}, desc:`敌人受到的伤害 +${vv[1]}%`}, {m:M_({vuln:+vv[2]}), tm:{from:T}, desc:`停留 ${T - (F && F.pre || 0)} 秒后 +${vv[2]}%`}].map(x => ({cond:true, defOn:"enemy", skillOnly:false, ...x}))}); }
    const wanted = tt.match(/精英或领袖敌人在拉特兰干员的攻击范围内停留超过(\d+)秒后被通缉，受到拉特兰干员的攻击时伤害提升(\d+)%/);
    if (wanted && ctx.foe !== "普通" && FACTION["拉特兰"].includes(u.name)) list.push({key:"foe:"+v.name, src:`天赋（${v.name}）`, text:wanted[0], cond:true, defOn:"enemy", items:[{m:M_({dmg:[1 + wanted[2]/100]}), tm:{from:+wanted[1] + (F && F.pre || 0)}, cond:true, defOn:"enemy", skillOnly:false, desc:`被通缉的敌人受到的伤害 +${wanted[2]}%（停留 ${wanted[1]} 秒后）`}]});
    const nb = v.name !== u.name && subLayers(v.elite && vo.trait_elite || vo.trait || "", 0).match(/部署时【([^】]+)】盟约每叠加(\d+)层，使自身及周围四格的干员(攻击速度|攻击力)\+(\d+)%?，持续(\d+)秒/);
    if (nb){ const k = Math.floor((ctx.layersOf(nb[1])||0) / nb[2]) * nb[4], ak = nb[3] === "攻击力";
      if (k > 0) list.push({key:"team:"+v.name+"#t", src:`队友特质（${v.name}）`, text:nb[0], cond:true, defOn:"aura", items:[{m:M_(ak ? {atkP:k} : {aspd:k}), tm:{until:+nb[5]}, cond:true, defOn:"aura", skillOnly:false, desc:`${ak ? "攻击力" : "攻速"}+${k}${ak ? "%" : ""}（前 ${nb[5]} 秒）`}]}); }
  });
  // 2. 装备（基础效果）
  u.equips.filter(Boolean).forEach((e, i) => {
    const E = ctx.EQUIP[e]; if (!E) return;
    if (e==="源石溶剂") notes.push("未计入源石溶剂对携带者的持续伤害。");
    if (EQFIX[e]){ EQFIX[e](u, ctx).forEach(([m, desc, x = {}], k) => list.push({key:`eq:${i}:${e}#${k}`, src:`装备「${e}」`, text:E.effect.replace(/【(?:基础|进阶|基础&进阶)】/g, "").split(" / ")[0],
      items:[{m:M_(m), cond:!!x.cond, skillOnly:!!x.skill, desc, ...(x.on ? {defOn:x.on} : {}), ...(x.tm ? {tm:x.tm} : {})}], cond:!!x.cond, defOn:x.on || false})); return; }
    const parts = E.effect.split(" / ");
    const basic = parts.filter(p => !/^【进阶】/.test(p)).join(" / ");
    add(`eq:${i}:${e}`, `装备「${e}」`, basic, {scope: seg => /左右两侧的我方干员/.test(seg) ? true : true});
  });
  // 2.5 策略（只算直接影响战斗的被动策略）
  if (ctx.strat && pos.zone === "field"){
    const SN = ctx.strat.name, srcL = `策略「${SN}」`;
    const sAdd = (text, mods, cond) => { const m = Object.assign(emptyMods(), mods);
      list.push({key:"strat:" + SN, src:srcL, text, items:[{m, cond:!!cond, skillOnly:false, desc:text}], cond:!!cond}); };
    if (SN === "众志合一"){
      const n = Object.keys(st).filter(k => st[k] && st[k].level > 0).length;
      const p = n >= 5 ? 40 : n >= 4 ? 30 : n >= 3 ? 20 : 0;
      if (p) sAdd(`场上 ${n} 种激活盟约：攻击力、生命上限 +${p}%`, {atkP:p, hpP:p});
    } else if (SN === "统御号令"){
      const n = (st["绝技"] || {}).count || 0;
      if (u.elite && n) sAdd(`场上 ${n} 名精锐干员：攻击力、生命上限 +${10 * n}%`, {atkP:10 * n, hpP:10 * n});
    } else if (SN === "以己之长"){
      sAdd("物理 / 法术伤害变为弱点伤害（取较高者）", {weak:true});
      if (u.elite) sAdd("精锐：攻击力 +16%，攻击速度 +16", {atkP:16, aspd:16});
    } else if (SN === "食腐之蝶"){
      sAdd("我方每有 1 名干员被击倒，攻击力 +20%（这里按 1 名算，最多 +200%）", {atkP:20}, true);
    }
  }
  // 3. 卫戍特质
  const trait = u.elite && o.trait_elite ? o.trait_elite : o.trait;
  if (trait) add("trait", u.elite ? "精锐特质" : "特质", trait);
  if (trait && /层数|叠层|至多叠加\d+层/.test(trait))
    notes.push("未计入特质自动叠层和上限变化，按手填层数计算。");
  if (trait && /售出|资金|招募|刷新|获得一件|获得两件|盟约之币/.test(trait))
    notes.push("未计入休整期的经济、招募和物资变化。");
  if (trait && o.trait_type==="作战能力" && !list.some(x=>x.key.startsWith("trait#")) && !/寒冷/.test(trait))
    notes.push("未计入特质："+trait);
  if (trait && /寒冷/.test(trait)) notes.push("未计入特质施加的寒冷状态。");
  if (o.name==="镜匠") notes.push("未计入狂躁损伤、受击转化和元素爆发回血。");
  if (o.name==="诗怀雅") notes.push("未计入近战队友光环和技能对光环的增幅。");
  if (o.name==="截云") notes.push("飞轮按目标持续在范围内估算，未计入飞行时间和减速。");
  if (!s) return {list, notes:["无属性数据"]};
  // 4. 天赋（按精英阶段/模组等级选择变体）
  const cfg = config(u, o.tier);
  const modSel = moduleOf(u, cfg, s);
  const groups = talentGroups(u, cfg, s, modSel);
  const ownText = t0 => { const t = t0.replace(/，其他[^，；]*弹药上限\+\d+/, ""); return o.name === "引星棘刺" ? t.replace(/，攻击范围内存在其他干员时.*$/, "")
    : o.name === "烈夏" ? t.replace(/开启技能时，【乌萨斯学生自治团】干员(攻击速度\+\d+)，持续至技能结束/, "技能期间$1")
    : o.name === "怒潮凛冬" ? t.replace(/技能期间所有场上干员攻击力和防御力\+(\d+)%，【乌萨斯学生自治团】干员获得加成效果翻倍/, (x, v) => `技能期间攻击力和防御力+${2*v}%`)
    : o.name === "黍" ? t.replace(/在场时，场上有三名不同职业.*$/, "") : o.name === "黑键" ? t.replace(/储存的攻击能量造成的伤害提升至\d+%，?/, "") : t; }; // 只对储存的能量生效
  Object.values(groups).forEach(t => add("tal:"+t.g, `天赋「${t.name}」`, ownText(t.text), {scope: seg => /造成首次伤害后，\d+秒内/.test(seg) ? "cond" : /^(?:自身|在场时)/.test(seg) || /^攻击敌人时|攻击目标周围没有其他敌人|攻击时对攻击目标中/.test(seg) || !/身后|身前|其余|其他|两侧|周围|相邻/.test(seg) || /自身及/.test(seg) ? true : false}));
  const ownTal = Object.values(groups).map(t => norm(t.text)).join("；"); let tk;
  const kill = (text, m, desc) => list.push({key:"tal:kill", src:"天赋（击倒叠层）", text, items:[{m:M_(m), cond:true, skillOnly:false, desc}], cond:true, defOn:false});
  if ((tk = ownTal.match(/自身的生命上限提高(\d+)，攻击力提高(\d+)，最多叠加(\d+)次/) || ownTal.match(/乌尔比安的生命上限提高(\d+)，攻击力提高(\d+)，最多叠加(\d+)次/))) kill(tk[0], {hpF:tk[1]*tk[3], atkF:tk[2]*tk[3]}, `叠满 ${tk[3]} 次：攻击力+${tk[2]*tk[3]}、生命上限+${tk[1]*tk[3]}`);
  if ((tk = ownTal.match(/击杀一名敌人时，夕获得(\d+)%攻击力，最多可叠加(\d+)层/))) kill(tk[0], {atkP:tk[1]*tk[2]}, `叠满 ${tk[2]} 层：攻击力+${tk[1]*tk[2]}%`);
  if ((tk = ownTal.match(/每击倒过一种敌人，自身造成的伤害\+(\d+)%，最多叠加(\d+)次/))){ list.splice(0, list.length, ...list.filter(x => !(/^tal:/.test(x.key) && /每击倒过一种敌人/.test(x.text)))); kill(tk[0], {dmg:[1 + tk[1]*tk[2]/100]}, `击倒过 ${tk[2]} 种敌人：伤害×${1 + tk[1]*tk[2]/100}`); }
  if (/所有受击回复的技能在干员攻击时也回复1点技力/.test(ownTal)) list.push({key:"tal:hitsp", src:"天赋", text:"所有受击回复的技能在干员攻击时也回复1点技力", items:[{m:M_({hitSp:1}), cond:false, skillOnly:false, desc:"受击回复技能攻击时也回 1 技力"}], cond:false, defOn:false});
  const mt = modSel && modSel.m.trait && norm(modSel.m.trait), mv = mt && mt.match(/（防御力\+(\d+)%，法术抗性\+(\d+)），技能开启时保留部分效果（防御力\+(\d+)%，法术抗性\+(\d+)）/);
  if (mv) list.push({key:"modtrait#0", src:`模组「${modSel.m.name}」特性`, text:mt, items:[{m:M_({defP:+mv[1], res:+mv[2]}), cond:false, skillOnly:false, normOnly:true, desc:`平时防御力+${mv[1]}%、法抗+${mv[2]}`}, {m:M_({defP:+mv[3], res:+mv[4]}), cond:false, skillOnly:true, desc:`防御力+${mv[3]}%、法抗+${mv[4]}`}], cond:false, defOn:false});
  else if (mt) add("modtrait", `模组「${modSel.m.name}」特性`, modSel.m.trait);
  // 天赋范围只对特定职业 / 势力生效、而自己不在其中的，不算在自己身上
  for (let i = list.length - 1; i >= 0; i--){
    const g = /^tal:/.test(list[i].key) && list[i].text.match(/所有(?:友方)?【([^】]+)】(?:职业)?干员/);
    if (g && (CLASSES.includes(g[1]) || FACTION[g[1]] || g[1] === "罗德岛") && !inGroup(o, s, g[1])) list.splice(i, 1);
  }
  // 取决于场上人数的天赋
  const F0 = ctx.field || [], fixRow = (re, fn) => list.forEach(x => { if (/^tal:/.test(x.key) && re.test(x.text)) fn(x); });
  const setOn = (x, d) => { x.defOn = d; x.items.forEach(it => { it.cond = x.cond = !!d; it.defOn = d; }); };
  fixRow(/随机选择一名在场的【术师】干员/, x => { if (F0.some(v => (src(v.name)||{}).cls === "术师")) setOn(x, false); });
  fixRow(/^携带可露希尔时/, x => setOn(x, false));
  fixRow(/此范围内每个友方单位使维娜攻击力\+/, x => { const n = Math.min(2, F0.length - 1); if (n > 0){ x.items = x.items.map(it => ({...it, m:{...it.m, atkP:it.m.atkP*n}, desc:`攻击力+${it.m.atkP*n}%（按周围 ${n} 名队友）`})); setOn(x, "aura"); } });
  fixRow(/^精英或领袖敌人在拉特兰干员/, x => { x.items = []; });   // 和队友一起按 foe: 计
  for (let i = list.length - 1; i >= 0; i--) if (!list[i].items.length) list.splice(i, 1);
  const allText = Object.values(groups).map(t => t.text).join("；");
  if (/召唤|可以使用一个|小自在|支援装置|造型仪|打字机|结构性原理|蓄水炮/.test(norm(allText)) && !/^(?:塔露拉)$/.test(o.name)) notes.push("未计入召唤物 / 装置本身的伤害。");
  if (/元素伤害|灼燃损伤|神经损伤|凋亡损伤|侵蚀损伤/.test(allText + s.skills.map(x => Object.values(x.lv).map(l => l.d).join()).join()) && o.name !== "塔露拉") notes.push("未计入元素损伤和元素伤害。");
  if (s.branch === "决战者") notes.push("决战者只有阻挡敌人时才正常回复技力，这里按一直阻挡算。");
  if (s.branch === "猎手") notes.push("未计入猎手的子弹消耗和装填。");
  return {list, notes, cls, talText: Object.values(groups).map(t => t.text).join("；")};
}
function activeTalents(u, o, s){ const cfg = config(u, o.tier); return Object.values(talentGroups(u, cfg, s, moduleOf(u, cfg, s))); }
function talentGroups(u, cfg, s, modSel){
  const groups = {};
  s.talents.forEach(t => {
    if (/潜能|提升[ⅠⅡ]|后备/.test(t.cond + t.g) || /^精通/.test(t.g)) return;
    if (/级/.test(t.cond) && !/^精英\d \d+级$/.test(t.cond) && !/[XYΔ]模组\d级|^精英\d 模组\d级/.test(t.cond)) return;   // 集成战略、生息演算等其他模式的专属模组
    const e = +(t.cond.match(/精英(\d)/)||[0,0])[1];
    const mm = t.cond.match(/([XYΔ])?模组(\d)级/);
    const lvReq = t.cond.replace(/模组\d级/,"").match(/(\d+)级/);
    if (e > cfg.e) return;
    if (lvReq && +lvReq[1] > cfg.lv && e === cfg.e) return;
    if (mm){
      if (!modSel || modSel.stage < +mm[2]) return;
      if (mm[1] && modSel.letter && mm[1] !== modSel.letter) return;
    }
    groups[t.g] = t;
  });
  return groups;
}
function moduleOf(u, cfg, s){
  if (!cfg.mod || !s.modules.length || cfg.e < 2) return null;
  const i = Math.min(u.mod ?? 0, s.modules.length-1);
  if (i < 0) return null;
  const m = s.modules[i];
  return {m, idx:i, stage:cfg.mod, letter:(m.type.match(/-(.)$/)||[])[1]||""};
}

/* ---------- 主计算 ---------- */
function dmgType(s, skillType){
  if (skillType === "法术") return "magic"; if (skillType === "真实") return "true"; if (skillType === "物理") return "phys";
  if (!s) return "phys";
  if (s.branch === "守护者") return "phys";
  if (/^攻击造成法术伤害/.test(s.trait)) return "magic";
  if (s.cls === "医疗" || /^恢复友方|^不攻击，持续恢复|治疗友方单位/.test(s.trait) && !/攻击造成/.test(s.trait)) return "heal";
  if (/法术伤害/.test(s.trait)) return "magic";
  return "phys";
}
function hitDamage(atk, type, en, M, weak, ign = 0){
  if (type === "heal") return atk;
  const def = Math.max(0, en.def * (1 - (M.defIgnP + ign + (M.enemyDefP||0) + (en.defX||0))/100) - M.defIgnF);
  if (!(atk > 0)) return 0;
  const res = Math.max(0, en.res * (1 - M.resIgnP/100) - M.resIgnF - (M.enemyResF||0));
  const phys = Math.max(atk - def, atk*0.05), mag = Math.max(atk*(1 - res/100), atk*0.05) + (M.magicFlat||0);
  const mag2 = mag * (1 + (en.mvuln||0)/100); // 技能给敌人的法术易伤（塞雷娅）
  if (weak && type !== "true") return Math.max(phys, mag2);
  return type === "true" ? atk * (en.trueRatio ?? 1) : type === "magic" ? mag2 : phys;
}
function sumMods(items){
  const M = emptyMods(); const dmgBySrc = {};
  items.forEach(({it, srcKey}) => {
    const m = it.m;
    ["atkP","atkF","hpP","hpF","defP","defF","res","aspd","itv","defIgnP","resIgnP","defIgnF","resIgnF","spRegen","spCostP","initSp","enemyResF","enemyDefP","hitSp","atkSp","spPerAtk","resP","endSp"].forEach(k => M[k] += m[k]);
    M.magicFlat = Math.max(M.magicFlat, m.magicFlat||0);
    M.vuln = Math.max(M.vuln, m.vuln||0); M.itvMul *= m.itvMul ?? 1;
    M.atkMul *= m.atkMul; M.extra.push(...m.extra); M.prob.push(...(m.prob||[]).map(x => ({...x, srcKey}))); M.dot.push(...(m.dot||[])); M.weak = M.weak || m.weak;
    m.dmg.forEach(v => dmgBySrc[srcKey] = srcKey in dmgBySrc ? Math.max(dmgBySrc[srcKey], v) : v);
  });
  M.dmgMul = Object.values(dmgBySrc).reduce((a,b)=>a*b, 1) * (1 + M.vuln/100);
  return M;
}
const hitsAir = s => !!s && (s.pos === "远程位" || /远程攻击/.test(s.trait || "")) && !/地面敌人/.test(s.trait || "");
/* 手动改过的技能参数：不合理的值（负的持续时间、0 段攻击…）不采用 */
const SKPMIN = {init:0, cost:1, dur:0, hitScale:0, hits:1, targets:1, burst:0};
function cleanSkp(skp){
  const out = {}, bad = [];
  Object.entries(skp||{}).forEach(([k, v]) => { if (k in SKPMIN && !(Number.isFinite(+v) && +v >= SKPMIN[k])) bad.push(k); else out[k] = k in SKPMIN ? +v : v; });
  return {out, bad};
}
const SKPCN = {init:"初始技力", cost:"技力消耗", dur:"持续时间", hitScale:"攻击倍率", hits:"攻击段数", targets:"攻击目标数", burst:"开启时爆发"};
/* 把一名干员的整场战斗拆成时间段。每段对应一种「状态」（第几次开技能、哪些限时效果在生效），
   状态 = {on 技能期间, c 已开几次技能, M 修正合计, F 面板}，各状态的伤害速率由 rates().at(i) 给出 */
function evaluate(u, pos, ctx){
  const o = ctx.OPS[u.name], s = src(u.name);
  if (o && o.wild) return {error:"占位干员（人选不限）：只计入盟约，不计算输出"};
  if (!s) return {error:"没有该干员的属性数据"};
  const cfg = config(u, o.tier);
  const B = baseStats(s, cfg.e, cfg.lv);
  const mod = moduleOf(u, cfg, s);
  const base = {...B.stats, interval:s.interval};
  if (mod){ const ms = mod.m.stages[mod.stage-1] || {}; ["hp","atk","def","res"].forEach(k => base[k] += ms[k]||0); base.aspdMod = ms.aspd||0; if (ms.interval) base.interval += ms.interval; }
  if (ctx.calc.trust){ base.hp += s.trust.hp; base.atk += s.trust.atk; base.def += s.trust.def; }
  const eff = unitEffects(u, pos, ctx);
  const conds = u.conds || {};
  const talT = (eff && eff.talText) || ""; let tm;
  const enabled = (row, it) => {
    const v = conds[row.key];
    if (ctx.air != null && /攻击空中(?:单位|目标)时/.test(row.text) && it.cond) return !!ctx.air && v !== false;   // 回合模拟知道敌人会不会飞
    return it.cond && !it.defOn ? v === true : v !== false;
  };
  // 技能
  const unlocked = s.skills.map((sk,i)=>({sk,i})).filter(x => x.sk.unlock <= B.e && Object.keys(x.sk.lv).length);
  let skIdx = u.skill ?? (unlocked.length ? unlocked[unlocked.length-1].i : -1);
  if (!unlocked.some(x=>x.i===skIdx)) skIdx = unlocked.length ? unlocked[unlocked.length-1].i : -1;
  const sk = skIdx >= 0 ? s.skills[skIdx] : null;
  const SP = sk ? parseSkill(sk, cfg.sk, u.name, skIdx, norm(talT), s) : null;
  const skillEff = [], nOthers = (ctx.field||[]).length;
  if (SP && SP.opt && !SP.fixError){   // 技能里要满足条件才有的部分，做成开关
    const on = {};
    SP.opt.forEach(x => { const row = {key:`skill:${skIdx}#${x.k}`, src:`技能「${sk.name}」`, text:x.t, items:[{m:emptyMods(), cond:true, skillOnly:false, desc:x.d}], cond:true, defOn:false};
      if (x.need && nOthers >= x.need) row.defOn = row.items[0].defOn = "aura";
      on[x.k] = enabled(row, row.items[0]); skillEff.push(row); });
    try { SP.fin(on); } catch(e){ SP.fixError = e.message; }
  }
  if (SP) SP.inst = !!(SP.burst || SP.over && SP.over.length) && !SP.keepC;   // 立即发动的技能：本身就是全部伤害，不再多算一次普攻
  if (SP && u.skp){ const c = cleanSkp(u.skp); Object.assign(SP, c.out); SP.durSet = "dur" in c.out; if (c.bad.length) eff.notes.push("手动填的技能参数不合理，没有采用："+c.bad.map(k => SKPCN[k]).join("、")+"。"); }
  if (SP && SP.todo) eff.notes.push("技能未计入："+SP.todo+"。");
  if (SP && SP.fixError) eff.notes.push("技能按通用规则估算（"+SP.fixError+"）。");
  if (SP && SP.scaleNote) eff.notes.push("技能倍率"+SP.scaleNote+"。");
  if (SP && SP.stay) eff.notes.push(`技能持续掉血：按没有治疗算，开技能约 ${Math.round(SP.stay*10)/10} 秒后退场。`);
  // 技能文本中的属性加成（技能期间）
  if (sk && SP){
    const text = skillText(SP.desc);
    text.split(/；|\s(?=(?:主动|自动)(?:触发|开启))/).forEach((seg, si) => {
      const always = /^\s*被动效果：/.test(seg) && !!SP.sp && !/被动/.test(SP.sp);
      const items = parseSegment(seg, {layersOf:ctx.layersOf, equipCount:0, skill:true, foe:ctx.foe});
      if (!items.length || SP.dropText && SP.dropText.test(seg)) return;
      skillEff.push({key:`skill:${skIdx}#${si}`, src:`技能「${sk.name}」`, text:seg, items, always, cond:items.some(it=>it.cond), defOn:(items.find(it=>it.defOn)||{}).defOn || false});
    });
    if (SP.mods) skillEff.push({key:`skill:${skIdx}#x`, src:`技能「${sk.name}」`, text:SP.modsDesc, items:[{m:SP.mods, cond:false, skillOnly:false, desc:SP.modsDesc}], cond:false, defOn:false});
    if (SP.lib) skillEff.push({key:`skill:${skIdx}#lib`, src:"特性", text:s.trait, items:[{m:emptyMods(), cond:false, skillOnly:false, lib:SP.lib, desc:`开技能时的攻击力加成按每次开技能前等了多久算（最高+${200*SP.lib}%）`}], cond:false, defOn:false});
  }
  // 特性附带的额外攻击：浮游单元（按叠满）、投掷手余震
  const droneT = (mod && mod.m.trait || "").match(/最高造成干员(\d+)%/) || s.trait.match(/最高造成干员(\d+)%/);
  const dronePct = s.branch === "驭械术师" && droneT ? +droneT[1] : 0;
  const droneUp = dronePct && norm(talT).match(/每在场上停留(\d+)秒，浮游单元依次获得以下一个效果：伤害上限提高(\d+)%、[^、]*、数量\+(\d+)/);   // 荒芜拉普兰德
  const shock = s.branch === "投掷手" ? (/三次物理伤害/.test(mod && mod.m.trait || "") ? 2 : 1) : 0;
  const shockS = SP && u.name === "迷迭香" && skIdx === 1 ? 2 : 0;
  const manual = u.manual || {};
  const manualItem = (() => { const m = emptyMods(); m.atkP = +manual.atkP||0; m.aspd = +manual.aspd||0; if (+manual.dmgP) m.dmg.push(Math.max(0, 1 + +manual.dmgP/100)); m.hpP = +manual.hpP||0; m.defP = +manual.defP||0; return {it:{m}, srcKey:"manual"}; })();
  const passive = !!(SP && (!SP.sp || /被动/.test(SP.sp)) && !SP.openT);
  // 收集：普通状态 / 技能状态各一份，每项带生效时间
  const collect = on => {
    const out = [];
    const take = (rows, skillOn) => rows.forEach(row => row.items.forEach(it => {
      if (!enabled(row, it) || it.skillOnly && !skillOn || it.normOnly && skillOn) return;
      out.push({it, srcKey:row.key});
    }));
    take(eff.list, on); take(on || passive ? skillEff : skillEff.filter(x => x.always), true);
    if (SP && SP.nMods) out.push({it:{m:SP.nMods}, srcKey:"skill"});
    out.push(manualItem); return out;
  };
  const items = [collect(false), collect(true)], all = items[0].concat(items[1]);
  const cuts = [...new Set(all.flatMap(({it}) => it.tm ? [it.tm.from, it.tm.until] : []).concat(droneUp ? [+droneUp[1], droneUp[1]*3] : []).filter(x => x > 0))].sort((a,b) => a-b);
  const second = SP && SP.second ? {n:1, ...SP.second} : null;
  const cMax = Math.max(0, second ? second.n + 1 : 0, ...all.map(({it}) => it.tm ? it.tm.cast || it.tm.per || 0 : 0));   // 开技能次数超过这个就不再变化
  const finalOf = M => {
    const atk = Math.max(0, (base.atk + M.atkF) * (1 + M.atkP/100) * M.atkMul);
    const hp = Math.max(1, (base.hp + M.hpF) * (1 + M.hpP/100));
    const def = Math.max(0, (base.def + M.defF) * (1 + M.defP/100));
    const res = (base.res + M.res) * (1 + M.resP/100);
    const aspd = Math.min(600, Math.max(10, 100 + M.aspd + (base.aspdMod||0)));
    const interval = Math.max(0.067, base.interval * M.itvMul + M.itv) * 100 / aspd;
    return {atk, hp, def, res, aspd, interval};
  };
  const prof = [], pk = new Map();
  // v: 解放者开技能时的攻击力加成；am: 这次技能的弹药数
  const state = (on, c, t, v = 0, am = 0) => {
    const live = x => !x || (x.from == null || t >= x.from - 1e-9) && (x.until == null || t < x.until - 1e-9) && (!x.cast || c >= x.cast) && (!x.per || c > 0);
    const nCut = cuts.filter(x => t >= x - 1e-9).length, key = [on, Math.min(c, cMax), nCut, Math.round(v*100), am].join();
    if (pk.has(key)) return pk.get(key);
    const M = sumMods(items[on].filter(({it}) => live(it.tm)).map(x => x.it.tm && x.it.tm.per ? {...x, it:{m:M_(Object.fromEntries(["atkP","aspd"].map(k => [k, x.it.m[k] * Math.min(c, x.it.tm.per)])))}} : x));
    if (on && v) M.atkP += v;
    let hits = SP ? SP.hits : 1;
    if (on && second && c > 1){ const k = Math.min(c - 1, second.n); M.atkP += (second.atkP||0) * k; M.aspd += (second.aspd||0) * k; if (second.hits) hits = second.hits; }
    if (s.branch === "猎手") M.atkMul *= 1.2;   // 有子弹时攻击力提升至 120%
    if (on && SP && SP.sureCrit){ // 锏：技能期间天赋必定触发，目标随之战栗
      const a = SP.sureCrit.match(/有(\d+)%的几率攻击力提升至(\d+)%/), d = SP.sureCrit.match(/无视目标(\d+)%的防御力/);
      if (a){ M.atkMul *= a[2]/100; M.prob = M.prob.filter(x => !(/^tal:/.test(x.srcKey) && x.q === a[1]/100)); }
      if (d && !eff.list.some(r => /^tal:/.test(r.key) && r.items.some(it => it.m.defIgnP === +d[1] && enabled(r, it)))) M.defIgnP += +d[1]; }
    if (on && SP && SP.probQ){ const x = M.prob.find(x => /^tal:/.test(x.srcKey) && x.mul); if (x) x.q = SP.probQ; }
    if (dronePct){ const k = droneUp ? (t >= +droneUp[1] ? +droneUp[2] : 0) : 0, n = droneUp && t >= droneUp[1]*3 ? +droneUp[3] : 0;
      M.extra.push({n:1 + n + (SP && (on ? SP.drone : SP.droneN) || 0), pct:dronePct + k, type:"magic"}); }
    if (shock) M.extra.push({n:shock + (on ? shockS : 0), pct:50, type:"phys"});
    if (on && SP && SP.extraT) M.extra = M.extra.map(x => x.tm ? {...x, tm:x.tm + SP.extraT} : x);
    if (ctx.air && /对空中单位概率提升至100%/.test(talT)) M.prob = M.prob.map(x => x.ign && /^tal:/.test(x.srcKey) ? {...x, q:1} : x);   // 艾丽妮
    // 几率触发：列出所有组合，扣完防御后再取期望
    M.cx = M.prob.reduce((a, x) => a.flatMap(b => [{...b, p:b.p*(1-x.q)}, {p:b.p*x.q, k:b.k*(x.mul||1)*(x.add ? 1 + x.add/(100 + M.atkP) : 1), ign:b.ign + (x.ign||0)}]), [{p:1, k:1, ign:0}]).filter(b => b.p > 0);
    M.ek = M.cx.reduce((a, b) => a + b.p*b.k, 0);
    const i = prof.length; prof.push({on, c, M, F:finalOf(M), hits, am}); pk.set(key, i); return i;
  };
  const noN = s.branch === "阵法术师" || s.branch === "解放者" || !!(SP && SP.noN);
  const hitsN = s.branch === "剑豪" ? 2 : 1;
  // 天赋里的灼燃损伤 / 爆发后足迹 / 停止攻击后法术伤害提升（塔露拉）：只在领袖击杀模拟里按时间推进
  const burn = (tm = talT.match(/造成法术伤害时附带\s*([\d.]+)%\s*的?灼燃损伤/)) ? +tm[1] : 0;
  const foot = (tm = talT.match(/灼燃损伤爆发后\s*(\d+)\s*秒内[^；]*?持续\s*(\d+)\s*秒[^；]*?每\s*([\d.]+)\s*秒造成[^；]*?攻击力\s*([\d.]+)%\s*的?法术伤害/))
    ? {win: +tm[1] + +tm[2], period: +tm[3], pct: +tm[4]} : null;
  const idleUp = SP && SP.noAttack && (tm = talT.match(/停止攻击\s*\d+\s*秒后法术(?:和元素)?伤害逐渐提升（最高提升\s*([\d.]+)%/)) ? +tm[1] : 0;
  // 天赋改伤害类型（塔露拉「绝不妥协」：攻击造成法术伤害）
  // 驭法铁卫：只有技能期间的普攻才是法术伤害
  const iron = s.branch === "驭法铁卫";
  const talType = /攻击造成法术伤害/.test(talT) ? "magic" : /攻击造成真实伤害/.test(talT) ? "true" : "";
  const typeN = iron ? "phys" : talType && dmgType(s, "") !== "heal" ? talType : dmgType(s, "");
  const aoeTrait = /群体|所有敌人|阻挡的所有敌人|范围内所有/.test(s.trait);
  const typeS = SP ? (SP.heal ? "heal" : SP.type ? dmgType(s, SP.type) : iron ? "magic" : typeN) : typeN;
  const kazRow = eff.list.find(x => x.key==="kazWindow");
  const kaz = kazRow && enabled(kazRow,kazRow.items[0]) ? kazRow.items[0] : null;
  const dmgSkill = !!(SP && (typeS !== "heal" && !(SP.noAttack && !SP.period) && typeN === "heal" || SP.over || SP.burst || SP.more || SP.endHit));
  const healer = typeN === "heal";
  const inst = !!(SP && SP.charge && SP.inst);
  // 空中敌人：近战位打不到（技能写明可对空的除外），领主只能远程打，攻击力打折
  const canAir = hitsAir(s), farK = s.branch === "领主" ? (+((mod && mod.m.trait || "").match(/攻击力降低至(\d+)%/) || s.trait.match(/攻击力降低至(\d+)%/) || [0,100])[1]) / 100 : 1;
  const farS = SP && /远程攻击不再降低/.test(SP.desc) ? 1 : farK;
  // rates(en, nT, bo)：对给定敌人的伤害速率。en = {def, res, trueRatio, mvuln, air 空中, low 生命低于一半}；nT 目标数
  // bo: 限时加成 {flat 鼓舞（固定攻击力）, atkP, aspd, mul 脆弱}
  const rates = (en, nT, bo) => {
    nT = Math.max(1, nT||1); bo = bo || {};
    const air = !!en.air, aoeN = aoeTrait ? nT : 1, memo = [];
    const calc1 = P => {
      const vMul = bo.vuln ? Math.max(1, (1 + bo.vuln/100) / (1 + (P.M.vuln||0)/100)) : 1;   // 脆弱取最高，不和天赋里的脆弱叠加
      const {M, F, on} = P, far = air ? (on ? farS : farK) : 1;
      const perT = on && SP && SP.perT ? SP.perT.atkP * (Math.min(nT, SP.perT.max) - 1) : 0;   // 阿米娅：每多击中一名，攻击力再加
      const A = (F.atk + (bo.flat||0) + (base.atk + M.atkF) * ((bo.atkP||0) + perT)/100 * M.atkMul) * far;
      const itv = bo.aspd ? F.interval * F.aspd / Math.min(600, F.aspd + bo.aspd) : F.interval, K = M.dmgMul * vMul;
      let gH = 0, gD = 0;   // 一次攻击 / 持续伤害里法术伤害占多少（灼燃按法术伤害累积）
      const perHit = (scale, type, targets) => {
        if (type === "heal") return A * M.ek * scale/100 * targets;
        let d = 0, g = 0; const add = (v, ty) => { d += v; if (ty === "magic") g += v; };
        for (const b of M.cx){ const a = A * b.k;
          add(b.p * hitDamage(a * scale/100, type, en, M, M.weak, b.ign) * targets, type);
          for (const x of M.extra) add(b.p * x.n * hitDamage(a * x.pct/100, x.type, en, M, M.weak, b.ign) * (x.tm ? Math.min(targets, x.tm) : targets), x.type); }
        gH = d > 0 ? g / d : 0; return d * K;
      };
      const dot = () => { let d = 0, g = 0; for (const x of M.dot){ const v = (x.stack && x.sec ? Math.min(x.stack, Math.max(1, x.sec / itv)) : 1) * hitDamage(x.flat || A * x.pct/100, x.type, en, M, M.weak); d += v; if (x.type === "magic") g += v; } gD = d > 0 ? g / d : 0; return d * K; };
      const one = (x, n = 1) => { const type = x.type ? dmgType(s, x.type) : typeN; return (x.perAmmo ? P.am : x.n||1) * n * M.cx.reduce((a, b) => a + b.p * hitDamage(A * b.k * x.pct/100, type, en, M, M.weak, b.ign), 0) * K; };
      const r = {R:0, D:0, H:0, C:0, B:0, E:0, O:[], K:0, h:0, g:0, gC:0};   // R 每秒伤害，D 其中的持续伤害，C 一次强化攻击，B 开启爆发，E 结束伤害，O 开启后的持续伤害，K 卡西米尔真伤，h 每秒治疗，g 法术部分占比
      const blind = air && !canAir;
      if (!on){
        const hit = noN || blind || healer && dmgSkill ? 0 : perHit(100, typeN, aoeN) * hitsN / itv, g1 = gH;
        r.D = healer || blind ? 0 : dot(); r.R = noN ? 0 : hit + r.D; r.H = healer || blind ? 0 : perHit(100, typeN, 1);
        r.g = r.R > 0 ? (hit * g1 + r.D * gD) / r.R : 0;
        if (kaz && !noN && !blind && !healer) r.K = A * M.ek * kaz.ratio * aoeN * hitsN / itv * vMul;
        return r;
      }
      const cant = blind && !SP.air, tS = Math.min(nT, Math.max(SP.targets, aoeN)), sc = SP.hitScale * (SP.single && tS === 1 ? SP.single : 1);
      const attack = () => SP.alt ? (1 - SP.alt.q) * perHit(sc, typeS, tS) * P.hits + SP.alt.q * perHit(SP.alt.scale, typeS, tS) * SP.alt.hits : perHit(sc, typeS, tS) * P.hits + (SP.chain && nT > 1 ? one(SP.chain, Math.min(nT - 1, SP.chain.max)) : 0);
      const nAtk = SP.alt ? (1 - SP.alt.q) * P.hits + SP.alt.q * SP.alt.hits : P.hits;
      if (typeS === "heal"){ if (!(healer && !dmgSkill && SP.noAttack)) r.h = attack() / itv; if (SP.charge) r.C = healer && !dmgSkill ? attack() : 0; if (healer && !dmgSkill) r.R = r.h; }
      else if (!cant && !(en.low && SP.noLow)){
        const hit = SP.charge ? 0 : SP.period ? perHit(SP.hitScale, typeS, SP.periodAoe ? nT : 1) / SP.period * (1 + idleUp/100) : SP.noAttack ? 0 : attack() / itv;
        const g1 = gH;
        r.D = healer && !dmgSkill || SP.noAttack && !SP.period ? 0 : dot(); r.R = hit + (SP.charge ? 0 : r.D);
        r.g = r.R > 0 ? (hit * g1 + (SP.charge ? 0 : r.D * gD)) / r.R : 0;
        if (SP.charge && !inst && !(healer && dmgSkill || noN && SP.burst)){ r.C = attack(); r.gC = gH; }
        if (kaz && !SP.noAttack && !inst) r.K = A * M.ek * kaz.ratio * tS * nAtk * vMul / (SP.charge ? 1 : itv);
      }
      if (!cant){
        const area = SP.burstAll ? nT : Math.min(nT, SP.burstT||1), nB = SP.bounce ? Array.from({length:Math.min(nT, SP.burstHits)}, (_, j) => SP.burstHits - j).reduce((a, b) => a + b, 0) : (SP.burstHits||1) * area;
        const only = u.name + "#" + skIdx;   // 空中：艾丽妮只有连射、车尔尼只有收尾能打到
        if (SP.burst && !(blind && only === "艾丽妮#2")) r.B = one({pct:SP.burst, type:SP.burstType||""}, nB);
        (SP.more||[]).forEach(x => r.B += one(x, SP.burstT ? Math.min(nT, SP.burstT) : 1));
        (SP.endHit||[]).forEach(x => r.E += one(x, x.perAmmo ? 1 : nT));
        r.O = (SP.over||[]).map(x => one(x, u.name === "异客" ? 1 : Math.min(nT, SP.overT||99)) / (x.every||1));
        if (blind && only === "车尔尼#1") r.R = r.K = r.D = 0;
      }
      return r;
    };
    const at = i => memo[i] || (memo[i] = calc1(prof[i]));
    const n = at(iN), k = at(iS), z = at(iS2);
    return {at, N:n.R, H:n.H, kn:n.K, S:typeS === "heal" ? k.h : k.R, S2:z.R, B:k.B, C:k.C, E:k.E, O:k.O, D:k.D, ks:k.K, g:k.g};
  };
  // ---- 时间轴：初始技力 + 自然回复（自动回复 1/秒 + 加成；攻击回复 1/次攻击），不计其他技力变化
  // segs: [{a,b,m,i,t0}] m = N 普攻 / S 技能 / C 强化的一次攻击 / I 瞬发技能的动作 / X 不能攻击；i 是状态编号；t0 是这次技能的开启时间
  const X = Math.max(1, +ctx.calc.x || 60);
  const H = Math.max(X, +ctx.horizon || 0);
  const segs = [], imp = [], ends = [], casts0 = [], open = [];
  const seg = (m, a, b, c, v, am, t0) => { const len = b - a; b = Math.min(b, Math.max(H, a)); while (a < b - 1e-9){ const nx = cuts.find(x => x > a + 1e-9), e = Math.min(b, nx || b); segs.push({a, b:e, m, i:state(m === "N" || m === "X" ? 0 : 1, c, a, v, am), t0, len}); a = e; } };
  const ammoUp = norm(talT).match(/在场(\d+)秒后，攻击力\+\d+%，自身弹药类技能弹药上限\+(\d+)/);
  const libOf = gap => SP.lib && enabled({key:`skill:${skIdx}#lib`}, {}) ? Math.min(200, (mod ? 100 : 0) + 5 * Math.max(0, gap)) * SP.lib : 0;
  const Mn0 = prof[state(0, 0, 0)].M;
  if (SP && !SP.sp && SP.openT){
    const i = state(1, 1, 0); casts0.push([0, SP.openT]); seg("S", 0, SP.openT, 1, 0, 0, 0); if (SP.burst || SP.more) open.push({t:0, i});
    if (!SP.leave && SP.openT < H) seg("N", SP.openT, H, 1); }
  else if (SP && !/被动/.test(SP.sp) && SP.sp){
    const cost = Math.max(1, SP.cost * (1 - Mn0.spCostP/100)), byHit = /受击回复/.test(SP.sp), byAtk = /攻击回复/.test(SP.sp) || byHit && Mn0.hitSp;
    const half = /未开启技能且技力小于或等于最大值一半时，停止攻击/.test(norm(talT)) ? cost / 2 : 0;   // 极光
    let sp = Math.min(cost, SP.init + Mn0.initSp), t = 0, c = 0, stun = 0, last = 0, stop = false, guard = 0;
    while (t < H - 1e-9 && guard++ < 20000){
      if (!stop && !(byHit && !byAtk) && sp >= cost - 1e-9 && t >= stun - 1e-9){
        c++; const itv = prof[state(0, c - 1, t)].F.interval, v = SP.lib ? libOf(t - last) : 0;
        const am = SP.ammo ? SP.ammo + (ammoUp && t >= +ammoUp[1] ? +ammoUp[2] : 0) : 0, i = state(1, c, t, v, am);
        let dur;
        if (SP.charge){ dur = inst && SP.anim || itv; imp.push({t, i, c:!inst}); seg(inst ? "I" : "C", t, t + dur, c, v, am, t); }
        else {
          const z = second && c > 1; dur = am && !SP.durSet ? am * (SP.ammoT || prof[i].F.interval) : z ? (second.inf ? INF : second.dur || SP.dur) : SP.dur;
          if (SP.stay) dur = Math.min(dur, SP.stay);
          imp.push({t, i}); casts0.push([t, t + dur]); seg("S", t, t + dur, c, v, am, t); if (SP.endHit) ends.push({t:t + dur, i}); }
        t += dur; last = t; sp = Math.min(cost, Mn0.endSp); if (SP.stun) stun = t + SP.stun; if (SP.once) stop = true;
        if (SP.stay) break;
        continue;
      }
      const P = prof[state(0, c, t)], idle = t < stun - 1e-9 || half && !stop && sp < half - 1e-9, hits = noN || idle ? 0 : 1 / P.F.interval;
      const rate = stop || byHit && !byAtk ? 0 : byAtk ? (1 + P.M.spPerAtk) * hits + P.M.atkSp : 1 + P.M.spRegen + P.M.spPerAtk * hits;
      const goal = half && sp < half - 1e-9 ? half : cost, nx = cuts.find(x => x > t + 1e-9);
      const dt = Math.min(H - t, rate > 0 && sp < cost ? (goal - sp) / rate : Infinity, nx ? nx - t : Infinity, t < stun - 1e-9 ? stun - t : Infinity);
      seg(idle ? "X" : "N", t, t + dt, c); sp = Math.min(cost, sp + rate * dt); t += dt;
    }
  } else seg("N", 0, H, 0);
  const iN = state(0, 0, 0), iS = imp.length ? imp[0].i : SP ? state(1, 1, 0, SP.lib ? libOf(SP.cost - SP.init) : 0, SP.ammo || 0) : iN;
  const iS2 = second ? state(1, second.n + 1, H, 0, SP.ammo || 0) : iS;
  const Mn = prof[iN].M, Fn = prof[iN].F, Ms = prof[iS].M, Fs = prof[iS].F;
  if (SP && SP.ammo && !SP.durSet) SP.dur = SP.ammo * (SP.ammoT || Fs.interval);
  if (kaz){ let end = kaz.seconds; segs.forEach(g => { if (g.t0 != null) end = Math.max(end, g.t0 + kaz.seconds); g.kz = end; }); }
  const booms = open.concat(imp).map(p => ({t:p.t + (SP && SP.delay || 0), i:p.i}));
  // 区间 [T0,T1) 内的伤害：普攻 n、技能 s（技能期间攻击、爆发、强化攻击都算技能）、其中卡西米尔真伤 tn/ts、法术伤害 g
  const damageSplit = (r, T0, T1) => {
    let n = 0, sk = 0, tn = 0, ts = 0, gg = 0;
    for (const g of segs){
      if (g.a >= T1) break; if (g.b <= T0) continue;
      const span = Math.min(g.b, T1) - Math.max(g.a, T0), q = r.at(g.i); if (span <= 0) continue;
      const kz = kaz && g.kz ? Math.max(0, Math.min(g.b, T1, g.kz) - Math.max(g.a, T0)) : 0;
      if (g.m === "N"){ n += q.R * span; gg += q.R * q.g * span; tn += q.K * kz; }
      else if (g.m === "S"){ sk += q.R * span; gg += q.R * q.g * span; ts += q.K * kz; }
      else if (g.m === "C"){ const f = span / g.len; n += q.D * span; sk += q.C * f; gg += q.C * q.gC * f; ts += q.K * f; }   // 强化攻击摊到这一次攻击的时间里（按 0.1 秒推进时也不会漏）
      else if (g.m === "I") n += q.D * span;
    }
    for (const e of ends) if (e.t >= T0 && e.t < T1) sk += r.at(e.i).E;
    // 开技能后的持续伤害；同一技能再次开启时刷新，不叠加
    if (SP && SP.over) for (let i = 0; i < imp.length && imp[i].t < T1; i++) r.at(imp[i].i).O.forEach((v, j) => {
      const a = Math.max(T0, imp[i].t), b = Math.min(T1, imp[i].t + SP.over[j].dur, imp[i+1] ? imp[i+1].t : Infinity); if (b > a) sk += v * (b - a); });
    for (const p of booms) if (p.t >= T0 && p.t < T1) sk += r.at(p.i).B;
    return {n:n+tn, s:sk+ts, tn, ts, g:gg};
  };
  const damageIn = (r, T0, T1) => { const d = damageSplit(r, T0, T1); return d.n + d.s; };
  // 单次攻击对给定敌人的伤害（不含伤害倍率），用来核对是否破防：物理低于防御时只剩攻击力的 5%
  const hitInfo = (en, skill) => {
    const F = skill ? Fs : Fn, M = skill ? Ms : Mn, type = skill ? typeS : typeN;
    const atk = F.atk * (skill && SP ? SP.hitScale : 100) / 100;
    const hit = type === "heal" ? atk : M.cx.reduce((a, b) => a + b.p * hitDamage(atk * b.k, type, en, M, M.weak, b.ign), 0);
    return {type, atk, hit, floor: type !== "true" && type !== "heal" && hit <= atk * 0.05 + 1e-6};
  };
  const en = {def:+ctx.calc.def||0, res:+ctx.calc.res||0};
  // 给队友 / 对敌人的限时效果，领袖模拟里按时间生效。grp/vg: 某势力干员改用 vg；only: 只给某势力
  const team = [];
  const win = d => d ? imp.map(p => [p.t, p.t + d]) : casts0;
  if (SP) (SP.team||[]).forEach(x => team.push({...x, v: x.k === "inspire" ? Fs.atk * x.v/100 : x.v, win:win(x.dur)}));
  if ((tm = norm(talT).match(/技能期间所有场上干员攻击力和防御力\+(\d+)%(?:，【([^】]+)】干员获得加成效果翻倍)?/))) team.push({k:"atkP", v:+tm[1], win:win(), ...(tm[2] ? {grp:tm[2], vg:2*tm[1]} : {})});
  if ((tm = norm(talT).match(/开启技能时，【([^】]+)】干员攻击速度\+(\d+)，持续至技能结束/))) team.push({k:"aspd", v:+tm[2], win:win(), only:tm[1]});
  const stored = s.branch === "秘术师" ? {n:(+((mod && mod.m.trait || s.trait).match(/最多(\d+)个/)||[0,3])[1]) + (u.name === "黑键" ? 1 : 0),
    k:u.name === "黑键" ? +((talT.match(/储存的攻击能量造成的伤害提升至(\d+)%/)||[0,100])[1])/100 : 1} : null;
  const R0 = rates(en, +ctx.calc.targets||1);
  // 单次伤害的最大值：领袖一次最多承受 30 万，超过的那一击不造成伤害
  const peak = en => {
    const h = (P, pct, t) => t === "heal" ? 0 : Math.max(...P.M.cx.map(b => hitDamage(P.F.atk*b.k*pct/100, t, en, P.M, P.M.weak, b.ign))) * P.M.dmgMul, a = [noN ? 0 : h(prof[iN], 100, typeN)];
    if (SP){ const tt = x => x.type ? dmgType(s, x.type) : typeN;
      prof.filter(P => P.on).forEach(P => {
        if (!SP.noAttack || SP.period) a.push(h(P, SP.hitScale * (SP.single||1), typeS));
        if (SP.burst) a.push(h(P, SP.burst, tt({type:SP.burstType})));
        (SP.more||[]).concat(SP.endHit||[]).forEach(x => a.push(h(P, x.pct, tt(x)))); }); }
    return Math.max(...a);
  };
  const overDmg = SP && SP.over ? R0.O.reduce((a, v, j) => a + v * SP.over[j].dur, 0) : 0;
  const split = damageSplit(R0, 0, X), total = split.n + split.s;
  const casts = imp.filter(p => p.t < X).length, timeline = imp.filter(p => p.t < X).map(p => Math.round(p.t*10)/10);
  return {
    cfg, base, B, mod, skIdx, unlocked, sk, SP, eff, skillEff, Mn, Ms, Fn, Fs, prof,
    typeN, typeS, dpsN:R0.N, dpsS:R0.S, burstDmg:R0.B, chargeHit:R0.C, avg: total / X, avgN: split.n / X, avgS: split.s / X, total, totalN: split.n, totalS: split.s, casts, timeline, X,
    rates, damageIn, damageSplit, hitInfo, segs, imp, team, stored, peak, overDmg, endDmg:R0.E, heal: healer && !dmgSkill, burn, foot, idleUp,
    profAt: t => { const g = segs.find(g => t >= g.a && t < g.b); return g ? prof[g.i] : null; },
    magicHit: (en, pct, skill) => hitDamage((skill ? Fs : Fn).atk * pct/100, "magic", en, skill ? Ms : Mn, false) * (skill ? Ms : Mn).dmgMul * (skill ? 1 + idleUp/100 : 1),
    notes: B.notes.concat(eff.notes, SP && /受击回复/.test(SP.sp) && !Mn.hitSp ? ["受击回复技能：不计受击回复，平均值只含普攻"] : [])
                 .concat(SP && /被动/.test(SP.sp) ? ["被动技能：效果已按常驻计入"] : [])
  };
}
return {bondNote, TIERCFG, src, evaluate, parseSkill, config, CLASSES, inGroup, hitsAir};
})();
