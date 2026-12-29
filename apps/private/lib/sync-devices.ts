import type {Device} from './journal';
import {db} from './store';

const antigravityPrefix = 'antigravity:';

export async function syncDevices(): Promise<Device[]> {
 return pairDevices((await deviceQuery().all<Device>()).results);
}
export const deviceQuery=()=>db().prepare('SELECT * FROM devices');
export async function pairDevices(results:Device[]):Promise<Device[]> {
 const codex = results.filter(row => !row.id.startsWith(antigravityPrefix));
 const antigravity = new Map(results.filter(row => row.id.startsWith(antigravityPrefix)).map(row => [row.id,row]));
 const rows = (await Promise.all(codex.map(async device => {
  const codexRow = {...device, client:'Codex'};
  if (!antigravity.size) return [codexRow];
  // The sync client hashes the JSON-encoded Codex device ID for Antigravity.
  const bytes = new TextEncoder().encode(JSON.stringify(device.id));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const id = antigravityPrefix + Array.from(hash, byte => byte.toString(16).padStart(2,'0')).join('');
  const antigravityRow = antigravity.get(id);
  return antigravityRow
   ? [codexRow,{...antigravityRow, client:'Antigravity', hostName:device.name}]
   : [codexRow];
 }))).flat();
 const linked = new Set(rows.map(row => row.id));
 const other = results.filter(row => !linked.has(row.id)).map(row => row.id.startsWith(antigravityPrefix)
  ? {...row,client:'Antigravity',hostName:'设备待识别'}
  : row);
 return [...rows,...other];
}
