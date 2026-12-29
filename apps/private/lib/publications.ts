import {calendarState} from './public-calendar';
import {normalizePublicSiteUrl} from './public-delivery';
import {env} from 'cloudflare:workers';
const workerEnv=()=>env as unknown as Record<string,unknown>;

// Read the switch and the last attempted version together. A paused site may
// still have a published snapshot. Never send payload, hash or delivery errors.
export async function publicationState(){
 const {enabled,status,version}=await calendarState();
 const settings={enabled:enabled!=='false',url:normalizePublicSiteUrl(workerEnv().PUBLIC_SITE_URL)};
 const publication=version!==null&&Number.isSafeInteger(version)&&version>0&&
  (status==='pending'||status==='published'||status==='retry')?{status,version}:null;
 return {settings,publication};
}
