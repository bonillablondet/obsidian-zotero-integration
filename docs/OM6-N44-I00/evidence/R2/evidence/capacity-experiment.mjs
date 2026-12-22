import { mkdtemp, mkdir, writeFile, readdir, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';

// Bounded synthetic only. Retained-size accounting is incremental over each
// canonical observation-row encoding; no repeated serialization of prior rows.
const base=await mkdtemp(join(tmpdir(),'om6-r2-capacity-'));
async function makeTree(name,count,size){const root=join(base,name);await mkdir(root);const data=Buffer.alloc(size,0x61);for(let i=0;i<count;i++)await writeFile(join(root,`n-${String(i).padStart(6,'0')}.md`),data);return root;}
async function enumerate(root,b){const start=performance.now();let entries=0,bytesRead=0,stateBytes=2,files=0;const stack=[{path:root,depth:0}];while(stack.length){if(performance.now()-start>b.deadlineMs)throw Error('incomplete:deadline');const dir=stack.pop();if(dir.depth>b.depth)throw Error('incomplete:depth');const names=await readdir(dir.path);for(const name of names){if(performance.now()-start>b.deadlineMs)throw Error('incomplete:deadline');if(++entries>b.entries)throw Error('incomplete:entries');const path=join(dir.path,name),st=await lstat(path);if(st.isDirectory()){stack.push({path,depth:dir.depth+1});continue;}if(!st.isFile())throw Error('incomplete:unsupported-entry');if(st.size>b.noteBytes)throw Error('incomplete:note-size');bytesRead+=st.size;if(bytesRead>b.aggregateBytes)throw Error('incomplete:aggregate');const row=JSON.stringify({path:relative(root,path),size:st.size});stateBytes+=Buffer.byteLength(row)+(files?1:0);if(stateBytes>b.stateBytes)throw Error('incomplete:state');files++;}}
return{result:'complete',entries,files,bytesRead,stateBytes,elapsedMs:Number((performance.now()-start).toFixed(3))};}
const budgets={entries:100000,depth:256,noteBytes:4194304,aggregateBytes:1073741824,stateBytes:67108864,deadlineMs:60000};
try{
 const workloads=[];
 for(const [name,count,size] of [['8k-x-1KiB',8000,1024],['3k-x-16KiB',3000,16384]]){const root=await makeTree(name,count,size);let result;try{result=await enumerate(root,budgets);}catch(e){result={result:'incomplete',reason:String(e)};}workloads.push({name,count,noteBytes:size,...result});}
 const boundaryRoot=await makeTree('ceiling-entry-boundary',1001,128);let boundary;try{boundary=await enumerate(boundaryRoot,{...budgets,entries:1000});}catch(e){boundary={result:'incomplete',reason:String(e)};}
 const cancelRoot=await makeTree('cancel-fixture',500,128);let cancellation;try{cancellation=await enumerate(cancelRoot,{...budgets,deadlineMs:0});}catch(e){cancellation={result:'incomplete',reason:String(e)};}
 console.log(JSON.stringify({fixtureId:randomUUID(),platform:{node:process.version,platform:process.platform},budgets,workloads,entryBoundary:{configuredEntries:1000,...boundary},cooperativeDeadline:{configuredMs:0,...cancellation},limitations:['single Linux temporary Btrfs filesystem','synthetic flat files; no Obsidian host APIs','one run per workload; timings are observations, not guarantees','state accounting covers canonical row bytes and separators, not JS heap','deadline checks only between completed asynchronous filesystem calls; cannot interrupt a blocked syscall']},null,2));
}finally{await rm(base,{recursive:true,force:true});}
