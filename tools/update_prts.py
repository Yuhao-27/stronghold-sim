"""从 PRTS 同步卫戍协议数据。"""
import json, time, re, sys, argparse
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parents[1]
CACHE = (ROOT / '.git' if (ROOT / '.git').is_dir() else ROOT / '.cache') / 'prts'
HOME = '卫戍协议·规程'
PAGES = [HOME, HOME+'/更新记录'] + [HOME+'/PRTS盟约记录/'+s for s in
    '干员数据库 盟约报告 策略报告 装备数据库 机变阶段 敌方资料'.split()]
from datetime import date
import mwparserfromhell as mw
from pypinyin import lazy_pinyin

def read(f):
    return f.read_text('utf8')

def load(name):
    s = read(ROOT/(name+'.js'))
    return json.loads(s.split('window.',1)[1].split('=',1)[1].strip().rstrip(';'))

def cache(title):
    name=title.split('/')[-1]
    if re.search(r'[<>:"|?*\\\\]',name) or name in ('.','..'): raise ValueError(title)
    return CACHE/(name+'.txt')

def download(titles):
    CACHE.mkdir(parents=True,exist_ok=True)
    for i in range(0,len(titles),12):
        batch=titles[i:i+12]
        for wait in [1.5,5,15]:
            time.sleep(wait)
            try:
                r=requests.get('https://prts.wiki/api.php',params=dict(action='query',prop='revisions',
                    rvprop='content|timestamp',rvslots='main',format='json',redirects=1,titles='|'.join(batch)),timeout=60)
                r.raise_for_status()
                q=r.json()['query']
                break
            except (ValueError, KeyError, requests.RequestException):
                if wait==15: raise
        aliases={x['from']:x['to'] for k in ('normalized','redirects') for x in q.get(k,[])}
        pages={x['title']:x for x in q['pages'].values()}
        for name in batch:
            t=name
            for _ in range(5): t=aliases.get(t,t)
            page=pages[t]
            if 'revisions' not in page:
                print('无页面',name)
                cache(name).write_text('',encoding='utf8')
                continue
            rev=page['revisions'][0]
            cache(name).write_text(rev['slots']['main']['*'],encoding='utf8')
            print(name,rev['timestamp'],flush=True)

def wiki(name):
    return re.sub(r'<!--.*?-->|<(del|s|strike)\b[^>]*>.*?</\1>', '', read(cache(name)),flags=re.S|re.I)

def templates(s,kind):
    for t in (mw.parse(s).filter_templates() if isinstance(s,str) else s):
        if str(t.name).strip().lstrip(':') in (('技能','技能2') if kind=='技能' else ('模组','模组/卫戍协议') if kind=='模组' else (kind,)):
            yield {str(p.name).strip():str(p.value).strip() for p in t.params}

def clean(s,sep=' / '):
    s=re.split(r'<hr\s*/?>',s,flags=re.I)[0]
    s=re.sub(r'\[\[(?:[^\[\]|]*\|)?([^\[\]]+)\]\]',r'\1',s)
    def repl(m):
        k,*vs=m[1].split('|')
        vs=[v for v in vs if '=' not in v]
        # ± 的第二个位置参数是展示文本，只有元数据时不输出。
        if k=='±': return vs[1] if len(vs)>1 else ''
        if k in ('mdi','攻击范围','popup/range','#var: nomerge','#var: mergenew'): return ''
        if k=='发光': return vs[1]
        if k in ('修正lite','变动数值'): return vs[0]
        return vs[-1] if vs else ''
    s=re.sub(r'\{\{fa\|[^{}]+\}\}[ \t]*','',s)
    while '{{' in s:
        v=re.sub(r'\{\{([^{}]+)\}\}',repl,s)
        if v==s: raise ValueError(s)
        s=v
    s=re.sub(r'\[\[(?:[^\[\]|]*\|)?([^\[\]]+)\]\]',r'\1',s)
    s=re.sub(r'</?(?:span|div|small|font|b|i|u|center|sup|nowiki)\b[^>]*>', '',s,flags=re.I)
    # 部分原文在倍率和伤害类型之间带有孤立的左花括号。
    s=re.sub(r'(?<=%)\{(?=的(?:物理|法术|真实)伤害)', '', s)
    return sep.join(x.strip() for x in re.split(r'<br\s*/?>|\n',s.replace("''","").replace("'",""),flags=re.I) if x.strip())

