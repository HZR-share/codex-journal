// Record only the visitor files consumed by the independent static build.
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const files = [
  "app/globals.css",
  "app/journal-client.tsx",
  "app/public-token-overview.tsx",
  "app/public.css",
  "components/journal-charts.tsx",
  "components/journal-controls.tsx",
  "components/journal-date-picker.tsx",
  "components/journal-shared.tsx",
  "components/ui/alert.tsx",
  "components/ui/button.tsx",
  "components/ui/calendar.tsx",
  "components/ui/card.tsx",
  "components/ui/checkbox.tsx",
  "components/ui/popover.tsx",
  "components/ui/select.tsx",
  "components/ui/tabs.tsx",
  "components/ui/tooltip.tsx",
  "hooks/use-journal-refresh.ts",
  "lib/calendar-schema.ts",
  "lib/calendar.ts",
  "lib/journal-location.ts",
  "lib/journal-request.ts",
  "lib/live-fx.ts",
  "lib/public-model.ts",
  "lib/tab-cache.ts",
  "lib/usage-cache.ts",
  "lib/utils.ts",
  "public/favicon.svg"
];
const sources = Object.fromEntries(files.map(file => [file,readFileSync(file,'utf8').replace(/\r\n/g,'\n')]));
const body = JSON.stringify(sources);
const version = createHash('sha256').update(body).digest('hex');
writeFileSync('dist/client/pages-version.json', JSON.stringify({version})+'\n');
