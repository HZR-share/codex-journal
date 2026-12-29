import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
const {values:v}=parseArgs({options:{
 timezone:{type:'string',default:'Asia/Hong_Kong'},
 language:{type:'string',default:'zh-CN'},
 currency:{type:'string',default:'CNY'},
 rate:{type:'string',default:'1'}
}});
const timeZone=new Intl.DateTimeFormat('en',{timeZone:v.timezone}).resolvedOptions().timeZone;
if(!['zh-CN','en-US'].includes(v.language)||!/^([A-Z]{3})$/.test(v.currency))throw Error('Invalid language or currency code');
if(!/^\d{1,6}(\.\d{1,6})?$/.test(v.rate)||Number(v.rate)<=0)throw Error('Use a positive exchange rate with at most six decimals');
if(!['USD','CNY'].includes(v.currency)&&!process.argv.some(s=>s==='--rate'||s.startsWith('--rate=')))throw Error('Provide --rate as display units per USD');
const settings={timeZone,language:v.language,currency:v.currency,unitsPerUsd:v.currency==='USD'?'1':v.rate};
const file='apps/private/lib/preferences.ts';
let source=readFileSync(file,'utf8');
for(const [k,val] of Object.entries(settings))source=source.replace(new RegExp('const '+k+':string = .*;'),"const "+k+":string = '"+val+"';");
writeFileSync(file,source);
const script='sync-tool/sync.py';
writeFileSync(script,readFileSync(script,'utf8').replace(/^JOURNAL_ZONE = .*$/m,'JOURNAL_ZONE = '+JSON.stringify(timeZone)));
execFileSync('python',['apps/private/scripts/sync_shared_ui.py','--target','apps/public'],{stdio:'inherit'});
console.log(settings);
