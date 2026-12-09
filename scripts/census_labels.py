#!/usr/bin/env python3
"""Deterministic guess-list labels for the census (keyless, local only).
Order: curated label from Yuki batch files; else first_ref. A collision inside a
shared-name group appends ", <first_ref>"; any still-colliding label appends " (<id>)".
Writes the enriched census JSON to argv[2]. Prints counts only."""
import json,glob,collections,sys,os
src=sys.argv[1]; out=sys.argv[2]
c=json.load(open(os.path.join(src,'yuki/characters.census.json')))
# Yuki's merges (tools/merges.json): a src with verses=null is the same person as dst and leaves the census.
M=json.load(open(os.path.join(src,'yuki/tools/merges.json')))['merges']
gone={m['src'] for m in M if m['verses'] is None}
c=[x for x in c if x['id'] not in gone]
# Delivered batch records carry final names, aliases and curated labels; they override the census entry.
lab={}; final={}
for f in sorted(glob.glob(os.path.join(src,'yuki/characters*.b0*.json'))):
  for x in json.load(open(f)):
    final[x['id']]=x
    if x.get('label'): lab[x['id']]=(x['label'],x.get('label_ref'))
# Character batches hold Role, Tribe, and Era for people who are not Classic
# answers yet. Copy those values onto the census row. Refs stay off this file.
TRAIT_FIELDS=('gender','testament','first_book','roles','tribe_or_nation','era')
trait_rows=0
for x in c:
  if x['id'] in final:
    batch=final[x['id']]
    x['name']=batch.get('name',x['name']); x['aliases']=batch.get('aliases',x.get('aliases') or [])
    moved=False
    for key in TRAIT_FIELDS:
      value=batch.get(key)
      if value in (None,'',[]): continue
      x[key]=value
      moved=True
    if moved: trait_rows+=1
norm=lambda s:''.join(ch for ch in s.lower() if ch.isalnum())
keys=collections.defaultdict(set)
for x in c:
  for n in [x['name']]+list(x.get('aliases') or []): keys[norm(n)].add(x['id'])
groups=[s for s in keys.values() if len(s)>1]
need=set().union(*groups) if groups else set()
by={x['id']:x for x in c}
L={i:(lab[i] if i in lab else (by[i]['first_ref'],by[i]['first_ref'])) for i in need}
def fix(step):
  n=0
  for s in groups:
    cnt=collections.Counter(L[i][0] for i in s)
    for i in sorted(s):
      if cnt[L[i][0]]>1:
        lbl,ref=L[i]
        L[i]=((f"{lbl}, {by[i]['first_ref']}" if step==1 and lbl!=by[i]['first_ref'] else f"{lbl} ({i})"),ref); n+=1
  return n
a=fix(1); b=fix(2); c2=fix(2)
assert c2==0 or fix(2)==0
for x in c:
  x['label'],x['label_ref']=(L[x['id']] if x['id'] in L else (None,None))
json.dump(c,open(out,'w'),ensure_ascii=False,separators=(',',':'))
print(f"merged_out={len(gone)} records={len(c)} labeled={len(need)} curated={len(need&set(lab))} ref_fallback={len(need-set(lab))} collision_fixes={a}+{b} traits={trait_rows}")
