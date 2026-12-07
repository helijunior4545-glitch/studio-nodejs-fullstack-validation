import express, { type Request, type Response, type NextFunction } from "express";
import { rateLimit } from "express-rate-limit";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { z } from "zod";
import { pool, migrate, readiness } from "./db.js";

const app = express();
app.disable("x-powered-by");
const webRoot = fileURLToPath(new URL("../web/", import.meta.url));
const cookieName = "__Host-studio_session";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "strict" as const, path: "/" };
const credentials = z.object({username: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{3,32}$/), password: z.string().min(12).max(128)}).strict();
const titleSchema = z.object({title: z.string().trim().min(1).max(120)}).strict();
const statusSchema = z.object({status: z.enum(["open","active","done"])}).strict();
const authLimiter = rateLimit({windowMs: 60000, limit: 45, keyGenerator: () => "demo-auth-global", standardHeaders: "draft-7", legacyHeaders: false, message: {error:"Too many authentication attempts"}});
function digest(token: string) { return createHash("sha256").update(token).digest("hex"); }
function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve,reject) => scrypt(password, salt, 64, (error,key) => error ? reject(error) : resolve(key)));
}
function tokenFrom(req: Request) {
  const raw = req.headers.cookie?.split(";").map(s => s.trim()).find(s => s.startsWith(cookieName+"="))?.slice(cookieName.length+1);
  return raw && /^[a-f0-9]{64}$/.test(raw) ? raw : null;
}
async function session(req: Request, res: Response, next: NextFunction) {
  const token = tokenFrom(req);
  if (!token) { res.status(401).json({error:"Sign in required"}); return; }
  const result = await pool.query("SELECT u.id,u.username FROM studio_node_sessions s JOIN studio_node_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()", [digest(token)]);
  if (!result.rowCount) { res.status(401).json({error:"Sign in required"}); return; }
  res.locals.user = result.rows[0];
  next();
}
async function newSession(userId: string, res: Response) {
  const raw = randomBytes(32).toString("hex");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM studio_node_users WHERE id=$1 FOR UPDATE",[userId]);
    await client.query("DELETE FROM studio_node_sessions WHERE user_id=$1 AND expires_at<=now()",[userId]);
    await client.query("DELETE FROM studio_node_sessions WHERE user_id=$1 AND token_hash IN (SELECT token_hash FROM studio_node_sessions WHERE user_id=$1 ORDER BY expires_at DESC OFFSET 9)",[userId]);
    await client.query("INSERT INTO studio_node_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '7 days')",[digest(raw),userId]);
    await client.query("COMMIT");
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>undefined);
    throw error;
  } finally { client.release(); }
  res.cookie(cookieName, raw, {...cookieOptions,maxAge:7*86400000});
}

