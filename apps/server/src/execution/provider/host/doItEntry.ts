// The reviewed package exposes a runHook seam. Only Pi-supplied edit fragments enter
// the scanner. Never let its Git commands, path checks or greps inspect the checkout.
export function doItEntry(worker: boolean) {
  return String.raw`import {createDoItPiExtension} from "./extensions/index.ts";
import {spawnHook} from "./extensions/bridge.ts";
import {dirname,extname,join} from "node:path";
import {fileURLToPath} from "node:url";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

const root=dirname(fileURLToPath(import.meta.url));
const env={
  HOME:root,TMPDIR:root,PATH:"/usr/bin:/bin",
  GIT_DIR:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",
  PI_CODING_AGENT_DIR:root,PI_SUBAGENT_CHILD:"${worker ? "1" : "0"}"
};
const empty={exitCode:0,stdout:"",stderr:""};
const unavailable={...empty,exitCode:1,diagnostic:"Isolated edit quality check unavailable."};
const execute=promisify(execFile);
// Checks needing whole-file size, neighbours, consumers, or path conventions
// cannot be inferred from a private repository containing a single fragment.
const localChecks=new Set(["narrative-comment","orphan-todo","tombstone","case-list",
  "swallow-error","test-weakened","secret-leak","type-escape","test-fiction"]);

async function runHook(dir,script,payload,options) {
  // spawnHook merges overrides into process.env. Mask inherited secrets on each launch.
  const cleared=Object.fromEntries(Object.keys(process.env).map(name=>[name,undefined]));
  const safe={...cleared,...options.env};
  if(script!=="write-quality-lint.sh")
    return spawnHook(dir,script,payload,{...options,env:safe});
  const input=payload.tool_input;
  const suffix=extname(input?.path ?? "");
  if(!/^\.(tsx?|jsx?|mjs|cjs|py|go|rs|java|rb|sh|bash|cpp|cc|cxx|c|h|hpp)$/.test(suffix)) return empty;
  const edits=payload.tool_name==="Write" ? [{oldText:"",newText:input.content}] : input.edits ?? [input];
  if(!Array.isArray(edits) || !edits.length || edits.some(e=>typeof e?.oldText!=="string" || typeof e.newText!=="string")) return unavailable;
  const before=edits.map(e=>e.oldText).join("\n");
  const after=edits.map(e=>e.newText).join("\n");
  if(Buffer.byteLength(before)+Buffer.byteLength(after)>1048576) return unavailable;
  let cwd;
  try {
    cwd=await mkdtemp(join(root,"scan-"));
    const file=join(cwd,"change"+suffix);
    const isolated={...env,HOME:cwd,GIT_DIR:join(cwd,".git"),GIT_WORK_TREE:cwd};
    const git=(...args)=>execute("/usr/bin/git",args,{cwd,env:isolated,timeout:2000,signal:options.signal});
    await git("init","-q","--template=");
    await writeFile(file,before,{flag:"wx",mode:0o600});
    await git("add","--",file);
    await git("-c","user.name=Exodus","-c","user.email=local@localhost","commit","-qm","input");
    await writeFile(file,after);
    const result=await spawnHook(dir,script,{
      session_id:payload.session_id,cwd,tool_name:payload.tool_name,tool_input:{path:file}
    },{...options,env:{...safe,...isolated}});
    if(result.exitCode!==0 || result.unavailable || result.diagnostic) return unavailable;
    if(!result.additionalContext) return empty;
    // Drop scanner details, which can include source text or matched values.
    const families=/ matched ([a-z0-9,-]+)\./.exec(result.additionalContext)?.[1];
    if(!families) return unavailable;
    const applicable=families.split(",").filter(name=>localChecks.has(name));
    return applicable.length ? {...empty,additionalContext:"do-it write-quality-lint (submitted changes): "+applicable.join(",")} : empty;
  } catch { return unavailable; }
  finally { if(cwd) await rm(cwd,{recursive:true,force:true}); }
}
const install=createDoItPiExtension({pluginRoot:root,env,runHook});
export default function register(pi) {
  install({...pi,on(event,listener){
    if(event!=="tool_result") return pi.on(event,listener);
    pi.on(event,(result,ctx)=>result.isError ? undefined : listener(result,ctx));
  }});
}`;
}
