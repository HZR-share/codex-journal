import assert from 'node:assert/strict';
import {journalLocation,journalSearchParams} from '../lib/journal-location.ts';
const today='2026-11-11',publicPages=['journal','usage'],privatePages=['journal','projects','usage','billing','settings'];
const location=(query,pages=publicPages)=>journalLocation(new URLSearchParams(query),today,pages);
assert.deepEqual(location('page=usage&date=2026-11-10&view=day'),{page:'usage',date:'2026-11-10',view:'day'});
assert.equal(location('page=usage',privatePages).page,'usage');assert.equal(location('page=billing',privatePages).page,'billing');assert.equal(location('page=billing').page,'journal');
assert.deepEqual(location(''),{page:'journal',date:today,view:'month'});
for(const day of ['2026-02-30','2026-11-12','1999-01-01','invalid'])assert.equal(location('date='+day).date,today);
assert.equal(location('date=2024-02-29').date,'2024-02-29');assert.equal(location('view=invalid').view,'month');
assert.equal(journalSearchParams({page:['usage','journal'],date:undefined}).get('page'),'usage');
console.log('PASS: initial page selection, public/private routes, refresh locations, leap days and invalid/future dates');

assert.equal(journalLocation(new URLSearchParams('page=public'),today,privatePages,{public:'settings'}).page,'settings');

assert.equal(location('page=usage&date=2026-11-10&view=day&detail=1').detailDay,'2026-11-10');
for(const query of ['page=journal&detail=1&date=2026-11-10','page=usage&detail=1&date=2026-02-30','page=usage&detail=1&date=2026-11-12','page=usage&date=2026-11-10'])
 assert.equal(location(query).detailDay,undefined);

assert.equal(location('date=2019-01-01').date,'2019-01-01');
