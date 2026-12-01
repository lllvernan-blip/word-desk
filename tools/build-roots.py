#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build-roots.py —— 生成 dist/content/roots.json 与 dist/roots-data.js

以现有 roots.json 为种子，按规则把可透明拆解的内置词补进 words。
schema 钉死为 version / meta / roots / words / overall。
前端继续读 rootData.words，不改练习 UI，不碰扩展词包。

质量硬约束：
1. 各片段 text 拼合必须等于原词
2. overall 名单中的词不写入 words
3. 新增词根的同族词至少 2 个（既有词根即使仍是 1 个也保留）
4. 每条带 confidence（0–1）；默认 0.9

用法：
    python3 tools/build-roots.py
    python3 tools/build-roots.py --dry-run
    python3 tools/build-roots.py --audit 50 --audit-out docs/play-E-词根抽检.md
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SEED_PATH = DIST / "content" / "roots.json"
OUT_JSON = DIST / "content" / "roots.json"
OUT_JS = DIST / "roots-data.js"
MANIFEST = DIST / "content" / "manifest.json"
WORDS_JS = DIST / "words.js"
WORDS_CORE = DIST / "words-core.js"

VERSION = "2026.11.28.1"

PREFIX_GLOSS = {
    "a": "向；靠近", "ab": "离开；去除", "ac": "向；靠近", "ad": "向；靠近",
    "af": "向；靠近", "ag": "向；靠近", "al": "向；靠近", "an": "向；靠近；不",
    "ap": "向；靠近", "ar": "向；靠近", "as": "向；靠近", "at": "向；靠近",
    "anti": "反对；抗", "auto": "自己；自动", "be": "使；完全",
    "bi": "二；双", "bio": "生命；生物", "co": "共同；一起",
    "col": "共同；完全", "com": "共同；完全（用于 m/p/b 前）",
    "con": "共同；完全", "cor": "共同；完全", "contra": "反对；相反",
    "counter": "反对；相反", "de": "向下；去除；相反", "di": "分开；二",
    "dif": "分开；相反", "dis": "否定；相反；分开", "e": "向外；使出",
    "ef": "向外", "em": "使；放入", "en": "使；放入", "epi": "在上；附加",
    "ex": "向外；前任", "extra": "超出；额外", "fore": "前；预先",
    "geo": "地；地球", "hyper": "过度；超", "hypo": "在下；不足",
    "il": "否定：不（用于 l 前）", "im": "向内；不（用于 m/p/b 前）",
    "in": "向内；不", "infra": "在下；基础设施义", "inter": "在…之间；相互",
    "intra": "在内", "intro": "向内", "ir": "否定：不（用于 r 前）",
    "macro": "宏大；宏观", "mal": "坏；恶", "manu": "手",
    "micro": "微小", "mid": "中间", "mis": "错误；坏", "mono": "单一",
    "multi": "多；多个", "neo": "新", "non": "非；不", "ob": "向；对抗",
    "oc": "向；对抗", "of": "向；对抗", "off": "离开；去掉",
    "omni": "全部", "op": "向；对抗", "out": "向外；超过", "over": "过度；在上",
    "pan": "全部", "para": "旁边；并行；保护", "per": "贯穿；完全",
    "peri": "周围", "photo": "光", "poly": "多", "post": "后；之后",
    "pre": "在前；预先", "pro": "向前；支持", "re": "再次；重新",
    "retro": "向后；追溯", "se": "分开；离开", "semi": "半",
    "sub": "在下；次级", "suc": "在下；随后", "suf": "在下",
    "sug": "在下", "sum": "在下；总", "sup": "在下；从下",
    "super": "超；在上", "sur": "在上；额外", "sus": "在下",
    "sym": "共同；相同", "syn": "共同；相同", "tele": "远；电报",
    "trans": "跨越；转变", "tri": "三", "ultra": "极端；超",
    "un": "不；相反", "under": "在下；不足", "uni": "单一",
    "up": "向上", "vice": "副；代理", "with": "相对；一起",
    "circum": "周围；环绕", "eco": "生态；环境", "milli": "千", "mill": "千",
    "mon": "单一", "hier": "神圣；等级", "main": "手；从手",
    "pur": "向前", "enter": "在其间；从事",
}