# 资料页用「阿米娅(医疗)」指明形态。应用内沿用「阿米娅」，旧存档和战绩不受影响。
PAGE = {'阿米娅':'阿米娅(医疗)'}
NAME = {v:k for k,v in PAGE.items()}

def roster():
    result=[]
    parts=re.split(r'===([ⅠⅡⅢⅣⅤⅥ])阶干员===',wiki('干员数据库'))
    for tier,s in zip(parts[1::2],parts[2::2]):
        for p in templates(s,'卫戍协议/参战干员'):
            o=dict(tier=tier,name=NAME.get(p['干员'],p['干员']))
            if p.get('原型'): o['prototype']=p['原型']
            o.update(bonds=[p[k] for k in sorted(p) if re.fullmatch('盟约[0-9]+',k) and p[k]],
                     trait_type=p['特质类型'],trait=clean(p['特质1']))
            if p.get('特质2'): o['trait_elite']=clean(p['特质2'])
            result.append(o)
    return result

def reports(d,strategies):
    d['operators']=roster()
    # 机变轮选与特训敌人池不同。单列轮选名单供复核，不写进特训分组。
    rotation=wiki('机变阶段').split('===机变阶段·联合增益/减益===')[0]
    picks=re.findall(r'敌人头像\|([^|}]+)',rotation)
    if not picks: raise ValueError('机变阶段未找到敌人轮选')
    (CACHE/'rotation.json').write_text(json.dumps(picks,ensure_ascii=False),encoding='utf8')
    d['bonds']=[]
    for category,s in zip(('核心盟约','附加盟约'),re.split('=== *[核心附加]{2}盟约 *===',wiki('盟约报告'))[1:]):
        for p in templates(s,'卫戍协议/盟约'):
            d['bonds'].append(dict(category=category,name=p['盟约'],activate_count=int(p['人数']),effect=clean(p['效果'])))
    d['equipment']=[dict(tier=int(p['等阶']),name=p['名称'],price=int(p['售价']),effect=clean(p['效果']))
                    for p in templates(wiki('装备数据库'),'卫戍协议/道具') if p.get('类型')=='装备']
    iso=dict(re.findall('“([^”]+)”(?:系列装备)?→【([^】]+)】盟约',wiki('装备数据库')))
    if not iso: raise ValueError('变形同构体映射缺失')
    d['isomorph']=iso
    st={p['策略']:p for p in templates(wiki('策略报告'),'卫戍协议/策略')}
    if set(st)!={x['name'] for x in strategies}: raise ValueError('策略增删，请复核分类和限定干员')
    for x in strategies:
        p=st[x['name']]
        if x['name']=='不融信念' and '<耶拉>' in p['效果']:
            # 该页保留了旧物品的独立释义，不能作为现行的额外效果。
            p['效果']=re.sub(r'<br>\{\{color\|gray\|<谢拉格不融冰>.*?(?=<br>)','',p['效果'])
        x.update(by=p['发起人'],hp=int(p['血量']),eff=clean(p['效果']),unlock=clean(p.get('解锁条件','')))
    for key in ('operators','bonds','equipment'):
        names=[o['name'] for o in d[key]]
        if not names or len(set(names))!=len(names): raise ValueError(key)


def number(s):
    v=float(s or 0)
    return int(v) if v.is_integer() else v

