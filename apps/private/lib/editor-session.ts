export type EditorDraft = {title:string;body:string;baseVersion:number;session:number};
export function createEditorDraft(note:{title?:string;body?:string;version?:number}|undefined,session:number):EditorDraft {
    return {title:note?.title||'',body:note?.body||'',baseVersion:note?.version||0,session};
}
export function canFinishEditor(target:{date:string;session:number},current:{date:string;session:number},draft:EditorDraft|undefined,submitted?:{title:unknown;body:unknown}) {
    return target.date===current.date && target.session===current.session && (!submitted || draft?.title===submitted.title && draft?.body===submitted.body);
}

const draftPrefix='codex-journal:private-draft:v1:';
export function readEditorDraft(day:string):EditorDraft|null {
    try {
        const value=JSON.parse(sessionStorage.getItem(draftPrefix+day) || 'null');
        if(value && typeof value.title==='string' && typeof value.body==='string' &&
            Number.isSafeInteger(value.baseVersion) && value.baseVersion>=0 &&
            Number.isSafeInteger(value.session))return value;
    } catch { /* In-memory editing still works when storage is unavailable. */ }
    return null;
}
export function persistEditorDraft(day:string,draft:EditorDraft|null):boolean {
    const key=draftPrefix+day;
    try {
        if(draft)sessionStorage.setItem(key,JSON.stringify(draft));
        else sessionStorage.removeItem(key);
        return true;
    } catch {
        if(!draft){
            // A blocked remove must not revive the old text after a reload.
            try { sessionStorage.setItem(key,'null'); return true; } catch { /* storage disabled */ }
        }
        return false;
    }
}