SUFFIX_GLOSS = {
    "a": "名词词尾", "ability": "能…的性质", "able": "能…的；可…的",
    "ae": "复数", "age": "状态；集合", "al": "…的；…过程",
    "ally": "…地", "ance": "状态；行为", "ancy": "状态；性质",
    "ant": "…的；…者", "ar": "…的；与…有关", "ary": "…的；与…有关",
    "ate": "使…；具有…性质", "ation": "行为；状态", "ative": "…的；有…倾向",
    "ator": "…的人或物", "dom": "状态；领域", "e": "词尾",
    "ed": "过去；已…的", "ee": "受动者；被…的人", "en": "使…；由…制成",
    "ence": "状态；性质", "ency": "状态；性质", "ent": "…的；…者",
    "eous": "充满…的", "er": "…的人或物", "es": "复数；第三人称",
    "ess": "女性", "ful": "充满…的", "hood": "状态；时期",
    "i": "复数或连接", "ia": "状态；学科", "ial": "…的",
    "ian": "…的人；…的", "ibility": "能…的性质", "ible": "能…的；可…的",
    "ic": "…的", "ical": "…的", "ics": "学科", "ify": "使…化",
    "ing": "动作；结果", "ion": "行为；状态", "ious": "充满…的",
    "ise": "使…化", "ish": "略…的；像…的", "ism": "主义；行为",
    "ist": "…者；…家", "ity": "性质；状态", "ive": "…的；有…倾向",
    "ization": "使…化的过程", "ize": "使…化", "less": "无…的",
    "like": "像…的", "ly": "…地；…的", "ment": "行为；结果",
    "ness": "性质；状态", "or": "…的人或物", "ory": "场所；…的",
    "ous": "充满…的", "ry": "状态；场所", 
    "ship": "身份；关系", "sion": "行为；状态", "tion": "行为；状态",
    "ty": "性质；状态", "ual": "…的", "ular": "…的",
    "ure": "行为；结果", "y": "…的；充满…的", "icity": "性质",
    "ility": "性质", "itude": "状态", "logy": "学科",
    "um": "名词词尾", "us": "名词词尾", "ium": "名词词尾；场所",
    "ional": "…的", "ational": "…的；与…有关", "et": "小",
    "acy": "状态；性质", "ety": "状态；性质", "ress": "女性", "is": "名词词尾",
}

# 较长的写在前面，匹配时按长度优先
PREFIXES = sorted(PREFIX_GLOSS, key=len, reverse=True)
SUFFIXES = sorted(SUFFIX_GLOSS, key=len, reverse=True)

