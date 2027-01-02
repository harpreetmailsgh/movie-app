// Runner-only (never in the app): puts the guide music's state on an
// invisible text, and for variant "store" shows the full paywall although
// no Google Play key is in the build.
const fs = require('fs');
let s = fs.readFileSync('tools/guide-test-patch.js', 'utf8');
s = s.slice(0, s.indexOf('// Real free limits in this test build too'));
new Function('require', s)(require);
if (process.argv[2] === 'store') {
  const f = 'src/lib/pro.tsx';
  const t = fs.readFileSync(f, 'utf8');
  const a = "export const PRO_ON_SALE = Platform.OS !== 'android' || RC_KEY.length > 0;";
  if (!t.includes(a)) process.exit(1);
  fs.writeFileSync(f, t.replace(a, 'export const PRO_ON_SALE = true;'));
}
