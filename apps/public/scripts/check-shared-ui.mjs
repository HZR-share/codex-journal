import fs from 'node:fs';
import crypto from 'node:crypto';
const manifest=JSON.parse(fs.readFileSync(new URL('../.openai/shared-ui.json',import.meta.url),'utf8'));
for(const [name,expected] of Object.entries(manifest.files)){
 const actual=crypto.createHash('sha256').update(fs.readFileSync(new URL('../'+name,import.meta.url))).digest('hex');
 if(actual!==expected)throw Error(`共有界面文件 ${name} 尚未同步。请在个人站运行 python3 scripts/sync_shared_ui.py，再一起验证和发布两站。`);
}
console.log('Shared journal UI: synchronized');