def body(n):
    s=mw.parse(wiki(n)).filter_templates()
    info=next(templates(s,'CharinfoV2'))
    a=next(templates(s,'属性'))
    x=dict(page=n,cls=info['职业'],branch=info['分支'],rarity=int(info['稀有度']),
           pos=info['位置'],trait=clean(info['特性'],' '),tags=info.get('标签',''))
    kf=x['kf']={}
    for k,p in zip(('e0_1','e0','e1','e2'),('精英0_1级','精英0_满级','精英1_满级','精英2_满级')):
        if p+'_生命上限' not in a: continue
        kf[k]={f:number(a[p+'_'+v]) for f,v in zip(('hp','atk','def','res'),('生命上限','攻击','防御','法术抗性'))}
        if k!='e0_1': kf[k+'_lv']=int(a[p])
    x.update(interval=float(a['攻击速度'].rstrip('s')),block=a['阻挡数'],cost=a['部署费用'],
             trust={f:number(a.get('信赖加成_'+v)) for f,v in zip(('hp','atk','def'),('生命上限','攻击','防御'))},
             talents=[],skills=[],modules=[])
    for p in templates(s,'天赋列表3'):
        for k in p:
            if re.fullmatch('天赋[0-9]+',k) and p.get(k+'效果'):
                x['talents'].append(dict(g=p.get('天赋',''),name=p[k],cond=clean(p[k+'条件']),text=clean(p[k+'效果'],' ')))
    for i,p in enumerate(templates(s,'技能')):
        lv={}
        for rank in ('4','7'):
            v='技能'+rank
            lv[rank]=dict(d=clean(p[v+'描述'],' '),i=number(p[v+'初始']),c=number(p[v+'消耗']),t=number(p.get(v+'持续')))
        x['skills'].append(dict(name=p['技能名'],sp=p['技能类型1'],trig=p['技能类型2'],
                                unlock=i,note=clean(p.get('备注',''),' '),lv=lv))
    for p in templates(s,'模组'):
        if not p.get('类型'): continue
        fields={'攻击':'atk','生命':'hp','防御':'def','攻击速度':'aspd','法术抗性':'res',
                '阻挡数':'block','部署费用':'cost','再部署':'redeploy'}
        stages=[{f:number(p[k+j]) for k,f in fields.items() if p.get(k+j)} for j in ('','2','3')]
        x['modules'].append(dict(name=p['名称'],type=p['类型'],stages=stages,trait=clean(p.get('特性',''),' '),
                                 tal2=clean(p.get('天赋2',''),' '),tal3=clean(p.get('天赋3',''),' ')))
    return x,info['干员id']


