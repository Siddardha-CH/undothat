// Replays real commits of an open-source project as requests, hides a bug in one, and asks culprit to find it.
// Usage: node bench/real-projects.mjs <repo.git> <folder> <setup command> <check command> <file> <from> <to> [commits] [bug position]
import {Store} from '../lib/core.mjs';import {begin,end} from '../lib/record.mjs';import {culprit,storyData,lost,why} from '../lib/time.mjs';import {undo} from '../lib/undo.mjs';
import {spawnSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';
const [,,src,folder,setup,check,file,from,to,N='25',seed='11']=process.argv;const root=path.resolve(folder),name=path.basename(root);
const sh=(c,o={})=>spawnSync(c,{shell:true,cwd:root,encoding:'utf8',maxBuffer:1<<28,...o});const git=(...a)=>spawnSync('git',a,{cwd:root,encoding:'utf8',maxBuffer:1<<28});
if(fs.existsSync(root))throw new Error(`${root} already exists`);spawnSync('git',['clone','-q',src,root]);
const cs=git('rev-list','--first-parent','--reverse','HEAD').stdout.trim().split('\n').slice(-(+N)-1);
git('checkout','-q',cs[0]);let r=sh(setup);if(r.status)console.log('setup',r.stderr.slice(-300));
r=sh(check);console.log(name,'check before:',r.status===0?'passes':'FAILS '+(r.stdout+r.stderr).slice(-300));
const st=new Store(root);const bug=+seed;let T=[],bugId;
for(let i=1;i<cs.length;i++){let t=performance.now();begin(st,'s',git('log','-1','--format=%s',cs[i]).stdout.trim());let d=performance.now()-t;
 const p=git('diff','--binary',cs[i-1],cs[i]).stdout;if(p)spawnSync('git',['apply','--whitespace=nowarn'],{cwd:root,input:p});
 if(i===bug){const f=path.join(root,file),s=fs.readFileSync(f,'utf8');if(!s.includes(from))throw 'no bug spot';fs.writeFileSync(f,s.replace(from,to));bugId=st.load().requests.at(-1).id}
 t=performance.now();end(st,'s');T.push(d+performance.now()-t)}
T.sort((a,b)=>a-b);const files=sh('git ls-files | wc -l').stdout.trim();
let t=performance.now();const out=culprit(st,check);const got=out.match(/#(\d+)/)?.[1];
console.log(name,files,'files,',N,'requests | overhead per request median',T[T.length>>1].toFixed(0)+'ms max',T.at(-1).toFixed(0)+'ms | bug in',bugId,'culprit said',got,(performance.now()-t).toFixed(0)+'ms',out.includes('PROVEN')?'PROVEN':'',out.split('\n')[0]);
if(String(bugId)!==got)console.log(out.slice(0,900));
t=performance.now();const pt=out.match(/--only (\S+)/)?.[1];const o=undo(st,bugId,false,pt?[pt]:undefined);const back=sh(check).status===0;console.log(name,'undo:',o.split('\n')[0].slice(0,90),'| tests pass again:',back);
t=performance.now();storyData(st);console.log(name,'story',(performance.now()-t).toFixed(0)+'ms');
t=performance.now();lost(st,'function');console.log(name,'lost',(performance.now()-t).toFixed(0)+'ms');
