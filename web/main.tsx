import React, { useState, useEffect, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type Task={id:string;title:string;status:"open"|"active"|"done";created_at:string;updated_at:string};
type User={username:string};
async function api<T>(url:string,method="GET",data?:unknown):Promise<T>{
  const result=await fetch(url,{method,credentials:"same-origin",headers:method==="GET"?{}:{"Content-Type":"application/json","X-Studio-Request":"1"},body:method==="GET"?undefined:JSON.stringify(data??{})});
  if(result.status===204)return undefined as T;
  const body=await result.json();
  if(!result.ok)throw new Error(body.error??"Request failed");
  return body as T;
}
function App(){
  const [user,setUser]=useState<User|null>(null);
  const [tasks,setTasks]=useState<Task[]>([]);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [mode,setMode]=useState<"login"|"register">("login");
  const [name,setName]=useState("");
  const [password,setPassword]=useState("");
  const [title,setTitle]=useState("");
  const refresh=async()=>setTasks((await api<{tasks:Task[]}>("/api/tasks")).tasks);
  useEffect(()=>{api<{user:User}>("/api/me").then(async r=>{setUser(r.user);await refresh();}).catch(()=>{}).finally(()=>setLoading(false));},[]);
  const action=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError("");try{await fn();}catch(e){setError(e instanceof Error?e.message:"Request failed");}finally{setBusy(false);}};
  const auth=(e:FormEvent)=>{e.preventDefault();void action(async()=>{const r=await api<{user:User}>("/api/"+mode,"POST",{username:name,password});setUser(r.user);setPassword("");await refresh();});};
  const create=(e:FormEvent)=>{e.preventDefault();void action(async()=>{await api("/api/tasks","POST",{title});setTitle("");await refresh();});};
  return <><header><span className="brand">STUDIO <i>/</i> TASKDESK</span><span className="tag">NODE.JS · POSTGRESQL</span>{user&&<div className="nav"><span>{user.username}</span><button className="ghost" disabled={busy} onClick={()=>void action(async()=>{await api("/api/logout","POST");setUser(null);setTasks([]);})}>Sign out</button></div>}</header><main>{error&&<p role="alert" className="error">{error}</p>}{loading?<p>Connecting…</p>:!user?<section className="panel narrow"><span className="eyebrow">PRIVATE WORKSPACE</span><h1>{mode==="login"?"Sign in":"Create test account"}</h1><p>Track work in a persistent PostgreSQL workspace. Use disposable test data only.</p><form onSubmit={auth}><label>Username<input autoComplete="username" value={name} onChange={e=>setName(e.target.value)} required minLength={3} maxLength={32}/></label><label>Password<input type="password" autoComplete={mode==="login"?"current-password":"new-password"} value={password} onChange={e=>setPassword(e.target.value)} required minLength={12} maxLength={128}/></label><button disabled={busy}>{mode==="login"?"Sign in":"Create account"}</button></form><button className="ghost switch" disabled={busy} onClick={()=>{setError("");setPassword("");setMode(mode==="login"?"register":"login");}}>{mode==="login"?"Create a test account":"Already have an account? Sign in"}</button></section>:<><div className="heading"><div><span className="eyebrow">OPERATIONS / WORKSPACE</span><h1>Your tasks</h1><p>Plan, track and complete work.</p></div><a href="/health/ready" target="_blank" rel="noreferrer">System readiness ↗</a></div><div className="metrics">{(["open","active","done"] as const).map(status=><div className="panel" key={status}><span>{status==="active"?"In progress":status==="done"?"Completed":"Open"}</span><strong>{tasks.filter(t=>t.status===status).length}</strong></div>)}</div><section className="panel"><form className="add" onSubmit={create}><label>New task<input value={title} onChange={e=>setTitle(e.target.value)} placeholder="What needs to be done?" required maxLength={120}/></label><button disabled={busy}>+ Add task</button></form></section><section className="panel"><h2>Task list</h2>{tasks.length===0?<p>No tasks yet.</p>:tasks.map(t=><article key={t.id}><div><strong>{t.title}</strong><small>{new Date(t.created_at).toLocaleString()}</small></div><select aria-label={"Status of "+t.title} value={t.status} disabled={busy} onChange={e=>{const status=e.target.value;void action(async()=>{await api("/api/tasks/"+t.id,"PATCH",{status});await refresh();});}}><option value="open">Open</option><option value="active">In progress</option><option value="done">Done</option></select><button className="ghost" disabled={busy} onClick={()=>void action(async()=>{await api("/api/tasks/"+t.id,"DELETE");await refresh();})}>Delete</button></article>)}</section></>}</main><footer>LOJASNOVA STUDIO · FULL-STACK VALIDATION · V1.0.0</footer></>;
}
createRoot(document.getElementById("root")!).render(<App/>);