def enemy_data(e,b):
    s=wiki('敌方资料')
    head,pool=s.split('=== 战术特训敌人 ===')
    groups=re.findall(r'<br>(\S+)\s*\n\|([^\n]*敌人头像[^\n]*)',pool)
    e['pool']={k:re.findall(r'敌人头像\|([^|}]+)',row) for k,row in groups}
    if len(e['pool'])!=9: raise ValueError('特训分组')
    # 资料表仍收录已退出轮选的敌人，保留其属性供旧记录查看
    retired='“左手”泰特斯·白杨'
    if '移除'+retired in wiki('更新记录'):
        for group in e['pool'].values():
            if retired in group: group.remove(retired)
    h=wiki('帮助')
    rounds,durations=re.search(r'! 回合 !! (.*?) !! 领袖轮\s*\|-\s*! 时长上限\s*\| ([^\n]+)',h).groups()
    limits=[]
    for r,t in zip(rounds.split('!!'),durations.split('||')):
        ends=list(map(int,r.split('～')))
        limits.append([ends[0],ends[-1],int(t.strip().rstrip('秒'))])
    e['limits']=limits
    bosses={x['name']:x for x in b['list']}
    order=re.findall(r'^! .*?敌人头像\|([^|]+)',head,re.M)
    if set(order)!=set(bosses): raise ValueError(order)
    seen=set()
    for row in head.split('|-'):
        cells=re.findall(r'^\| (.+)',row,re.M)
        if not cells: continue
        def put(name,mode,cell):
            hp=[int(v.strip().replace(',','')) for v in clean(cell).split(' / ')]
            if not 1<=len(hp)<=2 or min(hp)<=0: raise ValueError(cell)
            bosses[name]['hp'][mode]=hp
            seen.add((name,mode))
        if cells[0].startswith('{{敌人头像'):
            for mode,c in zip(b['modes'][:4],cells[1:]): put(cells[0].split('|')[1],mode,c)
        elif cells[0] in b['modes'][4:]:
            for n,c in zip(order,cells[1:]): put(n,cells[0],c)
    if len(seen)!=len(bosses)*len(b['modes']): raise ValueError(len(seen))
    for n,x in bosses.items():
        page=wiki(n)
        info=next(templates(page,'敌人信息/common2'))
        levels=list(templates(page,'敌人信息/levelcontent'))
        for k,f in [('def','防御力'),('res','法术抗性')]:
            x[k]=number(levels[0][f])
            if x['hidden']: x['h'+k]=number(levels[1].get(f,levels[0][f]))
        x['abilities']=[v.lstrip('·') for v in clean(info.get('能力修正') or info['能力'],'\n').splitlines()]
        # 通用本体属性由本期独立/同盟模拟的明确修正覆盖。
        specific=next((line for line in head.splitlines() if '[['+n+']]' in line and re.search('(?:独立|个人)模拟',line)),'')
        for k,f in [('def','防御力'),('res','法术抗性')]:
            m=re.search(f+r'变为\{\{变动数值\|(\d+)',specific)
            if m: x[k]=int(m[1])
        if n=='“萨米的意志”':
            pct=int(re.search(r'伤害变为\{\{变动数值\|-(\d+)%',specific)[1])
            x['phases'][0].update(mul=(100-pct)/100,label=f'生命低于50%：受到物理/法术伤害-{pct}%')
        if n=='矩兽':
            a,z=map(int,re.search(r'伤害变为\{\{变动数值\|-(\d+)%/-(\d+)%',specific).groups())
            x['opts'][0].update(label=f'被阻挡/停止移动（减伤由-{a}%改为-{z}%）',mul=(100-z)/100,alt=(100-a)/100)
            x['note']=f'【明力】移动中受到物理/法术伤害-{a}%，非移动时-{z}%'
        if n=='假想敌：鳍':
            normal,hidden=map(int,re.findall(r'【鳍盾】：自身所受的物理/法术伤害降低(\d+)%',page))
            x['opts'][0].update(label=f'未被阻挡且持有鳍盾（物理/法术减伤 {normal}%，隐秘核心 {hidden}%）',
                                mul=(100-normal)/100,hiddenMul=(100-hidden)/100)
        if n=='假想敌：茧':
            rates=re.findall(r'（存疑）(\d+%)物理/法术伤害闪避',page)
            x['note']='生命首次低于75%/50%/25%时获得物理和法术闪避（普通/隐秘核心 '+ '/'.join(rates)+'），持续时间存疑，未计入'
    for n in sorted(set(sum(e['pool'].values(),[]))):
        e['enemies'].setdefault(n,{})
    for n,x in e['enemies'].items():
        page=wiki(n)
        levels=list(templates(page,'敌人信息/levelcontent'))
        if not levels:
            print('缺敌人级别',n)
            continue
        info=next(templates(page,'敌人信息/common2'),{})
        for k,f in zip(('rank','move','atkType','dmgType'),('地位级别','行动方式','攻击方式','伤害类型')):
            if info.get(f): x[k]=info[f]
        prev={}
        lv=[]
        for p in levels:
            prev.update({k:v for k,v in p.items() if v})
            lv.append({k:number(prev.get(f)) for k,f in zip(('hp','atk','def','res','spd','dr','i'),
                       ('最大生命值','攻击力','防御力','法术抗性','移动速度','损伤抵抗','index'))})
        # 仅覆盖资料页明确指定的本期基础属性，不改旧版特训关卡的单独覆盖值。
        for line in head.splitlines():
            if not line.startswith('* [['+n+']]的基础'): continue
            for key,field in [('hp','生命值'),('atk','攻击力')]:
                value=re.search(field+r'变为\{\{变动数值\|(\d+)',line)
                if value: lv[0][key]=int(value[1])
        x['lv']=lv


def diff(a,b,path):
    if a==b: return
    # 同名天赋可能有多条精英、模组记录，转成字典会漏报其中的清洗差异。
    if (isinstance(a,list) and isinstance(b,list)
            and all(isinstance(v,dict) and 'name' in v for v in a+b)
            and all(len({v['name'] for v in arr})==len(arr) for arr in (a,b))):
        a,b=({v['name']:v for v in arr} for arr in (a,b))
    if isinstance(a,dict) and isinstance(b,dict):
        for k in sorted(a.keys()|b.keys()):
            if k not in a or k not in b: yield [path+'.'+k,a.get(k,'(无字段)'),b.get(k,'(无字段)')]
            else: yield from diff(a[k],b[k],path+'.'+k)
    elif isinstance(a,list) and isinstance(b,list) and len(a)==len(b):
        for i,(x,y) in enumerate(zip(a,b)): yield from diff(x,y,path+'.'+str(i))
    else: yield [path,a,b]

def avatar(n,enemy=False):
    time.sleep(1.5)
    r=requests.get('https://prts.wiki/api.php',params=dict(action='query',prop='imageinfo',
        iiprop='url',titles='文件:头像_'+('敌人_' if enemy else '')+n+'.png',format='json',redirects=1),timeout=30)
    url=next(iter(r.json()['query']['pages'].values()))['imageinfo'][0]['url']
    time.sleep(1.5)
    data=requests.get(url,timeout=30).content
    if not data.startswith(b'\x89PNG'): raise ValueError(url)
    (ROOT/'avatars'/('enemy' if enemy else '')/(n+'.png')).write_bytes(data)

