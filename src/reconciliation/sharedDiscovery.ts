import { createHash } from 'crypto';
import { inspectNote } from './engine';
import { ReadonlyVaultReader, ReadonlyVaultFile, ScopedEnumerationResult } from './discovery';
import { canonicalJson, DiscoveryBudget, DiscoveryRoot, PhysicalIdentityEvidence, validatePhysicalIdentity } from './policy';

export type DiscoveryFailure = 'unsafe-scope' | 'inaccessible' | 'budget-exhausted' | 'unsupported-provider' | 'incomplete-enumeration' | 'identity-conflict' | 'physical-incomplete';
export interface SharedIdentityEntry {
  path: string; kind: 'file' | 'directory'; byteLength: number; contentDigest: string | null;
  citekey: string | null; uri: string | null; malformedIdentity: boolean;
  physical: PhysicalIdentityEvidence; linkCount: number | null; rootIds: string[];
}
export interface SharedRootObservation {
  rootId: string; logicalPath: string; state: 'present' | 'absent' | 'unknown';
  logicalComplete: boolean; physicalComplete: boolean; complete: boolean; reason: DiscoveryFailure | null;
  physical: PhysicalIdentityEvidence | null; entryCount: number; bytesRead: number; entrySetDigest: string; observationDigest: string;
}
export interface SharedIdentityDiscovery {
  policyRevision: number; discoveryRevision: number; policyDigest: string; discoveryDigest: string; budget: DiscoveryBudget;
  acquisition: 'bounded-stream' | 'unsupported-pre-materialized' | 'provider-incomplete';
  logicalComplete: boolean; physicalComplete: boolean; complete: boolean; reason: DiscoveryFailure | null;
  roots: SharedRootObservation[]; entries: SharedIdentityEntry[]; notes: Array<{path:string;citekey:string|null;uri:string|null;malformedIdentity:boolean}>;
  identityConflicts: string[]; entrySetDigest: string; digest: string; totalEntries: number; bytesRead: number; stateBytes: number;
  observedAt: number; elapsedMs: number;
}
export interface DiscoveryPhysicalEvidence {
  status: 'verified' | 'unsupported' | 'incomplete';
  roots: Array<{rootId:string;logicalPath:string;state:'present'|'absent'|'unknown';physical:PhysicalIdentityEvidence|null}>;
  aliasGroups: string[][]; hardLinkAmbiguities: string[];
  protectedStorage?: Array<{role:string;logicalPath:string;physical:PhysicalIdentityEvidence|null}>;
}
export interface SharedDiscoveryInput {
  reader: ReadonlyVaultReader; roots: DiscoveryRoot[]; budget: DiscoveryBudget;
  policyRevision:number; discoveryRevision:number; policyDigest:string; discoveryDigest:string;
  physicalEvidence:DiscoveryPhysicalEvidence; now?:()=>number;
}
export interface CurrentDiscoveryBinding {policyRevision:number;discoveryRevision:number;policyDigest:string;discoveryDigest:string}
const observationDomain = 'org.obsidian-zotero-integration.reconciliation.observation.v1\n';
const hash = (domain:string, value:unknown) => createHash('sha256').update(domain,'utf8').update(canonicalJson(value),'utf8').digest('hex');
const inside = (path:string, root:string) => path === root || path.startsWith(`${root}/`);
const depthOf = (path:string) => path.split('/').length;
const physicalKey = (value:PhysicalIdentityEvidence) => `${value.provider}\n${value.providerVersion}\n${value.volumeId}\n${value.terminal.deviceId}\n${value.terminal.objectId}`;
const samePrefixComponent = (a:PhysicalIdentityEvidence,b:PhysicalIdentityEvidence,index:number) => {
  const left=a.components[index],right=b.components[index];
  return !!left&&!!right&&left.logicalPrefix===right.logicalPrefix&&left.objectType===right.objectType&&left.deviceId===right.deviceId&&left.objectId===right.objectId;
};
const physicalPrefix = (ancestor:PhysicalIdentityEvidence,descendant:PhysicalIdentityEvidence) =>
  ancestor.provider===descendant.provider&&ancestor.providerVersion===descendant.providerVersion&&ancestor.volumeId===descendant.volumeId&&
  ancestor.components.length<=descendant.components.length&&ancestor.components.every((_part,index)=>samePrefixComponent(ancestor,descendant,index));
