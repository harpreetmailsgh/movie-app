// Runner-only patch for the Pro screenshot run (never in the app):
// lets the Maestro flow switch the plan the screens show with a deep link,
// e.g. movierecommender://settings?fakeplan=pro or &fakepaywall=scan_limit,
// because the Pro server parts and the store products don't exist yet.
const fs = require('fs');
const f = 'src/lib/pro.tsx';
let s = fs.readFileSync(f, 'utf8');
const imp = "import { Platform } from 'react-native';";
if (!s.includes(imp)) process.exit(1);
s = s.replace(imp, "import { Linking, Platform } from 'react-native';");
const anchor = '  // ---- purchases';
if (!s.includes(anchor)) process.exit(2);
s = s.replace(anchor, `  useEffect(() => {
    const handle = (url: string | null) => {
      if (!url) return;
      const fp = /fakeplan=(\\w+)/.exec(url)?.[1];
      if (fp) {
        const pro = fp === 'pro' || fp === 'grant';
        setPlan((p) => ({
          ...p,
          plan: pro ? 'pro' : 'free',
          proSource: fp === 'pro' ? 'purchase' : fp === 'grant' ? 'grant' : null,
          proProduct: fp === 'pro' ? 'smm_pro_monthly_early' : null,
          proExpiresAt: fp === 'grant' ? '2027-03-28T12:00:00Z' : null,
          scansUsed: fp === 'low' ? 5 : fp === 'limit' ? 7 : fp === 'free' ? 2 : 3,
          scansLimit: pro ? 30 : 7,
          watchlistMax: pro ? null : 25,
        }));
      }
      const pw = /fakepaywall=(\\w+)/.exec(url)?.[1];
      if (pw) setTimeout(() => openPaywall({ reason: pw as PaywallReason, notAdded: 3 }), 800);
    };
    const sub = Linking.addEventListener('url', ({ url }) => handle(url));
    return () => sub.remove();
  }, [openPaywall]);

  // ---- purchases`);
fs.writeFileSync(f, s);
console.log('patched');
