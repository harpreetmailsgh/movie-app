// Read-only: asks Expo's API what the account has for App Store submissions.
// Prints only counts, statuses, dates and the last 2 characters of key ids.
const T = process.env.EXPO_TOKEN;
const APP = '646085b5-a3c9-4755-8dec-963c6f72223c';
async function q(name, query) {
  const r = await fetch('https://api.expo.dev/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${T}` },
    body: JSON.stringify({ query }),
  });
  const j = await r.json().catch(() => ({}));
  if (j.errors) console.log(name, 'ERRORS', JSON.stringify(j.errors.map(e => e.message)).slice(0, 900));
  return j.data;
}
const tail = s => (s ? '…' + String(s).slice(-2) : '-');
const d1 = await q('submissions', `{ app { byId(appId:"${APP}") { submissions(filter:{platform:IOS}, offset:0, limit:20) { id status createdAt submittedBuild { appBuildVersion appVersion } } } } }`);
const subs = d1?.app?.byId?.submissions || [];
console.log('IOS SUBMISSIONS', subs.length);
for (const s of subs) console.log('-', s.createdAt, s.status, s.submittedBuild?.appVersion, '(' + s.submittedBuild?.appBuildVersion + ')');
const d2 = await q('creds', `{ app { byId(appId:"${APP}") { iosAppCredentials { appleAppIdentifier { bundleIdentifier } appStoreConnectApiKeyForSubmissions { id keyIdentifier name } iosAppBuildCredentialsList { iosDistributionType provisioningProfile { expiration } } } } } }`);
for (const c of d2?.app?.byId?.iosAppCredentials || []) {
  console.log('BUNDLE', c.appleAppIdentifier?.bundleIdentifier, 'SUBMIT KEY', c.appStoreConnectApiKeyForSubmissions ? 'yes ' + tail(c.appStoreConnectApiKeyForSubmissions.keyIdentifier) : 'none');
  for (const b of c.iosAppBuildCredentialsList || []) console.log('  build creds', b.iosDistributionType, 'profile expires', b.provisioningProfile?.expiration);
}
const d3 = await q('acct', `{ account { byName(accountName:"harpreetmailsexpo") { appStoreConnectApiKeysPaginated(first:10) { edges { node { keyIdentifier name createdAt } } } } } }`);
const ks = d3?.account?.byName?.appStoreConnectApiKeysPaginated?.edges || [];
console.log('ACCOUNT ASC KEYS', ks.length);
for (const k of ks) console.log('-', tail(k.node.keyIdentifier), k.node.createdAt);
const d4 = await q('builds', `{ app { byId(appId:"${APP}") { builds(filter:{platform:IOS}, offset:0, limit:15) { id status createdAt distribution buildProfile channel appBuildVersion appVersion } } } }`);
for (const b of d4?.app?.byId?.builds || []) console.log('BUILD', b.createdAt, b.status, b.distribution, b.buildProfile, b.channel, b.appVersion, '(' + b.appBuildVersion + ')');
const d5 = await q('channels', `{ app { byId(appId:"${APP}") { updateChannels(offset:0, limit:20) { name updateBranches(offset:0, limit:5) { name } } } } }`);
for (const c of d5?.app?.byId?.updateChannels || []) console.log('CHANNEL', c.name, '->', (c.updateBranches || []).map(b => b.name).join(','));
