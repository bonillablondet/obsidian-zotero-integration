import { mkdtemp, mkdir, writeFile, readdir, stat, realpath, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';

const base=await mkdtemp(join(tmpdir(),'om6-n44-i00-bounds-'));
const run=async(name,fn)=>{const t=performance.now();try{const data=await fn();return{name,elapsedMs:Number((performance.now()-t).toFixed(3)),result:'completed',...data};}catch(e){return{name,elapsedMs:Number((performance.now()-t).toFixed(3)),result:'error',error:String(e)};}};
async function enumerate(root,limits){const start=performance.now(),stack=[{p:root,d:0}],entries=[],notes=[];let bytes=0,retained=0;while(stack.length){if(performance.now()-start>limits.deadlineMs)throw Error('incomplete:cooperative-deadline');const cur=stack.pop();if(cur.d>limits.depth)throw Error('incomplete:depth');const names=(await readdir(cur.p)).sort();for(const name of names){if(++entries.length>limits.entries)throw Error('incomplete:entry-count');const p=join(cur.p,name),s=await stat(p);if(s.isDirectory())stack.push({p,d:cur.d+1});else if(s.isFile()){if(s.size>limits.noteBytes)throw Error('incomplete:note-size');bytes+=s.size;if(bytes>limits.aggregateBytes)throw Error('incomplete:aggregate-bytes');notes.push({p:relative(root,p),size:s.size,dev:String(s.dev),ino:String(s.ino),links:s.nlink});retained=Buffer.byteLength(JSON.stringify(notes));if(retained>limits.stateBytes)throw Error('incomplete:state-bytes');}}}return{entries:entries.length,files:notes.length,bytesRead:bytes,serializedStateBytes:retained};}
try{
 const tree=join(base,'sample');await mkdir(tree);const payload=Buffer.alloc(4096,0x61);for(let i=0;i<5000;i++)await writeFile(join(tree,`n-${String(i).padStart(5,'0')}.md`),payload);
 const limits={entries:5000,depth:48,noteBytes:262144,aggregateBytes:33554432,stateBytes:1048576,deadlineMs:5000};
 const typical=await run('5000-files-x-4096-bytes',()=>enumerate(tree,limits));
 await writeFile(join(tree,'n-05000.md'),payload);
 const entryBoundary=await run('5001-files-with-entry-limit-5000',()=>enumerate(tree,limits));
 const aggregate=join(base,'aggregate');await mkdir(aggregate);for(let i=0;i<129;i++)await writeFile(join(aggregate,`n-${String(i).padStart(3,'0')}.md`),Buffer.alloc(262144));
 const aggregateBoundary=await run('129-files-x-262144-with-aggregate-limit-33554432',()=>enumerate(aggregate,limits));
 const stateBoundary=await run('5000-files-with-state-limit-320000',()=>enumerate(tree,{...limits,stateBytes:320000}));
 const deadlineBoundary=await run('zero-millisecond-cooperative-deadline',()=>enumerate(tree,{...limits,deadlineMs:0}));
 const overSize=join(base,'over-size');await mkdir(overSize);await writeFile(join(overSize,'large.md'),Buffer.alloc(262145));const sizeBoundary=await run('single-file-1-byte-over-proposed-limit',()=>enumerate(overSize,limits));
 const exactSize=join(base,'exact-size');await mkdir(exactSize);await writeFile(join(exactSize,'large.md'),Buffer.alloc(262144));const exactSizeBoundary=await run('single-file-exactly-at-proposed-limit',()=>enumerate(exactSize,limits));
 const exactDepth=join(base,'exact-depth');let ed=exactDepth;await mkdir(ed);for(let i=0;i<48;i++){ed=join(ed,'d');await mkdir(ed);}await writeFile(join(ed,'at-depth.md'),'x');const exactDepthBoundary=await run('file-at-depth-48',()=>enumerate(exactDepth,limits));
 const deep=join(base,'deep');let d=deep;await mkdir(d);for(let i=0;i<50;i++){d=join(d,'d');await mkdir(d);}const depthBoundary=await run('depth-49-when-limit-48',()=>enumerate(deep,limits));
 const hard=join(base,'hardlinks');await mkdir(hard);const a=join(hard,'a.md'),b=join(hard,'b.md'),unrelated=join(hard,'unrelated.bin');await writeFile(a,'synthetic note');await link(a,b);await writeFile(unrelated,'unrelated synthetic binary');const sa=await stat(a),sb=await stat(b),su=await stat(unrelated);const samePathObservations=await Promise.all([a,a].map(p=>realpath(p)));
 const hardlinks={samePathDeduplicates:samePathObservations[0]===samePathObservations[1],distinctPathsSamePhysicalObject:String(sa.dev)===String(sb.dev)&&String(sa.ino)===String(sb.ino),linkCountA:sa.nlink,linkCountB:sb.nlink,unrelatedLinkCount:su.nlink,proposedDisposition:'refuse only when affected managed note has nlink>1 or conflicting path ownership; unrelated files do not block'};
 console.log(JSON.stringify({fixtureId:randomUUID(),proposedLimits:{entries:5000,depth:48,noteBytes:262144,aggregateBytes:33554432,stateBytes:1048576,cooperativeDeadlineMs:5000},typical,entryBoundary,aggregateBoundary,stateBoundary,deadlineBoundary,sizeBoundary,exactSizeBoundary,depthBoundary,exactDepthBoundary,hardlinks,limitations:['single Linux Btrfs temp filesystem','serialized JSON state is a retained-size proxy, not process heap measurement','deadline is cooperative and cannot interrupt a blocked filesystem syscall','not a production or Obsidian filesystem qualification']},null,2));
}finally{await rm(base,{recursive:true,force:true});}
