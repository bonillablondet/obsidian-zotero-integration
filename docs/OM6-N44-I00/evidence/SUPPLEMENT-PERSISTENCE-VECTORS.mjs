import { createHash } from 'node:crypto';

const digest = (s) => createHash('sha256').update(s).digest('hex');
const canonical = (v) => {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0)) return String(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  throw new TypeError('unsupported canonical value');
};
const domain = (d, v) => digest(`OM6-N44-I00/${d}/v1\n${canonical(v)}`);
const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join('\0') === [...keys].sort().join('\0');
const HEX = /^[a-f0-9]{64}$/;
const events = {
  intent: ['binding','effects','source','target'],
  'staged-asset': ['destination','digest','dev','ino','path'], 'staged-note': ['destination','digest','dev','ino','path'],
  'directory-create-intent': ['expected','path'], 'directory-created': ['dev','ino','path'],
  'asset-reused-verified': ['digest','path'], 'publication-intent': ['destination','digest','kind','stage'],
  published: ['destination','digest','dev','ino'], 'staging-retire-intent': ['digest','path'], 'staging-retired': ['path'],
  'append-intent': ['intended','intendedDigest','path','preimage','preimageDigest'], 'append-runtime-error': ['error','observedPostimage','observedPreimage','path'],
  'append-verified': ['digest','path'], 'postconditions-verified': ['assetCount','digest','note'], unresolved: ['error','permanentTargetsMayHaveChanged'],
  complete: ['digest','note'], 'operator-artifact-retirement': ['dev','digest','evidenceDigest','ino','path','rationale','reportDigest'],
  'operator-resolution': ['decision','evidenceDigest','rationale','reportDigest'],
};
function validatePayload(event, p) {
  if (!events[event] || !exact(p, events[event])) throw Error(`payload-shape:${event}`);
  if (event === 'intent') {
    if (!exact(p.binding, ['assetScope','discoveryRevision','policyRevision','physicalVault']) || !Array.isArray(p.effects) || !exact(p.source, ['digest','identity']) || !HEX.test(p.source.digest) || !exact(p.target, ['action','expected','intendedDigest','path'])) throw Error('intent-shape');
    if (!['create','append'].includes(p.target.action) || !['absent','existing'].includes(p.target.expected) || !HEX.test(p.target.intendedDigest)) throw Error('intent-target');
    if (!p.binding.policyRevision || !p.binding.discoveryRevision || !p.binding.physicalVault || !exact(p.binding.assetScope, ['contractVersion','logicalRoot','policyDigest','physicalIdentity']) || p.binding.assetScope.contractVersion !== 1 || !HEX.test(p.binding.assetScope.policyDigest) || !p.binding.assetScope.physicalIdentity) throw Error('intent-scope');
    if (p.effects.length === 0) throw Error('empty-effects-no-intent');
  }
}
function makeRecord(seq, event, payload, prev = null) {
  validatePayload(event, payload);
  const r = { schemaVersion: 3, operationId: '00000000-0000-4000-8000-000000000001', sequence: seq, previousDigest: prev, event, timestamp: '2030-01-02T03:04:05.000Z', intentDigest: 'f'.repeat(64), payload };
  return { ...r, recordDigest: domain('record', r) };
}
function validateHistory(rows) {
  if (!Array.isArray(rows) || !rows.length) throw Error('empty-history');
  let previous = null;
  for (let i=0;i<rows.length;i++) {
    const r=rows[i];
    if (!exact(r,['schemaVersion','operationId','sequence','previousDigest','event','timestamp','intentDigest','payload','recordDigest']) || r.schemaVersion!==3 || r.sequence!==i || r.previousDigest!==previous || !HEX.test(r.intentDigest) || !HEX.test(r.recordDigest) || !Number.isFinite(Date.parse(r.timestamp))) throw Error('record-envelope');
    const {recordDigest,...unsigned}=r;
    if (domain('record',unsigned)!==recordDigest) throw Error('record-digest');
    validatePayload(r.event,r.payload);
    if (i===0 && r.event!=='intent' || i>0 && r.event==='intent') throw Error('intent-order');
    if (i>0 && rows.slice(0,i).some(x=>['complete','operator-resolution'].includes(x.event))) throw Error('after-terminal');
    previous=recordDigest;
  }
  const last=rows.at(-1).event;
  if (last==='complete' && !rows.some(x=>x.event==='postconditions-verified')) throw Error('complete-without-postconditions');
  return last;
}

