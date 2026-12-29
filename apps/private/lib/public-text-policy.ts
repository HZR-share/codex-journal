function normalized(value:string){
 return value.normalize('NFKC').replace(/\p{Cf}/gu,'');
}
export function comparableText(value:string){
 return normalized(value).toLowerCase().replace(/\s+/gu,'');
}

// A conservative screen for free text; a preview remains necessary for context-specific secrets.
export function publicTextError(title:string,body:string,forbidden:string[]=[]){
 if(title.length>100||body.length>6000||!normalized(title).trim()||!normalized(body).trim())return '标题或正文长度无效';
 const text=normalized(title+'\n'+body);
 if(/https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[A-Z]:[\\/]|\/(?:Users|home|Volumes|private|etc|var|tmp)\/)|(?:sk-|ghp_|github_pat_|Bearer\s)[\w-]+|appgprj_|\b\d{11}\b/i.test(text))return '包含链接、路径、身份信息或凭据特征';
 if(/\b(?:gpt[-\s]?\d[\w.-]*|o[134](?:-\w+)?|claude[-\s][\w.-]+|gemini[-\s][\w.-]+|deepseek[-\s][\w.-]+)\b/i.test(text))return '包含具体模型名称';
 if(/\b(?:MacBook[\w -]*|Mac[- ]?mini|iMac|DESKTOP-[\w-]+|LAPTOP-[\w-]+)\b/i.test(text))return '包含具体设备名称';
 if(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{24,}\b|\b(?:thread[-_:]|device[-_:]|session[-_:])\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[0-9a-f]{2}:){5}[0-9a-f]{2}\b/i.test(text))return '包含设备、网络地址或记录标识符';
 if(forbidden.length){
  const comparable=comparableText(text);
  for(const s of forbidden){
   if(typeof s!=='string'||s.trim().length<3)continue;
   const term=comparableText(s);
   if(term&&comparable.includes(term))return '包含私人名称、模型、设备或记录信息';
  }
 }
 return '';
}
