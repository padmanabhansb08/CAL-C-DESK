// Runs every check script and prints one line per script. Exit code 1 if any check fails.
//   node tools/run-checks.cjs                 logic + Python checks (fast, no browser)
//   node tools/run-checks.cjs --browser       also runs the checks that drive a real browser
//   (CHECK_BROWSER=1 works too; the flag form runs the same in Windows, macOS and Linux shells)
// Checks that need an optional dependency (rapidocr, playwright...) report SKIP instead of failing.
const {spawnSync}=require('node:child_process'),path=require('node:path');
const python=process.env.PYTHON||(process.platform==='win32'?'python':'python3');
const logic=['check-zip','check-comfort','check-graphs','check-overall','check-scoring','check-scoring-fuzz','check-workspace','check-tournament','check-set-membership','check-ocr-batch','check-ocr-scan','check-ram-ocr'];
const browser=['check-comfort-forms','check-scan-progress','check-comfort-browser','check-ocr-learning','check-brand-render','check-audit-fixes','check-host-stages','check-frontend-recovery','check-profile-page'];
const pythonChecks=['check-public-pricing','check-default-rosters','check-match-deletion','check-tournament-locks','check-security-policy','check-validation','check-ops','check-postgres','check-ocr-reasoning','check-ocr-tuning','check-ocr-accuracy','check-lobby','check-wheel','check-backup','check-static','check-setup-token','check-accounts'];
const jobs=[...logic.map(n=>[n,'node',[path.join(__dirname,n+'.cjs')]]),...pythonChecks.map(n=>[n,python,[path.join(__dirname,n+'.py')]])];
if(process.env.CHECK_BROWSER||process.argv.includes('--browser'))jobs.push(...browser.map(n=>[n,'node',[path.join(__dirname,n+'.cjs')]]));
// The checks bring their own settings; your .env (payment keys, sign-in) must not reach them.
process.env.FFK_NO_ENV_FILE='1';
let failed=0,passed=0,skippedCount=0;
for(const [name,cmd,args] of jobs){
  const r=spawnSync(cmd,args,{encoding:'utf8',timeout:600000,cwd:path.resolve(__dirname,'..')});
  const out=(r.stdout||'')+(r.stderr||''),last=out.trim().split('\n').filter(l=>!/^127\.0\.0\.1 /.test(l)).pop()||'';
  const skipped=r.status===0&&/^SKIP/.test(last);
  console.log((r.status===0?(skipped?'SKIP':'PASS'):'FAIL')+'  '+name+(r.status===0?'':'\n'+out.split('\n').slice(-12).join('\n')));
  if(r.status!==0)failed++;
  else if(skipped)skippedCount++;
  else passed++;
}
console.log(`\n${passed} passed, ${skippedCount} skipped, ${failed} failed`);process.exit(failed?1:0);