# 新增词根（仅当最终同族词 >= 2 才会入库）
EXTRA_ROOTS = {
    "cap": {"form": "cap", "variants": ["ceive", "cept", "capt", "cip", "cap"],
            "zh": "拿；抓", "en": "take, seize", "tier": 1, "origin": "Latin",
            "homograph": "同形异源：cap 也可表「头」，如 capital, captain"},
    "ten": {"form": "ten", "variants": ["tain", "tinu", "tenu", "ten", "tin"],
            "zh": "握住；维持", "en": "hold, keep", "tier": 1, "origin": "Latin",
            "homograph": "同形异源：ten/tend 也可表「伸展」，如 extend, tension"},
    "plic": {"form": "plic", "variants": ["plicit", "plic", "plex", "ply"],
             "zh": "折叠；重叠", "en": "fold", "tier": 1, "origin": "Latin", "homograph": ""},
    "voc": {"form": "voc", "variants": ["voca", "voc", "vok"],
            "zh": "呼唤；声音", "en": "call, voice", "tier": 1, "origin": "Latin", "homograph": ""},
    "aud": {"form": "aud", "variants": ["audi", "aud"],
            "zh": "听", "en": "hear", "tier": 1, "origin": "Latin", "homograph": ""},
    "scop": {"form": "scop", "variants": ["scope", "scop"],
             "zh": "看", "en": "look, see", "tier": 2, "origin": "Greek", "homograph": ""},
    "bene": {"form": "bene", "variants": ["benefic", "benefi", "bene"],
             "zh": "好；善", "en": "good, well", "tier": 2, "origin": "Latin", "homograph": ""},
    "junct": {"form": "junct", "variants": ["junct", "joint", "join"],
              "zh": "连接；加入", "en": "join", "tier": 1, "origin": "Latin", "homograph": ""},
    "sect": {"form": "sect", "variants": ["sect"],
             "zh": "切；分割", "en": "cut", "tier": 1, "origin": "Latin",
             "homograph": "insect 已列入整体记忆名单，不收入 words"},
    "flu": {"form": "flu", "variants": ["fluct", "flux", "flu"],
            "zh": "流", "en": "flow", "tier": 2, "origin": "Latin", "homograph": ""},
    "nov": {"form": "nov", "variants": ["novat", "novel", "nov"],
            "zh": "新", "en": "new", "tier": 1, "origin": "Latin", "homograph": ""},
    "loc": {"form": "loc", "variants": ["locat", "loca", "loc"],
            "zh": "地方", "en": "place", "tier": 1, "origin": "Latin", "homograph": ""},
    "ann": {"form": "ann", "variants": ["annu", "enni", "enn", "ann"],
            "zh": "年", "en": "year", "tier": 2, "origin": "Latin", "homograph": ""},
    "liter": {"form": "liter", "variants": ["litera", "liter"],
              "zh": "字母；文字", "en": "letter", "tier": 2, "origin": "Latin", "homograph": ""},
    "nomin": {"form": "nomin", "variants": ["nomina", "nomin"],
              "zh": "名称", "en": "name", "tier": 2, "origin": "Latin", "homograph": ""},
    "dem": {"form": "dem", "variants": ["democ", "demo", "dem"],
            "zh": "人民", "en": "people", "tier": 1, "origin": "Greek", "homograph": ""},
    "arch": {"form": "arch", "variants": ["archy", "arch"],
             "zh": "统治；首", "en": "rule, chief", "tier": 2, "origin": "Greek",
             "homograph": "arche- 也可表「古代」，如 archaeological，本表不收"},
    "civ": {"form": "civ", "variants": ["civil", "civ"],
            "zh": "公民；市民", "en": "citizen", "tier": 2, "origin": "Latin", "homograph": ""},
    "jur": {"form": "jur", "variants": ["juris", "just", "jur"],
            "zh": "法律；公正", "en": "law, right", "tier": 1, "origin": "Latin", "homograph": ""},
    "vac": {"form": "vac", "variants": ["vacan", "vacu", "void", "vac"],
            "zh": "空", "en": "empty", "tier": 2, "origin": "Latin", "homograph": ""},
    "val": {"form": "val", "variants": ["valid", "valu", "val"],
            "zh": "价值；有效", "en": "worth, be strong", "tier": 1, "origin": "Latin", "homograph": ""},
    "viv": {"form": "viv", "variants": ["vita", "vivi", "vit", "viv"],
            "zh": "生命", "en": "life", "tier": 1, "origin": "Latin", "homograph": ""},
    "spir": {"form": "spir", "variants": ["spirit", "spirat", "spir"],
             "zh": "呼吸；精神", "en": "breathe, spirit", "tier": 1, "origin": "Latin", "homograph": ""},
    "sid": {"form": "sid", "variants": ["siden", "sidu", "sess", "sid", "sed"],
            "zh": "坐", "en": "sit", "tier": 1, "origin": "Latin", "homograph": ""},
    "ced": {"form": "ced", "variants": ["ceed", "cede", "cess", "ced"],
            "zh": "走；退让", "en": "go, yield", "tier": 1, "origin": "Latin", "homograph": ""},
    "lat": {"form": "lat", "variants": ["lation", "relat", "lat"],
            "zh": "拿；带", "en": "carry, bear", "tier": 2, "origin": "Latin",
            "homograph": "lat 是不规则分词词干（fer/lat），勿与 late、plate 等形近词混淆"},
    "gest": {"form": "gest", "variants": ["gest"],
             "zh": "带；拿", "en": "carry, bring", "tier": 2, "origin": "Latin", "homograph": ""},
    "pris": {"form": "pris", "variants": ["prison", "prise", "pris"],
             "zh": "抓住", "en": "seize, take", "tier": 2, "origin": "Latin", "homograph": ""},
    "tact": {"form": "tact", "variants": ["tact", "tang"],
             "zh": "触摸", "en": "touch", "tier": 2, "origin": "Latin", "homograph": ""},
    "psych": {"form": "psych", "variants": ["psycho", "psych"],
              "zh": "心理；灵魂", "en": "mind, soul", "tier": 2, "origin": "Greek", "homograph": ""},
    "doc": {"form": "doc", "variants": ["document", "doct", "doc"],
            "zh": "教；证明", "en": "teach, prove", "tier": 1, "origin": "Latin", "homograph": ""},
    "pict": {"form": "pict", "variants": ["pictur", "pict"],
             "zh": "画", "en": "paint, depict", "tier": 2, "origin": "Latin", "homograph": ""},
    "lumin": {"form": "lumin", "variants": ["lumin", "lustr", "lucid"],
              "zh": "光；照", "en": "light", "tier": 2, "origin": "Latin", "homograph": ""},
    "lev": {"form": "lev", "variants": ["elev", "lev"],
            "zh": "举起；轻", "en": "lift, light", "tier": 2, "origin": "Latin", "homograph": ""},
    "min": {"form": "min", "variants": ["minim", "mini", "min"],
            "zh": "小", "en": "small", "tier": 2, "origin": "Latin",
            "homograph": "同形异源：mine、minister 等不收"},
    "terra": {"form": "terra", "variants": ["terrain", "terrace", "terra", "terr"],
              "zh": "土地", "en": "earth, land", "tier": 2, "origin": "Latin", "homograph": ""},
    "anim": {"form": "anim", "variants": ["anima", "anim"],
             "zh": "生命；灵魂", "en": "life, mind", "tier": 2, "origin": "Latin", "homograph": ""},
    "corp": {"form": "corp", "variants": ["corpor", "corps", "corpus", "corp"],
             "zh": "身体；团体", "en": "body", "tier": 1, "origin": "Latin", "homograph": ""},
    "sen": {"form": "sen", "variants": ["senat", "seni", "sen"],
            "zh": "老；长者", "en": "old, elder", "tier": 2, "origin": "Latin", "homograph": ""},
    "domin": {"form": "domin", "variants": ["domina", "domin"],
              "zh": "主宰；主人", "en": "master, rule", "tier": 1, "origin": "Latin", "homograph": ""},
    "pot": {"form": "pot", "variants": ["poten", "poss", "pot"],
            "zh": "能力；可能", "en": "be able, power", "tier": 1, "origin": "Latin", "homograph": ""},
    "mand": {"form": "mand", "variants": ["mandat", "mand"],
             "zh": "命令；委托", "en": "order, command", "tier": 2, "origin": "Latin", "homograph": ""},
    "nunci": {"form": "nunci", "variants": ["nounce", "nunci"],
              "zh": "宣告", "en": "announce", "tier": 2, "origin": "Latin", "homograph": ""},
    "popul": {"form": "popul", "variants": ["popul"],
              "zh": "人民；大众", "en": "people", "tier": 1, "origin": "Latin", "homograph": ""},
    "vers": {"form": "vers", "variants": ["versat", "versi", "verse", "divers", "vers", "vert"],
             "zh": "转", "en": "turn", "tier": 1, "origin": "Latin",
             "homograph": "university 已列入整体记忆名单，不收入 words"},
    "meter": {"form": "meter", "variants": ["meter", "metre", "metr"],
              "zh": "测量", "en": "measure", "tier": 2, "origin": "Greek", "homograph": ""},
}