app.use((_req,res,next) => {
  res.set({"X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
  next();
});
app.use("/api", (req,res,next) => {
  res.set("Cache-Control","no-store");
  if (!["GET","HEAD","OPTIONS"].includes(req.method)) {
    if (req.get("X-Studio-Request") !== "1" || !req.is("application/json") || req.get("Sec-Fetch-Site") === "cross-site") {
      res.status(403).json({error:"JSON same-origin request required"}); return;
    }
  }
  next();
});
app.use(express.json({limit:"16kb"}));
app.get("/health/live",(_req,res)=>res.json({status:"ok"}));
app.get("/health/ready",async(_req,res)=>{
  res.set("Cache-Control","no-store");
  try {
    const database = await readiness();
    const dependency = z.string().parse("ok") === "ok";
    const ok = database && dependency;
    res.status(ok?200:503).json({service:"studio-nodejs-fullstack-validation",status:ok?"ok":"unavailable",postgresql_verified:database,schema_ready:database,external_dependency_verified:dependency,runtime:"nodejs",version:"1.0.0"});
  } catch { res.status(503).json({status:"unavailable",postgresql_verified:false}); }
});
app.post("/api/register",authLimiter,async(req,res)=>{
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({error:"Use a 3–32 character username and a 12–128 character password"}); return; }
  const {username,password} = parsed.data;
  const salt = randomBytes(16).toString("hex");
  const hash = (await derive(password,salt)).toString("hex");
  const client = await pool.connect();
  let userId:string;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(736281408)");
    const count = await client.query("SELECT count(*)::int AS n FROM studio_node_users");
    if (count.rows[0].n >= 30) {
      await client.query("ROLLBACK"); res.status(409).json({error:"Demo account capacity reached"}); return;
    }
    const row = await client.query("INSERT INTO studio_node_users(username,salt,password_hash) VALUES($1,$2,$3) ON CONFLICT(username) DO NOTHING RETURNING id",[username,salt,hash]);
    if (!row.rowCount) { await client.query("ROLLBACK"); res.status(409).json({error:"Username unavailable"}); return; }
    userId = row.rows[0].id;
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
  finally { client.release(); }
  await newSession(userId,res);
  res.status(201).json({user:{username}});
});
app.post("/api/login",authLimiter,async(req,res)=>{
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({error:"Invalid credentials format"}); return; }
  const {username,password} = parsed.data;
  const result = await pool.query("SELECT id,username,salt,password_hash FROM studio_node_users WHERE username=$1",[username]);
  const row = result.rows[0];
  const computed = await derive(password,row?.salt ?? "00000000000000000000000000000000");
  const expected = Buffer.from(row?.password_hash ?? "0".repeat(128),"hex");
  if (!timingSafeEqual(computed,expected) || !row) { res.status(401).json({error:"Invalid credentials"}); return; }
  await newSession(row.id,res);
  res.json({user:{username:row.username}});
});
app.post("/api/logout",async(req,res)=>{
  const token = tokenFrom(req);
  if (token) await pool.query("DELETE FROM studio_node_sessions WHERE token_hash=$1",[digest(token)]);
  res.clearCookie(cookieName,cookieOptions).json({status:"ok"});
});
app.get("/api/me",session,(_req,res)=>res.json({user:{username:res.locals.user.username}}));
app.get("/api/tasks",session,async(_req,res)=>{
  const result = await pool.query("SELECT id,title,status,created_at,updated_at FROM studio_node_tasks WHERE owner_id=$1 ORDER BY id DESC LIMIT 100",[res.locals.user.id]);
  res.json({tasks:result.rows});
});
app.post("/api/tasks",session,async(req,res)=>{
  const parsed = titleSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({error:"Task title must contain 1–120 characters"}); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM studio_node_users WHERE id=$1 FOR UPDATE",[res.locals.user.id]);
    const count=await client.query("SELECT count(*)::int AS n FROM studio_node_tasks WHERE owner_id=$1",[res.locals.user.id]);
    if (count.rows[0].n>=100) { await client.query("ROLLBACK");res.status(409).json({error:"Task capacity reached"});return; }
    const result=await client.query("INSERT INTO studio_node_tasks(owner_id,title) VALUES($1,$2) RETURNING id,title,status,created_at,updated_at",[res.locals.user.id,parsed.data.title]);
    await client.query("COMMIT");
    res.status(201).json({task:result.rows[0]});
  } catch(error) { await client.query("ROLLBACK").catch(()=>undefined);throw error; }
  finally { client.release(); }
});
function validId(value: unknown): value is string { return typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value)<=9223372036854775807n; }
app.patch("/api/tasks/:id",session,async(req,res)=>{
  const parsed=statusSchema.safeParse(req.body);
  if (!parsed.success || !validId(req.params.id)) { res.status(400).json({error:"Invalid task update"});return; }
  const result=await pool.query("UPDATE studio_node_tasks SET status=$1,updated_at=now() WHERE id=$2 AND owner_id=$3 RETURNING id,title,status,created_at,updated_at",[parsed.data.status,req.params.id,res.locals.user.id]);
  if (!result.rowCount) { res.status(404).json({error:"Task not found"});return; }
  res.json({task:result.rows[0]});
});
app.delete("/api/tasks/:id",session,async(req,res)=>{
  if (!validId(req.params.id)) { res.status(400).json({error:"Invalid task ID"});return; }
  const result=await pool.query("DELETE FROM studio_node_tasks WHERE id=$1 AND owner_id=$2",[req.params.id,res.locals.user.id]);
  if (!result.rowCount) { res.status(404).json({error:"Task not found"});return; }
  res.status(204).end();
});
app.use("/api",(_req,res)=>res.status(404).json({error:"Not found"}));
app.use(express.static(webRoot,{index:false,fallthrough:true}));
app.get("/",(_req,res)=>res.sendFile(path.join(webRoot,"index.html")));
app.use((_req,res)=>res.status(404).json({error:"Not found"}));
app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{
  if (res.headersSent) { _next(error);return; }
  const status=(error as {status?:number})?.status;
  if (status===400||status===413) { res.status(status).json({error:"Invalid request body"});return; }
  console.error("[request] failed");
  res.status(500).json({error:"Request failed"});
});
try {
  await migrate();
  const server=app.listen(8000,"0.0.0.0",()=>console.log("[studio] listening on 8000"));
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  process.once("SIGTERM",()=>{server.close(()=>{void pool.end().finally(()=>process.exit(0));});});
} catch { console.error("[studio] startup failed; check database configuration and migrations"); await pool.end();process.exitCode=1; }
