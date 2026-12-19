// The Account page in a real browser, against a stand-in server: tabs, plans, choosing a plan, usage, security, deletion.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {dep,launchOptions}=require('./deps.cjs');
const {chromium}=dep('playwright');
const root=path.resolve(__dirname,'../public');
const PLANS=[
  {id:'free',name:'Free',tagline:'Run your first tournaments',price:{'15d':0,'30d':0,year:0},limits:{matchesPerMonth:12,templates:1},features:['12 matches a month']},
  {id:'pro',name:'Pro',tagline:'Every week',highlight:true,price:{'15d':500,'30d':700,year:4745},limits:{matchesPerMonth:null,templates:null},features:['Unlimited matches']}];
let info,calls;
const fresh=()=>{info={email:'asha@example.com',name:'',subscription:{plan:'free',status:'early_access',interval:null,currentPeriodEnd:null,cancelAtPeriodEnd:false},plans:PLANS,currency:'INR',usage:{matchesThisMonth:10,matchesTotal:14,teams:24,month:'2026-12',enforced:false},billingReady:false,interest:null};calls=[];};
const server=http.createServer((req,res)=>{
  const target=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html'));
  if(!target.startsWith(root+path.sep)){res.writeHead(403);return res.end();}
  fs.readFile(target,(e,data)=>{if(e){res.writeHead(404);return res.end();}res.setHeader('Content-Type',target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':'text/html');res.end(data);});
});
(async()=>{
  fresh();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch(launchOptions());
  try{
    const page=await browser.newPage({viewport:{width:1366,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://**',route=>route.fulfill({status:200,body:''}));
    await page.route('**/api/**',async route=>{
      const p=new URL(route.request().url()).pathname,body=route.request().postDataJSON?.()||{};calls.push([p,body]);
      if(p==='/api/session')return route.fulfill({json:{authenticated:true,accounts:true,brand:'general',email:info.email,accountId:'00000000-0000-4000-8000-000000000001',persistentStorage:true}});
      if(p==='/api/state')return route.fulfill({json:{teams:[],matches:[]}});
      if(p==='/api/ocr/status')return route.fulfill({json:{available:false}});
      if(p==='/api/account')return route.fulfill({json:info});
      if(p==='/api/account/profile'){info.name=body.name;return route.fulfill({json:{ok:true,name:body.name}});}
      if(p==='/api/account/subscribe')return route.fulfill({json:{interest:true,message:'Saved.'}});
      if(p==='/api/account/reset')return route.fulfill({json:{ok:true,message:'If that email has an account, a reset link is on its way.'}});
      if(p==='/api/account/signout-all')return route.fulfill({json:{ok:true}});
      if(p==='/api/account/upi')return route.fulfill({json:{amount:700,upiId:'warwdesk@testbank',name:'War Desk',link:'upi://pay?pa=warwdesk%40testbank&am=700.00',qr:'<svg viewBox="0 0 3 3"><path d="M0 0h1v1h-1z"/></svg>'}});
      if(p==='/api/account/pay'){const pay={id:'p1',plan:body.plan,interval:body.interval,amount:700,ref:body.ref.replace(/\s/g,'').toUpperCase(),at:1798000000,status:'pending'};info.payments=[...(info.payments||[]),pay];return route.fulfill({json:{ok:true,payment:pay,message:'Thank you. We will check the payment.'}});}
      if(p==='/api/admin/payments')return route.fulfill({json:{pending:info.payments.filter(x=>x.status==='pending').map(x=>({...x,owner:'o1',email:'asha@example.com',duplicate:false})),recent:[]}});
      if(p==='/api/admin/payments/decide'){info.payments=info.payments.map(x=>x.id===body.id?{...x,status:body.action==='approve'?'approved':'rejected'}:x);return route.fulfill({json:{ok:true}});}
      return route.fulfill({status:404,json:{error:'Unsupported test route'}});
    });
    await page.goto(base);await page.locator('.account-chip').waitFor();
    assert.match(await page.locator('.account-chip').textContent(),/asha@example\.com/,'The sidebar shows who is signed in');
    await page.locator('.account-chip').click();await page.locator('.account-page').waitFor();
    assert.equal(await page.locator('.account-tabs button').count(),5,'Profile, plan, usage, security, data');
    assert.equal(await page.locator('.account-chip small').textContent(),'Free plan','The chip learns the plan');
    assert.equal(await page.locator('.plan-pill').first().textContent(),'Free');

    // Profile: a display name is saved and shown.
    await page.locator('#acct-name').fill('Asha K');await page.getByRole('button',{name:'Save',exact:true}).click();
    await page.locator('.account-who h1').filter({hasText:'Asha K'}).waitFor();
    assert.deepEqual(calls.filter(c=>c[0]==='/api/account/profile').at(-1)[1],{name:'Asha K'});

    // Plans: three cards, the current one marked, prices follow the period, and choosing saves the choice (nothing is bought).
    await page.getByRole('button',{name:'Plan & billing'}).click();
    assert.equal(await page.locator('.plan-card').count(),2,'Free and Pro');
    assert.equal(await page.locator('.segmented button').count(),3,'15 days, 30 days, 1 year');
    assert.equal(await page.locator('.plan-card.is-current h3').textContent(),'Free');
    assert.match(await page.locator('.status-pill').textContent(),/Early access/);
    assert.match(await page.locator('.plan-card.is-featured .plan-price').textContent(),/700\s*\/30 days/,'30 days is the default view');
    await page.getByRole('button',{name:/^1 year/}).click();
    assert.match(await page.locator('.plan-card.is-featured .plan-price').textContent(),/4,745\s*\/year/);
    await page.getByRole('button',{name:/^15 days/}).click();
    assert.match(await page.locator('.plan-card.is-featured .plan-price').textContent(),/500\s*\/15 days/);
    assert.equal(await page.getByRole('button',{name:'Manage billing'}).isDisabled(),true,'No billing portal before payments exist');
    await page.getByRole('button',{name:'Choose Pro'}).click();
    assert.match(await page.locator('.action-confirmation').textContent(),/Nothing is charged/);
    await page.locator('.action-confirmation').getByRole('button',{name:'Save my choice'}).click();
    await page.locator('.account-notice').waitFor();
    assert.deepEqual(calls.filter(c=>c[0]==='/api/account/subscribe').at(-1)[1],{plan:'pro',interval:'15d'});
    assert.match(await page.locator('.account-notice').textContent(),/You chose Pro \(for 15 days\)/);

    // Usage: a meter against the plan's limit, and an honest note that limits are not applied yet.
    await page.getByRole('button',{name:'Usage'}).click();
    assert.match(await page.locator('.usage-line').first().textContent(),/10 of 12/);
    assert.equal(await page.locator('.usage-bar').getAttribute('aria-valuenow'),'10');
    assert.match(await page.locator('.account-notice').textContent(),/not applied yet/);

    // Security and data: the reset link, and deleting the account is on this page and asks for the email.
    await page.getByRole('button',{name:'Security'}).click();
    await page.getByRole('button',{name:'Email me a reset link'}).click();
    await page.getByText('a reset link is on its way').waitFor();
    assert.equal(calls.filter(c=>c[0]==='/api/account/reset').at(-1)[1].email,'asha@example.com');
    await page.getByRole('button',{name:'Data & privacy'}).click();
    assert.equal(await page.locator('#delete-account').count(),1,'Deleting the account lives under Data & privacy');
    assert.equal(await page.locator('.account-legal a').count(),2,'Privacy and terms are one tap away');

    // A paid account: its own status line, the right card marked, and an unlimited meter without a bar.
    info.subscription={plan:'pro',status:'active',interval:'year',currentPeriodEnd:1798761600,cancelAtPeriodEnd:false};
    info.usage={...info.usage,matchesThisMonth:40};
    await page.reload();await page.locator('.account-chip').click();await page.getByRole('button',{name:'Plan & billing'}).click();
    assert.match(await page.locator('.status-pill').textContent(),/Active/);
    assert.match(await page.locator('.plan-current p').first().textContent(),/Pro renews on \d+ \w+ 20\d\d/);
    assert.equal(await page.locator('.plan-card.is-current h3').textContent(),'Pro');
    await page.getByRole('button',{name:'Usage'}).click();
    assert.match(await page.locator('.usage-line').first().textContent(),/40 · unlimited/);
    assert.equal(await page.locator('.usage-bar').count(),0);
    assert.equal(await page.locator('.account-chip small').textContent(),'Pro plan');

    // UPI: choosing a plan opens the payment screen, the reference is sent, the payment shows as waiting; the owner approves it.
    info.upi=true;info.admin=true;info.payments=[];info.subscription={plan:'free',status:'early_access',interval:null,currentPeriodEnd:null,cancelAtPeriodEnd:false};
    await page.reload();await page.locator('.account-chip').click();await page.getByRole('button',{name:'Plan & billing'}).click();
    await page.getByRole('button',{name:'Choose Pro'}).click();await page.locator('.upi-steps').waitFor();
    assert.match(await page.locator('dialog[open] h2').textContent(),/Pay .*700 by UPI/);
    assert.equal(await page.locator('.upi-qr svg').count(),1,'A QR picture is shown');
    assert.equal(await page.locator('#upi-id').textContent(),'warwdesk@testbank');
    await page.locator('#upi-ref').fill('4261 9983 7710');await page.getByRole('button',{name:'I have paid'}).click();
    await page.locator('.account-notice').waitFor();
    assert.deepEqual(calls.filter(c=>c[0]==='/api/account/pay').at(-1)[1],{plan:'pro',interval:'30d',ref:'4261 9983 7710'});
    assert.match(await page.locator('.account-notice').textContent(),/waiting for approval/);
    assert.match(await page.locator('.pay-history').textContent(),/Waiting for approval/,'It is in the payment history');
    await page.getByRole('button',{name:/^Payments/}).click();await page.locator('.admin-pay').waitFor();
    assert.match(await page.locator('.admin-pay').textContent(),/asha@example\.com.*700.*426199837710/s);
    await page.getByRole('button',{name:'Approve',exact:true}).click();
    assert.match(await page.locator('.action-confirmation').textContent(),/bank account/,'Approving asks to check the bank first');
    await page.locator('.action-confirmation').getByRole('button',{name:'Approve',exact:true}).click();
    await page.getByText('Nothing is waiting.').waitFor();
    assert.equal(calls.filter(c=>c[0]==='/api/admin/payments/decide').at(-1)[1].action,'approve');
    info.admin=false;await page.reload();await page.locator('.account-chip').click();
    assert.equal(await page.getByRole('button',{name:/^Payments/}).count(),0,'Customers never see the Payments tab');
    assert.deepEqual(errors,[],'No script errors');
    console.log('PASS: account page: profile name, plans and prices, choosing a plan saves intent only, usage meter, security, deletion, paid status.');
    await browser.close();
    server.close();
  }catch(e){await browser.close().catch(()=>{});server.close();throw e;}
})().catch(e=>{console.error(e);process.exit(1);});
