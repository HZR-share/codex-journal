import {sqliteTable,text,integer} from 'drizzle-orm/sqlite-core';
export const publicNotes=sqliteTable('public_notes',{day:text('day').primaryKey(),title:text('title').notNull(),body:text('body').notNull(),tokens:integer('tokens'),version:integer('version').notNull(),deleted:integer('deleted').notNull().default(0)});
export const publicCalendar=sqliteTable('public_calendar',{id:integer('id').primaryKey(),version:integer('version').notNull(),payload:text('payload').notNull()});
export const fxCache=sqliteTable('fx_cache',{id:integer('id').primaryKey(),payload:text('payload').notNull()});
