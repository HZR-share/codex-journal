// Private metadata: never import this module into the public Site.
export const NAMING_VERSION=2;
export type ProjectName={name:string;origin:'auto'|'alias'|'ai';quality:number};
const products:Record<string,string>={'codex-journal':'Codex 手账','codex手帐':'Codex 手账','codex手账':'Codex 手账','codex 手账':'Codex 手账'};
const sites:Record<string,string>={};
export function readableName(value:string){
 const text=value.trim();
 if(!text||text.length>60||/[\r\n]|https?:|sites-project:|plugin:|appgprj_|[/\\]|^@|^\[|^(?:请|帮我|查看|删除|检查|根据|把|在我)/i.test(text))return '';
 if(/^(?:users-|home-|[a-z]:|\d{4}-\d{2}|new-chat|referenced-chatgpt|github-plugin-|[a-f\d]{8,}$)/i.test(text))return '';
 return text;
}
function named(value:string,origin:'auto'|'alias'='auto'):ProjectName|null{
 const clean=readableName(value);return clean?{name:origin==='alias'?clean:products[clean.toLowerCase()]||clean,origin,quality:origin==='alias'?100:products[clean.toLowerCase()]?90:80}:null;
}
export function projectName(label:string,key:string,sourceName='',alias=false):ProjectName{
 const supplied=named(sourceName,alias?'alias':'auto');
 if(alias&&supplied)return supplied;
 const site=key.match(/^site:(appgprj_[a-z0-9]+)$/i)?.[1];
 if(site&&sites[site])return {name:sites[site],origin:'auto',quality:90};
 if(supplied)return supplied;
 if(key==='daily')return {name:'日常探索',origin:'auto',quality:10};
 // Flattened legacy slugs cannot distinguish hyphens in owners/repos.
 const repo=label.match(/^https?:\/\/github\.com\/[^/]+\/([^/#?]+)(?:[/?#]|$)/i)?.[1]?.replace(/\.git$/i,'');
 if(repo){const result=named(repo);if(result)return result;}
 if(/^https?-github-com-|^github-plugin-|^@github$/i.test(label))return {name:'GitHub 仓库连接',origin:'auto',quality:10};
 if(/^https?:|^https?-/i.test(label))return {name:'网页探索',origin:'auto',quality:10};
 const clean=named(label);if(clean)return {...clean,quality:products[label.trim().toLowerCase()]?90:60};
 return {name:site?'网站项目':key.startsWith('repo:')?'代码仓库管理':'本地项目整理',origin:'auto',quality:10};
}
// Optional reviewed project overrides (populate locally if migrating legacy names).
export const reviewedNames:Record<string,{previous:string;name:string}>={};