def main():
    parser=argparse.ArgumentParser(description='pip install requests mwparserfromhell pypinyin；默认联网比对，差异详情见 .git/prts/diff.json')
    parser.add_argument('--cached',action='store_true',help='复用已有快照')
    parser.add_argument('--write',action='store_true',help='核对完成后写回')
    args=parser.parse_args()
    files={f:load(f) for f in ('data','strategies','bosses','enemies','stats','pinyin','skland_ids')}
    d,st,b,e,stats,py,ids=files.values()
    if not args.cached: download(PAGES+['卫戍协议/帮助','“不眠雪山”','一个小节','一个乐部'])
    old={o['name'] for o in d['operators']}
    reports(d,st)
    names=[o['name'] for o in d['operators']]
    if len(names)<len(old)*.9: raise ValueError('干员数量异常，请检查模板')
    if not args.cached:
        missing=set(re.findall(r'敌人头像\|([^|}]+)',wiki('敌方资料').split('=== 战术特训敌人 ===')[1]))-e['enemies'].keys()
        download(sorted(missing)+[PAGE.get(n,n) for n in names]+[x['name'] for x in b['list']]+list(e['enemies']))
    for n in old-set(names):
        stats['src'].pop(n,None)
        stats['map'].pop(n,None)
        py.pop(n,None)
    for n in names:
        stats['src'][n],cid=body(PAGE.get(n,n))
        stats['map'][n]=n
        if cid: ids['op'][cid]=n
        else: print('没有干员id',n)
        syllables=lazy_pinyin(n)
        py.setdefault(n,''.join(syllables)+'|'+''.join(v[0] for v in syllables))
        if not (ROOT/'avatars'/(n+'.png')).exists():
            if args.write and not args.cached: avatar(n)
            else: print('缺头像',n)
    enemy_data(e,b)
    for n in e['enemies']:
        if not (ROOT/'avatars'/'enemy'/(n+'.png')).exists():
            if args.write and not args.cached: avatar(n,True)
            else: print('缺敌人头像',n)
    cfg=[tuple(map(int,m)) for m in re.findall(r'精英 (\d).*?Lv\.(\d+).*?Rank (\d+).*?(?:Stg\.(\d+)|\{\{mdi)',wiki(HOME).replace('{{mdi|cancel','Stg.0{{mdi|cancel').replace('{{mdi|slash-forward','Stg.0{{mdi|slash-forward'))]
    code=read(ROOT/'calc.js')
    tiers=[tuple(map(int,m)) for m in re.findall(r'\{e:(\d),lv:(\d+),\s*sk:(\d+),mod:(\d+)\}',code)]
    if len(tiers)!=12 or cfg[:12]!=tiers: raise ValueError(('模拟配置需复核',cfg,tiers))
    for title in ('一个小节','一个乐部'):
        if '每秒流失15%最大生命值' not in wiki(title): raise ValueError(title+'生命流失率需复核')
    if not all(v in wiki('“不眠雪山”') for v in ['最大生命值=33000','攻击力=1500','技能1技力=14']):
        raise ValueError('不眠雪山需复核')
    changes=[]
    for f,v in files.items():
        rows=list(diff(load(f),v,f))
        print(f,len(rows))
        changes.extend(rows)
    (CACHE/'diff.json').write_text(json.dumps(changes,ensure_ascii=False,indent=2),encoding='utf8')
    if not changes: return
    print('详见',CACHE/'diff.json')
    if not args.write: sys.exit(1)
    d['source']['scraped']=date.fromtimestamp(cache('干员数据库').stat().st_mtime).isoformat()
    for f,v in files.items():
        path=ROOT/(f+'.js')
        prefix=read(path).split('window.',1)
        header=prefix[0]+'window.'+prefix[1].split('=',1)[0]+'='
        value=json.dumps(v,ensure_ascii=False,separators=None if f=='data' else (',',':'),allow_nan=False)
        if f=='bosses': value=json.dumps(v,ensure_ascii=False,indent=0)
        crlf=path.exists() and b'\r\n' in path.read_bytes() # 保持原来的换行符
        path.write_text(header+value+';\n',encoding='utf8',newline='\r\n' if crlf else '\n')

if __name__=='__main__':
    main()
