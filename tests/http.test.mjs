import assert from "node:assert/strict";
import {test} from "node:test";
import {randomBytes} from "node:crypto";
import {writeFile,readFile} from "node:fs/promises";

const base=process.env.TEST_URL||"http://127.0.0.1:8000";
const evidence=process.env.TEST_EVIDENCE||"/tmp/studio-node-evidence.json";
async function req(path,{method="GET",body,cookie,header=true,extra={}}={}){
 const headers={...extra};
 if(cookie)headers.Cookie=cookie;
 if(method!=="GET"){headers["Content-Type"]="application/json";if(header)headers["X-Studio-Request"]="1";}
 const response=await fetch(base+path,{method,headers,body:method==="GET"?undefined:JSON.stringify(body??{})});
 const data=response.status===204?null:response.headers.get("content-type")?.includes("json")?await response.json():await response.text();
 return {status:response.status,data,cookie:response.headers.get("set-cookie"),headers:response.headers};
}
test("readiness, authentication, isolation and persistence",async()=>{
 const ready=await req("/health/ready");
 assert.equal(ready.status,200);
 for(const key of ["postgresql_verified","schema_ready","external_dependency_verified"])assert.equal(ready.data[key],true);
 const page=await req("/");
 assert.equal(page.status,200);
 const asset=page.data.match(/src="([^"]+\.js)"/)?.[1];
 assert.ok(asset);assert.equal((await req(asset)).status,200);
 if(process.env.TEST_PHASE==="restart"){
  const prior=JSON.parse(await readFile(evidence,"utf8"));
  const list=await req("/api/tasks",{cookie:prior.cookie});
  assert.equal(list.status,200);
  assert.ok(list.data.tasks.some(t=>t.id===prior.task&&t.status==="done"));
  assert.equal((await req("/api/logout",{method:"POST",cookie:prior.cookie})).status,200);
  assert.equal((await req("/api/me",{cookie:prior.cookie})).status,401);
  return;
 }
 assert.equal((await req("/api/tasks")).status,401);
 const suffix=randomBytes(5).toString("hex");
 const account={username:"alice_"+suffix,password:"Disposable-only-123!"};
 const other={username:"bob_"+suffix,password:"Disposable-only-456!"};
 assert.equal((await req("/api/register",{method:"POST",body:account,header:false})).status,403);
 const registered=await req("/api/register",{method:"POST",body:account});
 assert.equal(registered.status,201);
 assert.match(registered.cookie,/HttpOnly/i);assert.match(registered.cookie,/Secure/i);assert.match(registered.cookie,/SameSite=Strict/i);
 assert.equal((await req("/api/register",{method:"POST",body:account})).status,409);
 assert.equal((await req("/api/login",{method:"POST",body:{...account,password:"Incorrect-password!"}})).status,401);
 const logged=await req("/api/login",{method:"POST",body:account});
 assert.equal(logged.status,200);
 const cookie=logged.cookie.split(";")[0];
 const second=await req("/api/register",{method:"POST",body:other});
 assert.equal(second.status,201);
 const cookie2=second.cookie.split(";")[0];
 assert.equal((await req("/api/tasks",{method:"POST",cookie,body:{title:""}})).status,400);
 const created=await req("/api/tasks",{method:"POST",cookie,body:{title:"São Paulo"}});assert.equal(created.status,201);
 const id=created.data.task.id;
 assert.equal((await req("/api/tasks",{cookie:cookie2})).data.tasks.length,0);
 assert.equal((await req("/api/tasks/"+id,{method:"PATCH",cookie:cookie2,body:{status:"done"}})).status,404);
 assert.equal((await req("/api/tasks/"+id,{method:"DELETE",cookie:cookie2})).status,404);
 assert.equal((await req("/api/tasks/"+id,{method:"PATCH",cookie,body:{status:"invalid"}})).status,400);
 assert.equal((await req("/api/tasks/"+id,{method:"PATCH",cookie,body:{status:"done"},extra:{"Sec-Fetch-Site":"cross-site"}})).status,403);
 assert.equal((await req("/api/tasks/"+id,{method:"PATCH",cookie,body:{status:"done"}})).data.task.status,"done");
 const temporary=await req("/api/tasks",{method:"POST",cookie,body:{title:"Delete me"}});
 assert.equal((await req("/api/tasks/"+temporary.data.task.id,{method:"DELETE",cookie})).status,204);
 assert.equal((await req("/api/tasks",{cookie})).data.tasks.length,1);
 await writeFile(evidence,JSON.stringify({cookie,task:id}),{mode:0o600});
});