# 既有词根需要补上的表面变体（用于拼合定位）
EXTRA_VARIANTS = {
    "ag": ["activ"],
    "curr": ["curricul", "cours", "course", "curr", "curs", "cur"],
    "claud": ["clude", "claus", "clos", "close"],
    "scrib": ["script", "scrib", "cript"],
    "dict": ["dicat", "dict"],
    "duc": ["duce", "duct"],
    "fac": ["fect", "fic", "fact"],
    "fict": ["figur"],
    "fin": ["final", "finit", "fine"],
    "flect": ["flex"],
    "form": ["form"],
    "fort": ["forc"],
    "gen": ["gener", "genr"],
    "grad": ["gradu", "gress"],
    "graph": ["graphy", "graphic", "gram"],
    "imagin": ["imagin"],
    "leg": ["lect"],
    "leg2": ["legal", "legis"],
    "log": ["logue", "logy"],
    "memor": ["memor"],
    "mit": ["miss", "mit"],
    "mod": ["modu", "mod"],
    "mov": ["mote", "mot", "mov"],
    "nasc": ["natur", "nation", "nat"],
    "nex": ["nect"],
    "not": ["not"],
    "oper": ["oper"],
    "ordin": ["ordin", "order"],
    "par": ["pare", "par"],
    "part": ["part"],
    "pend": ["pens", "pend"],
    "phon": ["phone", "phon"],
    "pon": ["posit", "pose", "pon", "pound"],
    "press": ["press"],
    "rect": ["regul", "rect", "reg"],
    "rupt": ["rupt"],
    "sci": ["scient", "scien"],
    "sent": ["senten", "sensat", "sens", "sent"],
    "soci": ["societ", "soci"],
    "spec": ["spectacul", "spect", "spec"],
    "stat": ["stitut", "sist", "stat", "stan", "stanc"],
    "stru": ["struct"],
    "tend": ["tention", "tens", "tend", "tent"],
    "tract": ["tract"],
    "ven": ["vent"],
    "vid": ["vise", "vis", "vid", "view", "vide"],
}

