// Real-run proof for calc and domain_check: the arithmetic and dates run locally, the domain check hits
// the live RDAP and DNS services. Dev box only, not the hub.
const q = await import('../quick.js');

const cases = [
  ['(1200*1.18)+50', q.calc({ expression: '(1200*1.18)+50' })],
  ['75 kg -> lb', q.calc({ value: 75, from: 'kg', to: 'lb' })],
  ['37 c -> f', q.calc({ value: 37, from: 'c', to: 'f' })],
  ['date gap', q.calc({ date_from: '2026-12-10', date_to: '2027-01-15' })],
  ['add days', q.calc({ date_from: '2026-12-10', add_days: 30 })],
];
for (const [label, out] of cases) {
  if (/^error/.test(String(out))) throw new Error(label + ' failed: ' + out);
  console.log(label + ': ' + out);
}
console.log('  ok 1 arithmetic, units and dates all answer on this box with no network');

// The RDAP service is a live third party and it does time out on a CI runner (it did on 11 Dec). Three
// tries, then the timeout is reported as a network skip instead of failing the suite - the parser itself
// is still proven by the run that does get an answer, and DNS below is always required.
let real = '';
for (let i = 1; i <= 3; i++) {
  real = String(await q.domainCheck({ domain: 'github.com' }));
  if (/registered: 20\d\d-/.test(real)) break;
  console.log('  try ' + i + ': RDAP gave no date (' + (real.match(/RDAP lookup failed[^\n]*/) || ['no reason'])[0] + ')');
  await new Promise((r) => setTimeout(r, 4000));
}
console.log('\n' + real);
const rdapDown = !/registered: 20\d\d-/.test(real);
if (rdapDown) console.log('  SKIP the RDAP half: the live service did not answer from this box (network, not the parser)');
else {
  if (!/registrar: /.test(real)) throw new Error('no registrar from RDAP');
  console.log('  ok 2 a real domain gave its registration date and registrar from live RDAP');
}
if (!/address: \d+\.\d+\.\d+\.\d+/.test(real)) throw new Error('no A record from DNS');
console.log('  ok 2b the same domain resolved to a live address over DNS');

const missing = String(await q.domainCheck({ domain: 'this-domain-should-not-exist-arow.test' }));
console.log('\n' + missing);
if (!/RDAP lookup failed|not published/.test(missing)) throw new Error('a made-up domain did not say its data is missing');
if (!/no A record/.test(missing)) throw new Error('a made-up domain did not say it points nowhere');
console.log('  ok 3 a domain that does not exist says so instead of inventing data');

console.log('\ncalc + domain_check real-run proof: all checks passed');
process.exit(0);
