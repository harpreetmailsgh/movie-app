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

// Swipe log: what the card's own gesture code sees.
{
  const fs = require('fs'); const f = 'src/components/SwipeDeck.tsx'; let s = fs.readFileSync(f, 'utf8');
  const add = (a, b) => { if (s.split(a).length !== 2) throw new Error('swipe log: ' + a); s = s.replace(a, a + b); };
  add('onPanResponderGrant: () => {', "\n        console.log('[swipe] grant'); moves.n = 0;");
  add('onPanResponderMove: (_, g) => {', '\n        moves.n += 1;');
  add('onPanResponderRelease: (_, g) => {', "\n        console.log('[swipe] release', Math.round(g.dx), Math.round(g.dy), 'moves', moves.n);");
  add('onPanResponderTerminate: () => {', "\n        console.log('[swipe] terminate, moves', moves.n);");
  s = s.replace('export default function SwipeDeck', 'const moves = { n: 0 };\nexport default function SwipeDeck');
  fs.writeFileSync(f, s);
}