# 词 -> 词根 id。只收教学上可从词根义推出现代义的词。
# 种子里已有的词不必重复；出现在这里的种子词以种子条目为准。
EXPAND = """
act ag
activate ag
actor ag
actress ag
actual ag
enact ag
interaction ag
interactive ag
reaction ag
reactor ag
transaction ag
army arm
armor arm
base bas
basis bas
decide cid
decisive cid
incident cid
accident cid
accidental cid
incidence cid
include claud
conclude claud
clause claud
close claud
closet claud
credit cred
credible cred
creditor cred
credential cred
critic crit
critical crit
crisis crit
cultural cult
cultivation cult
current curr
course curr
occur curr
curriculum curr
discuss cuss
recycling cycl
predictable dict
prediction dict
dictator dict
indicate dict
indicator dict
addict dict
indict dict
indictment dict
educational duc
induce duc
introduce duc
introduction duc
produce duc
producer duc
product duc
production duc
productivity duc
reduce duc
reduction duc
reproduce duc
reproduction duc
reproductive duc
conduct duc
effect fac
affect fac
factor fac
factory fac
fact fac
factual fac
infection fac
sufficient fac
facility fac
confer fer
conference fer
difference fer
different fer
offer fer
prefer fer
refer fer
reference fer
suffer fer
transfer fer
inference fer
figure fict
final fin
define fin
definition fin
definitive fin
finance fin
confirmation firm
affirm firm
firm firm
flexibility flect
reflect flect
form form
formal form
formation form
formulate form
formulation form
inform form
informal form
perform form
reform form
reformer form
conform form
effort fort
force fort
generate gen
generation gen
generic gen
general gen
genre gen
grade grad
graduate grad
postgraduate grad
congress grad
progression grad
upgrade grad
biography graph
autobiography graph
geographic graph
geographical graph
graphic graph
graphics graph
photograph graph
photography graph
program graph
imaginative imagin
imagine imagin
selection leg
collect leg
collection leg
elect leg
election leg
electorate leg
legal leg2
legislation leg2
legislature leg2
legitimate leg2
line line
linear line
monologue log
biological log
biologist log
ecological log
memory memor
memorable memor
admit mit
commit mit
commitment mit
mission mit
modification mod
model mod
module mod
commodity mod
moral mor
morale mor
morality mor
move mov
movie mov
motor mov
promoter mov
promotion mov
remove mov
natural nasc
nature nasc
nation nasc
connection nex
note not
notable not
notice not
denote not
notorious not
operate oper
operation oper
cooperation oper
cooperative oper
coordination ordin
subordinate ordin
order ordin
preparation par
part part
particular part
department part
apartment part
compartment part
counterpart part
party part
compassion pati
depend pend
dependence pend
expenditure pend
expense pend
compensation pend
dispense pend
phone phon
physician phys
position pon
component pon
composer pon
expose pon
impose pon
oppose pon
propose pon
purpose pon
suppose pon
report port
reporter port
support port
supporter port
express press
expression press
impression press
suppress press
prime prim
correct rect
direct rect
direction rect
director rect
regular rect
regulation rect
regulatory rect
regiment rect
corruption rupt
disrupt rupt
eruption rupt
science sci
scientific sci
describe scrib
description scrib
manuscript scrib
subscription scrib
transcript scrib
script scrib
sense sent
sensation sent
sentiment sent
resent sent
resentment sent
sentence sent
associate soci
association soci
social soci
society soci
aspect spec
inspector spec
respect spec
prospect spec
perspective spec
spectacular spec
spectator spec
spectrum spec
speculate spec
special spec
species spec
state stat
status stat
station stat
statement stat
constitute stat
institute stat
institution stat
consist stat
insist stat
circumstance stat
distance stat
stance stat
construction stru
structure stru
instruction stru
instructor stru
infrastructure stru
reconstruction stru
tension tend
extend tend
extent tend
attend tend
attention tend
intend tend
intent tend
intention tend
contend tend
tend tend
attract tract
attractive tract
contract tract
contractor tract
distract tract
contraction tract
prevention ven
event ven
eventual ven
convention ven
intervene ven
intervention ven
revenue ven
venue ven
advent ven
view vid
review vid
preview vid
interview vid
interviewee vid
interviewer vid
evidence vid
provide vid
advise vid
divide vid
division vid
video vid
visit vid
visitor vid
vision vid
accept cap
except cap
exception cap
exceptional cap
concept cap
conception cap
conceptual cap
receive cap
conceive cap
perception cap
capture cap
recipient cap
participate part
participant part
contain ten
detain ten
maintain ten
obtain ten
retain ten
tenant ten
continue ten
continuation ten
continuity ten
retention ten
content ten
apply plic
application plic
imply plic
implication plic
implicit plic
comply plic
reply plic
supply plic
complex plic
complexity plic
complication plic
replicate plic
vocal voc
vocational voc
advocacy voc
evoke voc
invoke voc
provoke voc
audience aud
audit aud
auditor aud
microscope scop
telescope scop
macroscopic scop
benefit bene
beneficiary bene
junction junct
injunction junct
join junct
joint junct
section sect
sector sect
intersection sect
fluctuation flu
influence flu
innovation nov
innovative nov
novel nov
locate loc
location loc
local loc
annual ann
millennium ann
literacy liter
literature liter
nominate nomin
nominee nomin
nominal nomin
democracy dem
democrat dem
democratic dem
monarch arch
monarchy arch
hierarchy arch
civic civ
civil civ
jury jur
jurisdiction jur
justice jur
justify jur
justification jur
injustice jur
injury jur
vacancy vac
avoid vac
void vac
value val
valuable val
invaluable val
valuation val
evaluation val
validity val
vital viv
revive viv
revival viv
survive viv
survivor viv
inspiration spir
spirit spir
aspiration spir
conspiracy spir
preside sid
presidency sid
president sid
presidential sid
reside sid
resident sid
residential sid
residue sid
sediment sid
session sid
subsidiary sid
concede ced
precede ced
precedent ced
unprecedented ced
proceed ced
succeed ced
access ced
concession ced
predecessor ced
process ced
recession ced
success ced
successful ced
successor ced
translate lat
relate lat
relation lat
suggest gest
suggestion gest
prison pris
prisoner pris
imprisonment pris
surprise pris
enterprise pris
contact tact
intact tact
psychiatric psych
psychologist psych
doctor doc
doctrine doc
document doc
documentary doc
documentation doc
depict pict
picture pict
illuminate lumin
illustrate lumin
elevate lev
elevation lev
minimal min
minimize min
terrain terra
terrace terra
animal anim
animated anim
corporate corp
corporation corp
corps corp
corpse corp
incorporate corp
senior sen
senate sen
senator sen
dominant domin
dominate domin
domination domin
potential pot
potent pot
possible pot
possibility pot
demand mand
mandate mand
mandatory mand
announce nunci
denounce nunci
popular popul
popularity popul
population popul
version vers
conversation vers
diversity vers
verse vers
adverse vers
parameter meter
perimeter meter
symmetry meter
""".split()

# 稍弱但仍可教的透明词（仍 >= 0.8，可进入猜义）
CONF_WEAK = set("""
clause close closet course occur figure finance force genre program
notorious party particular purpose portfolio sentence special species
advise divide advent verse injury avoid residue subsidiary success
successful successor enterprise surprise influence reply supply
compassion credential addict facility regiment conspiracy aspiration
spirit documentary doctor terrace corps corporate corporation
senate senator actual actress movie motorway curriculum
impression psychology-placeholder
""".split())
CONF_WEAK.discard("psychology-placeholder")