const validPath = (path:string) => !!path&&path.normalize('NFC')===path&&!path.startsWith('/')&&!path.includes('\\')&&path.split('/').every(part=>!!part&&part!=='.'&&part!=='..');

export async function discoverSharedIdentities(input:SharedDiscoveryInput):Promise<SharedIdentityDiscovery> {
  const now=input.now??Date.now,started=now(),deadline=started+input.budget.deadlineMs;
  const roots=[...input.roots].sort((a,b)=>a.id.localeCompare(b.id,'en'));
  const finish=(logical:boolean,physical:boolean,reason:DiscoveryFailure|null,acquisition:SharedIdentityDiscovery['acquisition'],entries:SharedIdentityEntry[],rootRows:SharedRootObservation[],conflicts:string[],bytes:number,stateBytes:number):SharedIdentityDiscovery=>{
    const complete=logical&&physical&&reason===null,entrySetDigest=hash(observationDomain,{entries});
    const finalRoots=rootRows.map(root=>{
      const rootComplete=complete&&root.logicalComplete&&root.physicalComplete;
      const bound={rootId:root.rootId,logicalPath:root.logicalPath,state:rootComplete?root.state:'unknown',logicalComplete:root.logicalComplete,physicalComplete:root.physicalComplete,complete:rootComplete,reason:rootComplete?null:(reason??root.reason??'physical-incomplete'),physical:root.physical,entryCount:root.entryCount,bytesRead:root.bytesRead,entrySetDigest:root.entrySetDigest,policyRevision:input.policyRevision,discoveryRevision:input.discoveryRevision,policyDigest:input.policyDigest,discoveryDigest:input.discoveryDigest};
      return {...root,state:bound.state,complete:rootComplete,reason:bound.reason,observationDigest:hash(observationDomain,bound)};
    });
    const material={policyRevision:input.policyRevision,discoveryRevision:input.discoveryRevision,policyDigest:input.policyDigest,discoveryDigest:input.discoveryDigest,budget:input.budget,acquisition,logicalComplete:logical,physicalComplete:physical,complete,reason,roots:finalRoots,entries,identityConflicts:conflicts,entrySetDigest,totalEntries:entries.length,bytesRead:bytes,stateBytes};
    const observedAt=now(),elapsedMs=Math.max(0,observedAt-started);
    const notes=entries.filter(entry=>entry.kind==='file'&&entry.path.toLowerCase().endsWith('.md')).map(entry=>({path:entry.path,citekey:entry.citekey,uri:entry.uri,malformedIdentity:entry.malformedIdentity}));
    return {...material,notes,identityConflicts:conflicts,digest:hash(observationDomain,{...material,observedAt,elapsedMs}),observedAt,elapsedMs};
  };
  const fail=(reason:DiscoveryFailure,acquisition:SharedIdentityDiscovery['acquisition']='provider-incomplete')=>finish(false,false,reason,acquisition,[],[],[],0,0);
  if(!input.reader.enumerateInScope||!input.reader.cachedReadBounded)return fail('unsupported-provider','unsupported-pre-materialized');
  if(input.physicalEvidence.status==='unsupported')return fail('unsupported-provider');
  if(input.physicalEvidence.status!=='verified')return fail('physical-incomplete');
  if(input.physicalEvidence.aliasGroups.length||input.physicalEvidence.hardLinkAmbiguities.length)return fail('unsafe-scope');
  const rootEvidence=new Map(input.physicalEvidence.roots.map(evidence=>[evidence.rootId,evidence]));
  const rootPhysical=new Map<string,PhysicalIdentityEvidence>();
  for(const root of roots){
    const evidence=rootEvidence.get(root.id);
    if(!evidence||evidence.logicalPath!==root.path||evidence.state==='unknown'||!evidence.physical||!validatePhysicalIdentity(evidence.physical))return fail('physical-incomplete');
    const terminal=evidence.physical.components[evidence.physical.components.length-1];
    if(!terminal||terminal.logicalPrefix!==root.path||terminal.objectType!=='directory')return fail('unsafe-scope');
    rootPhysical.set(root.id,evidence.physical);
  }
  for(let i=0;i<roots.length;i++)for(let j=i+1;j<roots.length;j++){
    const left=roots[i],right=roots[j];if(!left||!right)continue;
    const lp=rootPhysical.get(left.id),rp=rootPhysical.get(right.id);if(!lp||!rp)continue;
    if(physicalKey(lp)===physicalKey(rp))return fail('unsafe-scope');
    if(inside(right.path,left.path)&&!physicalPrefix(lp,rp))return fail('unsafe-scope');
    if(inside(left.path,right.path)&&!physicalPrefix(rp,lp))return fail('unsafe-scope');
  }
  const protectedRows=input.physicalEvidence.protectedStorage??[];
  for(const protectedRoot of protectedRows){
    if(!protectedRoot.physical||!validatePhysicalIdentity(protectedRoot.physical))return fail('physical-incomplete');
    const terminal=protectedRoot.physical.components[protectedRoot.physical.components.length-1];
    if(!terminal||terminal.logicalPrefix!==protectedRoot.logicalPath||terminal.objectType!=='directory')return fail('unsafe-scope');
    for(const root of roots){
      const physical=rootPhysical.get(root.id);
      if(physical&&(inside(protectedRoot.logicalPath,root.path)||inside(root.path,protectedRoot.logicalPath)||physicalKey(physical)===physicalKey(protectedRoot.physical)||physicalPrefix(physical,protectedRoot.physical)||physicalPrefix(protectedRoot.physical,physical)))return fail('unsafe-scope');
    }
  }
  const entriesByPath=new Map<string,SharedIdentityEntry>(),physicalObjects=new Map<string,string>(),rootEntryCounts=new Map<string,number>(),rootBytes=new Map<string,number>();
  const citekeyIndex=new Map<string,Set<string>>(),uriIndex=new Map<string,Set<string>>();
  let entriesSeen=0,bytesRead=0,stateBytes=0,reason:DiscoveryFailure|null=null;
  const addState=(amount:number)=>{stateBytes+=amount;if(stateBytes>input.budget.stateBytes){reason='budget-exhausted';return false;}return true;};
  const visit=async(file:ReadonlyVaultFile):Promise<boolean>=>{
    if(now()>deadline){reason='budget-exhausted';return false;}
    entriesSeen++;if(entriesSeen>input.budget.entries){reason='budget-exhausted';return false;}
    if(!file||!validPath(file.path)||(file.kind!=='file'&&file.kind!=='directory')){reason='unsafe-scope';return false;}
    const memberships=roots.filter(root=>inside(file.path,root.path));if(!memberships.length)return true;
    if(depthOf(file.path)>input.budget.depth){reason='budget-exhausted';return false;}
    const physical=file.physical;
    if(!physical||!validatePhysicalIdentity(physical)) {reason='physical-incomplete';return false;}
    const terminal=physical.components[physical.components.length-1];
    if(!terminal||terminal.logicalPrefix!==file.path||terminal.objectType!==file.kind){reason='unsafe-scope';return false;}
    for(const root of memberships){const rootIdentity=rootPhysical.get(root.id);if(!rootIdentity||!physicalPrefix(rootIdentity,physical)){reason='unsafe-scope';return false;}}
    if(file.kind==='file'&&file.linkCount===undefined){reason='physical-incomplete';return false;}
    if(file.kind==='file'&&file.linkCount!==1){reason='unsafe-scope';return false;}
    const objectKey=physicalKey(physical),priorPath=physicalObjects.get(objectKey);
    if(priorPath&&priorPath!==file.path){reason='unsafe-scope';return false;}
    physicalObjects.set(objectKey,file.path);
    let contentDigest:string|null=null,citekey:string|null=null,uri:string|null=null,malformedIdentity=false,byteLength=0;
    if(file.kind==='file'&&file.path.toLowerCase().endsWith('.md')){
      if(file.fileHandle===undefined||file.byteLength===undefined||!Number.isSafeInteger(file.byteLength)||file.byteLength<0){reason='inaccessible';return false;}
      if(file.byteLength>input.budget.noteBytes||bytesRead+file.byteLength>input.budget.aggregateReadBytes){reason='budget-exhausted';return false;}
      let observed:{content:string;bytesRead:number};
      try{observed=await input.reader.cachedReadBounded(file.fileHandle,input.budget.noteBytes);}catch{reason='inaccessible';return false;}
      if(now()>deadline){reason='budget-exhausted';return false;}
      const encoded=new TextEncoder().encode(observed.content);
      if(!Number.isSafeInteger(observed.bytesRead)||observed.bytesRead!==encoded.byteLength||observed.bytesRead!==file.byteLength){reason='inaccessible';return false;}
      if(observed.bytesRead>input.budget.noteBytes||bytesRead+observed.bytesRead>input.budget.aggregateReadBytes){reason='budget-exhausted';return false;}
      byteLength=observed.bytesRead;bytesRead+=byteLength;contentDigest=createHash('sha256').update(encoded).digest('hex');
      const inspected=inspectNote({path:file.path,kind:'file',content:observed.content});citekey=inspected.citekey;uri=inspected.uri;malformedIdentity=inspected.malformedIdentity;
    }else byteLength=file.byteLength??0;
    const rootIds=memberships.map(root=>root.id).sort();
    const existing=entriesByPath.get(file.path);
    if(existing){
      const comparable={path:file.path,kind:file.kind,byteLength,contentDigest,citekey,uri,malformedIdentity,physical,linkCount:file.linkCount??null};
      const prior={path:existing.path,kind:existing.kind,byteLength:existing.byteLength,contentDigest:existing.contentDigest,citekey:existing.citekey,uri:existing.uri,malformedIdentity:existing.malformedIdentity,physical:existing.physical,linkCount:existing.linkCount};
      if(canonicalJson(comparable)!==canonicalJson(prior)){reason='unsafe-scope';return false;}
      const added=memberships.filter(root=>!existing.rootIds.includes(root.id));
      existing.rootIds=[...existing.rootIds,...added.map(root=>root.id)].sort();
      for(const root of added){rootEntryCounts.set(root.id,(rootEntryCounts.get(root.id)??0)+1);rootBytes.set(root.id,(rootBytes.get(root.id)??0)+existing.byteLength);}
      return addState(added.reduce((sum,root)=>sum+new TextEncoder().encode(root.id).byteLength+16,0));
    }
    const item:SharedIdentityEntry={path:file.path,kind:file.kind,byteLength,contentDigest,citekey,uri,malformedIdentity,physical,linkCount:file.linkCount??null,rootIds};
    const itemBytes=new TextEncoder().encode(canonicalJson(item)).byteLength;
    const indexBytes=(citekey?new TextEncoder().encode(citekey).byteLength+32:0)+(uri?new TextEncoder().encode(uri).byteLength+32:0);
    if(!addState(itemBytes+indexBytes+rootIds.reduce((total,id)=>total+new TextEncoder().encode(id).byteLength+16,0)))return false;
    entriesByPath.set(file.path,item);for(const root of memberships){rootEntryCounts.set(root.id,(rootEntryCounts.get(root.id)??0)+1);rootBytes.set(root.id,(rootBytes.get(root.id)??0)+byteLength);}
    if(citekey){const paths=citekeyIndex.get(citekey)??new Set<string>();paths.add(file.path);citekeyIndex.set(citekey,paths);}
    if(uri){const paths=uriIndex.get(uri)??new Set<string>();paths.add(file.path);uriIndex.set(uri,paths);}
    return true;
  };
  let enumeration:ScopedEnumerationResult;
  try{enumeration=await input.reader.enumerateInScope(roots.map(root=>root.path),{maxEntries:input.budget.entries,maxDepth:input.budget.depth,deadlineMs:input.budget.deadlineMs},visit);}catch{return fail('incomplete-enumeration');}
  if(reason)return fail(reason);
  if(enumeration.status==='unsupported')return fail('unsupported-provider');
  const logical=enumeration.status==='complete'&&enumeration.errors.length===0&&enumeration.unavailable.length===0&&now()<=deadline;
  if(!logical)return fail('incomplete-enumeration');
  const entries=[...entriesByPath.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),conflicts:string[]=[];
  for(const [key,paths]of citekeyIndex)if(paths.size>1)conflicts.push(`citekey:${key}`);
  for(const [uri,paths]of uriIndex)if(paths.size>1)conflicts.push(`uri:${uri}`);
  for(const entry of entries)if(entry.malformedIdentity)conflicts.push(`malformed:${entry.path}`);
  conflicts.sort();
  const rootRows:SharedRootObservation[]=roots.map(root=>{
    const physical=rootPhysical.get(root.id)??null,ev=rootEvidence.get(root.id);
    const rootEntries=entries.filter(entry=>entry.rootIds.includes(root.id));
    return {rootId:root.id,logicalPath:root.path,state:ev?.state??'unknown',logicalComplete:true,physicalComplete:!!physical,complete:true,reason:null,physical,entryCount:rootEntryCounts.get(root.id)??0,bytesRead:rootBytes.get(root.id)??0,entrySetDigest:hash(observationDomain,{rootId:root.id,entries:rootEntries}),observationDigest:''};
  });
  const provisional={policyRevision:input.policyRevision,discoveryRevision:input.discoveryRevision,policyDigest:input.policyDigest,discoveryDigest:input.discoveryDigest,budget:input.budget,acquisition:'bounded-stream',logicalComplete:true,physicalComplete:true,complete:conflicts.length===0,reason:conflicts.length?'identity-conflict':null,roots:rootRows,entries,entrySetDigest:hash(observationDomain,{entries}),totalEntries:entries.length,bytesRead,stateBytes};
  const finalStateBytes=stateBytes+new TextEncoder().encode(canonicalJson(provisional)).byteLength;
  if(finalStateBytes>input.budget.stateBytes)return fail('budget-exhausted');
  const result=finish(true,true,conflicts.length?'identity-conflict':null,'bounded-stream',entries,rootRows,conflicts,bytesRead,finalStateBytes);
  if(finalStateBytes+new TextEncoder().encode(canonicalJson({...result,digest:''})).byteLength>input.budget.stateBytes)return fail('budget-exhausted');
  return result;
}
export function isSharedDiscoveryCurrent(result:SharedIdentityDiscovery,current:CurrentDiscoveryBinding){
  return result.complete&&result.policyRevision===current.policyRevision&&result.discoveryRevision===current.discoveryRevision&&result.policyDigest===current.policyDigest&&result.discoveryDigest===current.discoveryDigest;
}
export function resolveSharedIdentity(result:SharedIdentityDiscovery,identity:{citekey:string|null;uri:string|null},current:CurrentDiscoveryBinding):{status:'found';path:string}|{status:'absent'}|{status:'conflict'}|{status:'incomplete';reason:string}{
  const bindingCurrent=result.policyRevision===current.policyRevision&&result.discoveryRevision===current.discoveryRevision&&result.policyDigest===current.policyDigest&&result.discoveryDigest===current.discoveryDigest;
  if(!bindingCurrent||!result.complete&&result.reason!=='identity-conflict')return {status:'incomplete',reason:'stale-or-incomplete-observation'};
  if(result.identityConflicts.length)return {status:'conflict'};
  if(!identity.citekey||!identity.uri)return {status:'conflict'};
  const keyMatches=result.notes.filter(note=>note.citekey===identity.citekey),uriMatches=result.notes.filter(note=>note.uri===identity.uri);
  const key=keyMatches[0],uri=uriMatches[0];
  if(keyMatches.length>1||uriMatches.length>1)return {status:'conflict'};
  if(key&&key.malformedIdentity||uri&&uri.malformedIdentity)return {status:'conflict'};
  if(key&&key.uri!==identity.uri||uri&&uri.citekey!==identity.citekey)return {status:'conflict'};
  if(key&&uri&&key.path!==uri.path)return {status:'conflict'};
  if(!!key!==!!uri)return {status:'conflict'};
  return key&&uri?{status:'found',path:key.path}:{status:'absent'};
}
