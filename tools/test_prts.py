"""从仓库根执行 python tools/test_prts.py（需要 playwright 及 Chrome）。"""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from playwright.sync_api import sync_playwright

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass

server=ThreadingHTTPServer(('127.0.0.1',0),Quiet)
Thread(target=server.serve_forever,daemon=True).start()
url='http://127.0.0.1:%d/'%server.server_port
old=dict(name='轮替测试',field=[dict(name='矩'),dict(name='黑键',elite=True,cand=['乌有','截云'])],
         bench=[dict(name='乌有')],layers={'莱塔尼亚':19},alts={'前期':{'field':[dict(name='矩'),dict(name='杰克')]}})
seed={'wsxy-current':old,'wsxy-lineups':{'旧':old},'wsxy-plan':{'memo':['矩','乌有'],'tN':5},
      'wsxy-records':[dict(id='old',f=[dict(n='矩')],b=[dict(n='乌有')],bonds=[],banCore=[],banSub=[])],
      'wsxy-backup':{'since':123456789,'saved':old}}
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='chrome',headless=True)
    p=browser.new_page(viewport=dict(width=1366,height=850))
    errors=[]
    p.on('pageerror',lambda e: errors.append(str(e)))
    p.on('console',lambda m: errors.append(m.text) if m.type=='error' else None)
    p.on('response',lambda r: errors.append(r.url) if r.status>=400 else None)
    p.on('dialog',lambda d:d.accept())
    p.goto(url)
    print(errors,flush=True)
    print(p.evaluate("""() => {
      const bad=[], details=[];
      function check(x,path){
        if(typeof x==='number'&&!Number.isFinite(x)) throw Error(path+' '+x);
        if(x && typeof x==='object') for(const [k,v] of Object.entries(x))check(v,path+'.'+k);
      }
      const unit=(name,elite=false)=>({name,elite,equips:[]});
      let runs=0;
      for(const o of D.operators) for(const elite of [false,true]){
        S=emptyLineup(); S.boss.name=BOSSES.list[runs%10].name;
        S.boss.mode=BOSSES.modes[runs%25]; S.boss.hidden=elite;
        const u=S.field[0]=unit(o.name,elite);
        S.layers=Object.fromEntries(D.bonds.map(b=>[b.name,10]));
        const st=compute(), R=CALC.evaluate(u,{zone:'field',idx:0},ctxFor(st));
        if(R.error)throw Error(o.name+R.error);
        check(st,o.name); check(R,o.name); check(bossSim(st),o.name);
        if(['艾丽妮','蕾缪安','贝洛内','杰克','截云'].includes(o.name))
          details.push([o.name,elite,R.eff.list.filter(x=>x.key.startsWith('trait')).flatMap(x=>x.items.map(i=>[i.m.atkP,i.m.hpP])),R.SP?.period]);
        runs++;
      }
      const expected={'杰克':[[25,25],[50,50]],'艾丽妮':[[5,0],[10,0]],'贝洛内':[[10,0],[20,0]],'蕾缪安':[[4,0],[8,0]]};
      if(runs!==288 || details.length!==10) throw Error('干员计数');
      for(const [name,elite,mods,period] of details){
        if(name==='截云' ? period!==1 : JSON.stringify(mods[0])!==JSON.stringify(expected[name][+elite])) throw Error(name);
      }
      S=emptyLineup();S.field[0]=unit('截云',true);
      for(const b of BOSSES.list) for(const mode of BOSSES.modes) for(const hidden of [false,true]){
        Object.assign(S.boss,{name:b.name,mode,hidden,opts:{unblocked:true}});
        const v=bossSim(compute(),1,10);
        check(v,b.name+mode);
        if(!v.HP || v.HP!==(b.hp[mode][+hidden]||b.hp[mode][0]))throw Error(b.name+mode);
        if(b.name==='假想敌：鳍' && v.mul0!==(v.hidden?0.3:0.6))throw Error('鳍盾');
      }
      for(const bond of ['卡西米尔','炎','萨尔贡','叙拉古','谢拉格','莱塔尼亚']){
        S=emptyLineup(); S.boss.name=BOSSES.list[0].name; S.boss.kills=3;
        S.strat=({'叙拉古':'量体裁衣','谢拉格':'不融信念'})[bond]||'';
        D.operators.filter(x=>x.bonds.includes(bond)).slice(0,6).forEach((o,i)=>S.field[i]=unit(o.name));
        const st=compute(); check(bossSim(st),bond); renderBonds(st);
        if(bond!=='莱塔尼亚'&&!$('bondList').textContent.includes('未计入'))throw Error(bond);
        if(bond==='卡西米尔'){
          const u=S.field[0], ev=()=>CALC.evaluate(u,{zone:'field',idx:0},ctxFor(st));
          u.skp={cost:9999,init:0};
          const r=ev(), rates=r.rates({def:9999,res:100},1);
          if(Math.abs(r.damageSplit(rates,0,60).tn-30*r.Fn.atk*0.55/r.Fn.interval)>1e-6)throw Error('真伤');
        }
      }
      for(const name of ['截云','镜匠','诗怀雅']){
        const s=STATS.src[name];
        if(s.skills.length!==2 || !s.modules.length || !s.talents.length || !Object.values(SKID.op).includes(name))throw Error(name);
      }
      if(STRAT.出航时刻.eff.includes('解锁') || STRAT.不融信念.eff.includes('不融冰') || !STRAT.不融信念.eff.includes('耶拉'))throw Error('策略');
      if(OPS.黑键.bonds.join()!=='莱塔尼亚'||!OPS.黑键.trait.includes('14层')||!OPS.黑键.trait_elite.includes('28层')||
        OPS.截云.bonds.join()!=='炎,精准'||STRAT.二重奏.hp!==18||OPS.矩||OPS.乌有) throw Error('数据');
      return {runs,details};
    }"""),flush=True)
    p.evaluate("seed=>Object.entries(seed).forEach(([k,v])=>localStorage.setItem(k,JSON.stringify(v)))",seed)
    p.reload()
    p.wait_for_function("typeof S!=='undefined' && S.field[1]?.name==='黑键'")
    assert p.evaluate("!S.field[0]&&!S.bench[0]&&S.field[1].cand.join()==='截云'&&S.alts.前期.field[1].name==='杰克'&&S.layers.莱塔尼亚===19")
    assert '已轮替' in p.inner_text('#rotation')
    for k,v in seed.items():
        if k!='wsxy-current': assert p.evaluate('k=>JSON.parse(localStorage.getItem(k))',k)==v,k
    p.evaluate("openRec(false);recV='list';renderRec();closeRec();recLoad('old')")
    assert p.evaluate("!S.field[0]&&!S.bench[0]")
    p.evaluate("S=normalize(savedAll()['旧']);render()")
    p.click('#rotation')
    p.reload()
    assert p.is_hidden('#rotation')
    p.evaluate("retired.add('测试轮替');checkRotation({name:'测试轮替'})")
    assert p.is_visible('#rotation') and '测试轮替' in p.inner_text('#rotation')
    print('轮替：关闭后刷新隐藏，新增名单后可见')
    def import_saved(saved):
        payload=json.dumps({'current':old,'saved':saved}).encode()
        p.set_input_files('#fileIn',dict(name='old.json',mimeType='application/json',buffer=payload))
        p.wait_for_function("!document.getElementById('fileIn').value")
        assert p.text_content('#toast').startswith('已导入')
        return p.evaluate("Object.fromEntries(Object.entries(savedAll()).map(([k,v])=>[k,v.layers.莱塔尼亚]))")
    for _ in range(2):
        result=import_saved({'旧':old})
        print('同名相同',result)
        assert result=={'旧':19}
    changed=dict(old,layers={'莱塔尼亚':20})
    for _ in range(2):
        result=import_saved({'旧':changed})
        print('同名不同',result)
        assert result=={'旧':19,'旧（导入1）':20}
    assert import_saved({'旧（导入1）':changed})==result
    result=import_saved({'旧（导入1）':dict(old,layers={'莱塔尼亚':21})})
    print('副本冲突',result)
    assert result=={'旧':19,'旧（导入1）':20,'旧（导入2）':21}
    code=p.evaluate("x=>shareCode(x)",old)
    p.evaluate("S=emptyLineup()")
    p.goto(url+'#s='+code)
    p.wait_for_function("S.field[1]?.name==='黑键' && !S.field[0]")
    p.set_viewport_size(dict(width=390,height=844))
    for view in p.eval_on_selector_all('#mnav button','els=>els.map(e=>e.dataset.view)'):
        p.evaluate("v=>setView(v)",view)
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth"),view
    for name in ['矩','乌有','截云','shy','jingjiang']:
        p.evaluate("q=>{$('q').value=q;renderPool()}",name)
        result=p.text_content('#poolCount')
        assert result==('0 / 144' if name in ['矩','乌有'] else '1 / 144'),(name,result)
        print(name,result)
    p.evaluate("setView('board'); render()")
    # 可选保留移动端截图。
    if os.getenv('PRTS_SCREENSHOT'): p.screenshot(path=os.environ['PRTS_SCREENSHOT'])
    p.evaluate('navigator.serviceWorker.ready.then(()=>true)')
    assert p.evaluate("async()=>{const c=await caches.open((await caches.keys()).find(k=>k.startsWith('wsxy-')));return (await c.keys()).length>=425}")
    p.context.set_offline(True)
    p.reload()
    assert p.evaluate('DATA.operators.length===144')
    assert not errors,errors
    print('存档、导入、分享、手机宽度、离线重载及控制台检查通过')
    browser.close()
server.shutdown()