# 整体记忆或半透明、禁止写入 words（除方案规定的 8 个 overall 外，不塞进 overall）
DENY = set("""
important importance university interest understand insect people water automatic
misunderstand interesting interested opportunity sister person personal personality
acid spice premature premise premium supreme commute mutation pony parent
pass surpass color colorless colonial protocol fig man woman mary marry marital
corner corn rigorous integral integrity portray airport tactic vaccine privacy
consider considerable consideration assess assessment necessary princess dubious
fraud theory mortgage familiar possess late latter plate flat isolate
spice purpose-not
""".split())
DENY.discard("purpose-not")


def parse_word_file(path: Path) -> dict:
    rows = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw.startswith('"') or "|" not in raw:
            continue
        if raw.endswith(","):
            raw = raw[:-1]
        if not (raw.startswith('"') and raw.endswith('"')):
            continue
        parts = raw[1:-1].split("|")
        if len(parts) < 5:
            continue
        word = parts[0].strip().lower()
        rows[word] = {
            "word": word,
            "meaning": parts[1],
            "pos": parts[2],
            "prefixes": [p.strip() for p in parts[3].split(",") if p.strip()],
            "suffixes": [s.strip() for s in parts[4].split(",") if s.strip()],
        }
    return rows


def load_builtin_words() -> dict:
    w = parse_word_file(WORDS_JS)
    w.update(parse_word_file(WORDS_CORE))
    return w


def parse_expand(tokens):
    if len(tokens) % 2:
        raise SystemExit("EXPAND 词表不是成对的 word/rootId，末尾残留: %r" % tokens[-1])
    out = {}
    for i in range(0, len(tokens), 2):
        word, rid = tokens[i], tokens[i + 1]
        if word in out and out[word] != rid:
            raise SystemExit("EXPAND 重复且冲突: %s -> %s / %s" % (word, out[word], rid))
        out[word] = rid
    return out


def affix_ok_suf(suf: str) -> bool:
    return suf in SUFFIX_GLOSS or suf == ""


def prefix_parts(pre: str) -> list:
    """把已匹配的前缀表面再拆成至多两个已知前缀，便于 re+pro、un+pre 等。"""
    if not pre:
        return []
    if pre in PREFIX_GLOSS:
        return [pre]
    for i in range(len(pre) - 1, 0, -1):
        a, b = pre[:i], pre[i:]
        if a in PREFIX_GLOSS and b in PREFIX_GLOSS:
            return [a, b]
    return []


def prefix_ok(pre: str) -> bool:
    if pre == "":
        return True
    return bool(prefix_parts(pre))


def affix_ok(pre: str, suf: str) -> bool:
    return prefix_ok(pre) and affix_ok_suf(suf)


def in_gloss(pre: str, meaning: str) -> str:
    if pre in {"in", "im", "il", "ir"}:
        # 否定 vs 向内：释义明显是否定时用否定用语
        if any(meaning.startswith(x) or ("不" in meaning[:6]) or ("无" in meaning[:6]) or ("非" in meaning[:4])
               for x in ("不", "无", "非", "未")):
            return PREFIX_GLOSS[pre] if pre != "in" else "否定：不"
        if pre == "in":
            return "向内；进入"
        if pre == "im":
            return "向内（用于 m/p/b 前）"
        if pre == "il":
            return "向内（用于 l 前）"
        if pre == "ir":
            return "向内（用于 r 前）"
    return PREFIX_GLOSS.get(pre, pre)


def segment_word(word: str, root: dict, meaning: str = "") -> dict | None:
    """把 word 切成 prefix? + rootText + suffix?，拼合必须还原。"""
    variants = sorted(set(root["variants"]), key=len, reverse=True)
    # 从长变体开始，在词中定位，再把前后切成已知词缀
    candidates = []
    for var in variants:
        start = 0
        while True:
            idx = word.find(var, start)
            if idx < 0:
                break
            pre = word[:idx]
            rest = word[idx:]
            if not prefix_ok(pre):
                start = idx + 1
                continue
            for suf in list(SUFFIXES) + [""]:
                if suf and not rest.endswith(suf):
                    continue
                stem = rest[: len(rest) - len(suf)] if suf else rest
                if not stem.startswith(var):
                    continue
                extra = stem[len(var):]
                # 词根表面形式可以略长于短变体（cycle/clude/duce/natur 等）
                if extra and not (len(extra) <= 5 and extra.isalpha()):
                    continue
                if pre + stem + suf != word:
                    continue
                if not affix_ok_suf(suf):
                    continue
                if len(stem) < 3:
                    continue
                # 打分：更长变体、词缀合法、词根表面不要过长
                # 更长的已知后缀 + 变体刚好用尽，优于把后缀字母吞进词根表面
                score = (len(var) * 4 + len(suf) * 8 + (3 if pre else 0)
                         + (20 if extra == "" else -len(extra) * 8))
                candidates.append((score, pre, stem, suf, var))
            start = idx + 1
    if not candidates:
        return None
    candidates.sort(reverse=True)
    _, pre, stem, suf, var = candidates[0]
    segs = []
    parts = prefix_parts(pre)
    if parts:
        for part in parts:
            segs.append({"text": part, "type": "prefix", "gloss_zh": in_gloss(part, meaning)})
    elif pre:
        segs.append({"text": pre, "type": "prefix", "gloss_zh": in_gloss(pre, meaning)})
    segs.append({
        "text": stem,
        "type": "root",
        "gloss_zh": root["zh"],
        "root": root["id"],
        "meaning_en": root["en"],
    })
    if suf:
        segs.append({"text": suf, "type": "suffix", "gloss_zh": SUFFIX_GLOSS.get(suf, suf)})
    return {
        "segments": segs,
        "rootId": root["id"],
        "rootText": stem,
        "rootZh": root["zh"],
        "confidence": 0.8 if word in CONF_WEAK else 0.9,
        "segmentable": True,
        "decompType": "pedagogical",
        "note": "",
    }


