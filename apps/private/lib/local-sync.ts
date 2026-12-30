import {db,json} from './store';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function keyFor(req:Request,scope:unknown){
 const host=new URL(req.url).hostname;
 if(!['localhost','127.0.0.1','[::1]'].includes(host)||typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope))
  throw Error('本机同步请求无效');
 return 'local_sync_v1:'+scope;
}

// Local databases may also be written by older clients and other devices.
// Only an actual update/deletion can invalidate an existing event. Keep
// inserts and idempotent replays cheap. The current writer republishes its
// own position in the same transaction. No migration needed on remote sites.
function invalidateOn(operation:'UPDATE'|'DELETE'){
 return db().prepare(`CREATE TRIGGER IF NOT EXISTS local_sync_v1_${operation}
  AFTER ${operation} ON events BEGIN
   DELETE FROM settings WHERE key GLOB 'local_sync_v1:*';
  END`);
}

function savePosition(key:string,value:string){
 return db().prepare(`INSERT INTO settings(key,value) VALUES(?,?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<>excluded.value`).bind(key,value);
}

// One opaque receipt per local collector. An in-progress database snapshot
// must never look like a completed upload, even if restored to the same port.
export async function beginLocalSync(req:Request,scope:unknown,previous:unknown,idle:unknown){
 const key=keyFor(req,scope);
 if((previous!==null&&(typeof previous!=='string'||!uuid.test(previous)))||typeof idle!=='boolean')
  throw Error('本机同步请求无效');
 const matches=db().prepare(`SELECT 1 ok FROM settings WHERE key=? AND value=?
  AND EXISTS(SELECT 1 FROM events)`).bind(key,JSON.stringify(previous));
 if(idle&&previous&&await matches.first())
  return json({localSyncVersion:1,resume:true,session:previous});
 const session=crypto.randomUUID();
 const [before]=await db().batch([
  matches,
  invalidateOn('UPDATE'),invalidateOn('DELETE'),
  savePosition(key,JSON.stringify('pending:'+session+':0'))
 ]);
 return json({localSyncVersion:1,resume:!!previous&&before.results.length===1,session});
}

// Keep the batch position in the same transaction as the corresponding events.
// A backup restored to an earlier batch must not accept a later batch or final.
// The next position also accepts a retry of the immediately preceding request.
type LocalIdentity={scope:unknown;session:unknown;batch:unknown};
export async function localBatch(req:Request,identity:LocalIdentity,seal:boolean,advance:boolean){
 const key=keyFor(req,identity?.scope);
 const {session,batch}=identity;
 if(typeof session!=='string'||!uuid.test(session)||typeof batch!=='number'||
    !Number.isSafeInteger(batch)||batch<0||batch>=Number.MAX_SAFE_INTEGER)
  throw Error('本机同步请求无效');
 const pending=(n:number)=>JSON.stringify('pending:'+session+':'+n);
 const expected=pending(batch);
 const next=seal?JSON.stringify(session):pending(advance?batch+1:batch);
 const condition=`SELECT 1 ok FROM settings WHERE key=? AND (value=? OR
  (value=? AND EXISTS(SELECT 1 FROM events)))`;
 const args=[key,expected,next];
 if(!await db().prepare(condition).bind(...args).first())return null;
 const guard=db().prepare(`INSERT INTO settings(key,value)
  SELECT 'local_sync_mismatch',NULL WHERE NOT EXISTS(${condition})`).bind(...args);
 return {ack:{session,batch},guard,position:savePosition(key,next)};
}
