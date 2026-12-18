# Node.js 24 Patterns for `gwh run`

Write longer scripts to `.harness/tmp/analyze.mjs` via `gwh write` and execute with `gwh run "node .harness/tmp/analyze.mjs"`. All examples use Node 24 built-ins only (zero packages).

## JSON Config Diff

```javascript
import fs from 'node:fs';

const a = JSON.parse(fs.readFileSync('config.prod.json', 'utf8'));
const b = JSON.parse(fs.readFileSync('config.staging.json', 'utf8'));

function diff(o1, o2, p = '') {
  const keys = new Set([...Object.keys(o1 ?? {}), ...Object.keys(o2 ?? {})]);
  for (const k of [...keys].sort()) {
    const fp = p ? `${p}.${k}` : k;
    if (!(k in (o1 ?? {}))) console.log(`+ ${fp}: ${JSON.stringify(o2[k])}`);
    else if (!(k in (o2 ?? {}))) console.log(`- ${fp}: ${JSON.stringify(o1[k])}`);
    else if (typeof o1[k] === 'object' && o1[k] && typeof o2[k] === 'object' && o2[k]) diff(o1[k], o2[k], fp);
    else if (JSON.stringify(o1[k]) !== JSON.stringify(o2[k])) console.log(`~ ${fp}: ${JSON.stringify(o1[k])} -> ${JSON.stringify(o2[k])}`);
  }
}

diff(a, b);
```

## Package & Lockfile Health Check

```javascript
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const locks = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].filter((f) => fs.existsSync(f));
console.log(`Package: ${pkg.name}@${pkg.version}`);
console.log(`Deps: ${Object.keys(pkg.dependencies ?? {}).length}, DevDeps: ${Object.keys(pkg.devDependencies ?? {}).length}`);
console.log(`Lockfiles: ${locks.join(', ') || 'NONE'}`);
console.log('Scripts:', Object.keys(pkg.scripts ?? {}).join(', '));
```

## Large Markdown Heading & Breaking-Change Scan

```javascript
import fs from 'node:fs';

const lines = fs.readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
const sections = [];
let cur = null;
for (const line of lines) {
  if (line.startsWith('## ')) {
    if (cur) sections.push(cur);
    cur = { title: line.slice(3).trim(), items: 0, breaking: 0 };
  } else if (cur && line.startsWith('- ')) {
    cur.items++;
    if (/breaking/i.test(line)) cur.breaking++;
  }
}
if (cur) sections.push(cur);
console.log(`Versions: ${sections.length}`);
for (const s of sections.slice(0, 10)) {
  console.log(`  ${s.title}: ${s.items} changes${s.breaking ? ` [${s.breaking} BREAKING]` : ''}`);
}
```
