const antigravityPresets = ['minimal', 'medium', 'xhigh', 'high', 'low', 'max'];
const antigravitySuffixes = [...antigravityPresets.map(preset => '-tiered-' + preset), ...antigravityPresets.map(preset => '-' + preset), '-tiered'];

export function antigravityBaseModel(model: string) {
 const suffix = antigravitySuffixes.find(value => model.length > value.length && model.endsWith(value));
 return suffix ? model.slice(0,-suffix.length) : model;
}

export function reportModelName(source:string,model:string){
 return source==='antigravity'?antigravityBaseModel(model):model;
}

export type ModelOption={source:string;model:string};
// Walk the (source,model,day) index once per distinct pair. Two explicit
// seeks let SQLite skip *all* days for a model, even without ANALYZE stats.
export const modelOptionsQuery=(database:D1Database)=>database.prepare(`
 WITH RECURSIVE pairs(source,model) AS (
  SELECT * FROM (SELECT source,model FROM events ORDER BY source,model LIMIT 1)
  UNION ALL
  SELECT e.source,e.model FROM pairs p JOIN events e ON e.rowid=coalesce(
   (SELECT rowid FROM events WHERE source=p.source AND model>p.model ORDER BY model LIMIT 1),
   (SELECT rowid FROM events WHERE source>p.source ORDER BY source,model LIMIT 1)
  )
 ) SELECT source,model FROM pairs WHERE model<>''`);
export function displayModels(rows:ModelOption[]){
 return [...new Set(rows.map(row=>reportModelName(row.source,row.model)))].sort();
}
export function reportModelOptions(results:ModelOption[]){
 return {
  availableModels:displayModels(results),
  availablePriceModels:[...new Set(results.map(row=>row.model))].sort(),
 };
}

// Reports group client presets under one model. Pricing still uses the original event identifier.
export const reportModel = `CASE WHEN e.source='antigravity' THEN CASE
 ${antigravitySuffixes.map(suffix => `WHEN substr(e.model,-${suffix.length})='${suffix}' AND length(e.model)>${suffix.length}
  THEN substr(e.model,1,length(e.model)-${suffix.length})`).join('\n ')}
 ELSE e.model END ELSE e.model END`;

export function reportModelCondition(model: string | null, where: string[], args: string[]) {
 if (!model) return;
 const variants=antigravitySuffixes.map(suffix=>model+suffix).filter(value=>antigravityBaseModel(value)===model);
 // A preset may also be a literal model name in a different client.
 const exact=antigravityBaseModel(model)===model?'e.model=?':"(e.model=? AND e.source<>'antigravity')";
 if(variants.length){
  where.push(`(${exact} OR (e.source='antigravity' AND e.model IN (${variants.map(()=>'?').join(',')})))`);
  args.push(model,...variants);
 }else{
  where.push(exact);
  args.push(model);
 }
}