def concat_ok(entry: dict, word: str) -> bool:
    return "".join(s["text"] for s in entry["segments"]) == word


def load_seed():
    return json.loads(SEED_PATH.read_text(encoding="utf-8"))


def build(seed: dict, builtin: dict):
    overall = dict(seed.get("overall") or {})
    blocked = set(overall) | DENY

    roots = {}
    for rid, row in seed["roots"].items():
        item = dict(row)
        vars_ = list(item.get("variants") or [])
        for v in EXTRA_VARIANTS.get(rid, []):
            if v not in vars_:
                vars_.append(v)
        item["variants"] = vars_
        item["id"] = rid
        roots[rid] = item

    # 种子可能已经是上一次的输出（输出文件同时是种子），此时同名词根不报错：
    # 用 EXTRA_ROOTS 的定义覆盖种子里的释义，family 由后面统一重算，不沿用旧值。
    # 这样脚本可以从任意一代 roots.json 起跑，改释义也能生效。
    for rid, row in EXTRA_ROOTS.items():
        if rid in roots:
            item = dict(roots[rid])
            item.update(row)
            item["id"] = rid
            roots[rid] = item
            continue
        item = dict(row)
        item["id"] = rid
        item["family"] = []
        roots[rid] = item

    words = {}
    # 种子条目原样保留（重要：不重切），但 overall / 黑名单词必须踢出
    dropped_seed = []
    for w, entry in seed["words"].items():
        key = w.lower()
        if key in blocked:
            dropped_seed.append(key)
            continue
        if not concat_ok(entry, key):
            raise SystemExit("种子拆解无法拼合: %s" % key)
        words[key] = entry

    expand = parse_expand(EXPAND)
    missing, failed, skipped = [], [], []
    for word, rid in expand.items():
        if word in words:
            skipped.append(word)  # 已有种子条目
            continue
        if word in blocked:
            skipped.append(word)
            continue
        if word not in builtin:
            missing.append(word)
            continue
        if rid not in roots:
            raise SystemExit("EXPAND 引用了未知词根: %s -> %s" % (word, rid))
        entry = segment_word(word, roots[rid], builtin[word]["meaning"])
        if not entry or not concat_ok(entry, word):
            failed.append(word)
            continue
        words[word] = entry

    # 新词根若同族 < 2，整组撤回（种子词根不受此限）
    seed_ids = set(seed["roots"])
    by_root = {}
    for w, entry in words.items():
        by_root.setdefault(entry["rootId"], []).append(w)

    dropped_roots = []
    for rid in list(roots):
        family = sorted(by_root.get(rid, []))
        if rid not in seed_ids and len(family) < 2:
            dropped_roots.append((rid, family))
            for w in family:
                words.pop(w, None)
            roots.pop(rid, None)

    by_root = {}
    for w, entry in words.items():
        by_root.setdefault(entry["rootId"], []).append(w)
    for rid, item in roots.items():
        item["family"] = sorted(by_root.get(rid, []))
        item["id"] = rid
        item["form"] = item.get("form") or rid

    # 只保留至少还挂着词、或来自种子的词根
    for rid in list(roots):
        if rid not in seed_ids and not roots[rid]["family"]:
            roots.pop(rid)

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    data = {
        "version": VERSION,
        "meta": {
            "generatedAt": now,
            "source": "seed roots.json + builtin words + tools/build-roots.py",
            "rootsInCorpus": len(roots),
            "wordsWithRoot": len(words),
            "note": "词根释义为教学义；整体记忆名单见 overall，不写入 words。",
        },
        "roots": {k: roots[k] for k in sorted(roots)},
        "words": {k: words[k] for k in sorted(words)},
        "overall": overall,
    }
    stats = {
        "dropped_seed": dropped_seed,
        "missing": missing,
        "failed": failed,
        "dropped_roots": dropped_roots,
        "skipped": len(skipped),
        "fam_ge4": sum(1 for r in roots.values() if len(r["family"]) >= 4),
        "fam_ge2": sum(1 for r in roots.values() if len(r["family"]) >= 2),
    }
    return data, stats