const noteDigest = digest('synthetic note');
const intent = {
  binding: { policyRevision:'cfg:7', discoveryRevision:'disc:4', assetScope:{contractVersion:1,logicalRoot:'Media/Zotero',policyDigest:'a'.repeat(64),physicalIdentity:'dev=1;ino=9;mount=m1'}, physicalVault:'dev=1;ino=2;fs=1;mount=m1' },
  effects:[{kind:'note-create',path:'References/a.md',digest:noteDigest}],
  source:{identity:{citekey:'synthetic',uri:'zotero://item/1',itemKey:'1'},digest:'b'.repeat(64)},
  target:{action:'create',expected:'absent',path:'References/a.md',intendedDigest:noteDigest},
};
const i0=makeRecord(0,'intent',intent);
const p1=makeRecord(1,'postconditions-verified',{note:'References/a.md',digest:noteDigest,assetCount:0},i0.recordDigest);
const c2=makeRecord(2,'complete',{note:'References/a.md',digest:noteDigest},p1.recordDigest);
const vectors=[];
const check=(name,fn,expected)=>{try{const got=fn();vectors.push({name,result:'accepted',value:got,expected});}catch(e){vectors.push({name,result:'rejected',reason:e.message,expected});}};
check('canonical-object-key-order',()=>canonical({z:1,a:'x'}),'{"a":"x","z":1}');
check('canonical-array-order-preserved',()=>canonical([2,1]),'[2,1]');
check('record-digest-and-chain-valid',()=>validateHistory([i0,p1,c2]),'complete');
check('payload-key-order-does-not-change-domain',()=>domain('probe',{z:1,a:2})===domain('probe',{a:2,z:1}),true);
check('tampered-payload-rejected',()=>validateHistory([{...i0,payload:{...intent,target:{...intent.target,path:'References/b.md'}}}]),'record-digest');
check('v2-not-accepted-as-v3',()=>validateHistory([{...i0,schemaVersion:2}]),'record-envelope');
check('empty-effects-explicitly-not-an-intent',()=>makeRecord(0,'intent',{...intent,effects:[]}), 'empty-effects-no-intent');
check('missing-scope-rejected',()=>makeRecord(0,'intent',{...intent,binding:{...intent.binding,assetScope:undefined}}),'intent-scope');
check('unknown-payload-key-rejected',()=>makeRecord(0,'staging-retired',{path:'stage',extra:true}),'payload-shape:staging-retired');
check('completed-history-requires-postconditions',()=>validateHistory([i0,makeRecord(1,'complete',{note:'References/a.md',digest:noteDigest},i0.recordDigest)]),'complete-without-postconditions');
function classifyV2({ terminal, paths, rootScope, transitions=[], currentRoot, unreadable=false, replaced=false }) {
  if (unreadable || replaced) return {scope:'indeterminate', history:terminal==='complete'?'completed':terminal==='unresolved'?'unresolved':'interrupted'};
  if (!paths.every(p=>p.startsWith('998-Media/') && !p.split('/').includes('..'))) return {scope:'unsupported-root',history:terminal};
  const hasTransition = transitions.filter(t=>t.path==='998-Media' && t.event==='directory-created' && currentRoot.startsWith(`${t.dev}:${t.ino}:`)).length===1;
  const rootValid = typeof rootScope==='string' && rootScope===currentRoot || rootScope===null && hasTransition;
  if (!rootValid) return {scope:'indeterminate',history:terminal==='complete'?'completed':terminal==='unresolved'?'unresolved':'interrupted'};
  return {scope:'reconstructable',history:terminal==='complete'?'completed':terminal==='unresolved'?'unresolved':'interrupted'};
}
const oldBase={paths:['998-Media/Zotero/A/ann.png'],rootScope:'1:9:m1',currentRoot:'1:9:m1'};
for (const [name, input, expected] of [
  ['v2-complete-root-pinned',{...oldBase,terminal:'complete'},{scope:'reconstructable',history:'completed'}],
  ['v2-interrupted-root-pinned',{...oldBase,terminal:'published'},{scope:'reconstructable',history:'interrupted'}],
  ['v2-absent-root-authorized-create',{...oldBase,terminal:'intent',rootScope:null,transitions:[{event:'directory-created',path:'998-Media',dev:'1',ino:'9'}]},{scope:'reconstructable',history:'interrupted'}],
  ['v2-missing-root-pin',{...oldBase,terminal:'complete',rootScope:undefined},{scope:'indeterminate',history:'completed'}],
  ['v2-replaced-root',{...oldBase,terminal:'complete',currentRoot:'1:10:m1',replaced:true},{scope:'indeterminate',history:'completed'}],
  ['v2-unreadable-root',{...oldBase,terminal:'intent',unreadable:true},{scope:'indeterminate',history:'interrupted'}],
  ['v2-outside-historical-root',{...oldBase,terminal:'complete',paths:['Media/Zotero/A/ann.png']},{scope:'unsupported-root',history:'complete'}],
]) {
  const got=classifyV2(input); vectors.push({name,result:JSON.stringify(got)===JSON.stringify(expected)?'accepted':'unexpected',value:got,expected});
}
console.log(JSON.stringify({canonical:{object:canonical({z:1,a:'x'}),array:canonical([2,1]),recordDigest:i0.recordDigest,intentDigest:domain('intent',intent)},vectors},null,2));
