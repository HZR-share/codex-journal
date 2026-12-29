import {validUsageFilters,type UsageFilters} from './usage-cache';

export const usageSources = ['all', 'codex', 'antigravity'] as const;
export type UsageSource = typeof usageSources[number];

const labels: Record<UsageSource, string> = {
 all: '全部来源',
 codex: 'Codex',
 antigravity: 'Antigravity',
};

export function isUsageSource(value: unknown): value is UsageSource {
 return usageSources.some(source => source === value);
}

export function usageSourceLabel(value: string) {
 return isUsageSource(value) ? labels[value] : value;
}

export function previousScope(query:string,projects:{id:string;name:string}[]) {
 const q=new URLSearchParams(query), project=q.get('project');
 const from=q.get('from'),to=q.get('to');
 return [
  from||to?(from||'最早')+' 至 '+(to||'今天'):'全部时间',
  usageSourceLabel(q.get('source')||'all'),
  project ? projects.find(p=>p.id===project)?.name || '已选项目' : '',
  q.get('model'), Number(q.get('offset'))>0?'第 '+(Number(q.get('offset'))/30+1)+' 页':'',
 ].filter(Boolean).join(' · ');
}

export function usageSource(value: string | null): UsageSource {
 const source = value || 'all';
 if (!isUsageSource(source)) throw Error('用量来源无效');
 return source;
}

export function sourceCondition(q: URLSearchParams, where: string[], args: string[]) {
 const source = usageSource(q.get('source'));
 if (source !== 'all') {
  where.push('e.source=?');
  args.push(source);
 }
 return source;
}

export function validPrivateUsageFilters(value: unknown): value is UsageFilters {
 const filter = value as Partial<UsageFilters> | null;
 return !!filter && isUsageSource(filter.source) && validUsageFilters({...filter,source:'all'});
}