def write_outputs(data: dict):
    text = json.dumps(data, ensure_ascii=False, indent=1) + "\n"
    OUT_JSON.write_text(text, encoding="utf-8")
    header = (
        "/* 内置词根副本（content/roots.json 的离线兜底，勿手改）\n"
        "   由 tools/build-roots.py 生成；热更新失败时使用此副本。 */\n"
        "const ROOT_DATA = "
    )
    compact = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    OUT_JS.write_text(header + compact + ";\n", encoding="utf-8")
    man = json.loads(MANIFEST.read_text(encoding="utf-8"))
    man["roots"]["version"] = data["version"]
    man["roots"]["count"] = data["meta"]["rootsInCorpus"]
    MANIFEST.write_text(json.dumps(man, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def audit_report(data: dict, builtin: dict, n: int, path: Path, seed: int = 20261128):
    keys = sorted(data["words"])
    rng = random.Random(seed)
    sample = keys if len(keys) <= n else rng.sample(keys, n)
    sample.sort()
    lines = [
        "# Play E 词根拆解抽检（%d 条）" % len(sample),
        "",
        "抽样种子 `%d`，从 words %d 条中抽 %d 条。抽检项：拼合还原、词义透明度、置信度。"
        % (seed, len(keys), len(sample)),
        "",
        "| # | 词 | 拆解 | 词根 | 置信度 | 内置释义 | 判定 |",
        "|---|---|---|---|---|---|---|",
    ]
    bad = 0
    for i, w in enumerate(sample, 1):
        row = data["words"][w]
        segs = "+".join(s["text"] for s in row["segments"])
        ok_join = "".join(s["text"] for s in row["segments"]) == w
        meaning = (builtin.get(w) or {}).get("meaning", "")
        # 自动栏：拼合必须过；透明度由执行者在本表「判定」栏人工确认
        auto = "拼合OK" if ok_join else "拼合失败"
        if not ok_join:
            bad += 1
        lines.append(
            "| %d | %s | %s | %s（%s） | %s | %s | %s |"
            % (i, w, segs, row["rootId"], row["rootZh"], row["confidence"],
               meaning.replace("|", "/"), auto)
        )
    lines += [
        "",
        "## 汇总",
        "",
        "- 抽检 %d 条，拼合失败 %d 条。" % (len(sample), bad),
        "- overall 与 words 交叉：%s"
        % (sorted(set(data["overall"]) & set(data["words"])) or "无（通过）"),
        "- 词根 %d，words %d，family≥4 的词根 %d。"
        % (len(data["roots"]), len(data["words"]),
           sum(1 for r in data["roots"].values() if len(r.get("family") or []) >= 4)),
        "",
    ]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return sample, bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--audit", type=int, default=0)
    ap.add_argument("--audit-out", default="docs/play-E-词根抽检.md")
    args = ap.parse_args()

    seed = load_seed()
    builtin = load_builtin_words()
    data, stats = build(seed, builtin)

    fam4 = [rid for rid, r in data["roots"].items() if len(r["family"]) >= 4]
    print("roots %d  words %d  family>=2 %d  family>=4 %d"
          % (len(data["roots"]), len(data["words"]),
             sum(1 for r in data["roots"].values() if len(r["family"]) >= 2),
             len(fam4)))
    print("dropped seed words:", ", ".join(stats["dropped_seed"]) or "(none)")
    print("missing builtin:", ", ".join(stats["missing"]) or "(none)")
    print("segment failed:", ", ".join(stats["failed"]) or "(none)")
    if stats["dropped_roots"]:
        print("dropped new roots (<2):", stats["dropped_roots"])
    print("family>=4:", ", ".join(fam4))

    # 硬校验
    overlap = set(data["overall"]) & set(data["words"])
    if overlap:
        raise SystemExit("overall 词出现在 words：%s" % sorted(overlap))
    for w, row in data["words"].items():
        if w != w.lower():
            raise SystemExit("非小写 key: %s" % w)
        if not concat_ok(row, w):
            raise SystemExit("拼合失败: %s" % w)
        if row.get("rootId") not in data["roots"]:
            raise SystemExit("words 引用缺失词根: %s -> %s" % (w, row.get("rootId")))
    if data["meta"]["wordsWithRoot"] < 400:
        print("警告：words 仅 %d，未过 400 门槛" % data["meta"]["wordsWithRoot"], file=sys.stderr)
    if len(data["roots"]) < 120:
        print("警告：roots 仅 %d，未过 120 门槛" % len(data["roots"]), file=sys.stderr)
    if sum(1 for r in data["roots"].values() if len(r["family"]) >= 4) < 20:
        print("警告：family≥4 不足 20", file=sys.stderr)

    if args.audit:
        sample, bad = audit_report(data, builtin, args.audit, Path(args.audit_out))
        print("wrote audit %s (%d rows, concat-fail %d)" % (args.audit_out, len(sample), bad))

    if args.dry_run:
        print("dry-run：未写文件")
        return
    write_outputs(data)
    print("已写入", OUT_JSON.relative_to(ROOT), OUT_JS.relative_to(ROOT), "manifest roots.version/count")


if __name__ == "__main__":
    main()
