// The Account page in a real browser, against a stand-in server: tabs, plans, choosing a plan, usage, security, deletion.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {dep,launchOptions}=require('./deps.cjs');
const {chromium}=dep('playwright');
const root=path.resolve(__dirname,'../public');
const PLANS=[
  {id:'free',name:'Free',tagline:'Run your first tournaments',price:{'15d':0,'30d':0,year:0},limits:{matchesPerMonth:2,templates:1},features:['2 matches a month']},
  {id:'pro',name:'Pro',tagline:'Every week',highlight:true,price:{'15d':500,'30d':700,year:4745},limits:{matchesPerMonth:null,templates:null},features:['Unlimited matches']}];
let info,calls,orderFails=null;
const fresh=()=>{info={email:'asha@example.com',name:'',subscription:{plan:'free',status:'early_access',interval:null,currentPeriodEnd:null,cancelAtPeriodEnd:false},plans:PLANS,currency:'INR',usage:{matchesThisMonth:10,matchesTotal:14,teams:24,month:'2026-12',resets:'1 January',enforced:true},billingReady:false,interest:null};calls=[];};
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
    // Razorpay's checkout script, replaced by a stand-in that records how it was opened.
    await page.route('https://checkout.razorpay.com/**',route=>route.fulfill({contentType:'application/javascript',body:"window.__rzp=[];window.Razorpay=function(o){this.o=o;this.h={};window.__rzp.push(this);this.on=function(e,f){this.h[e]=f;};this.open=function(){window.__rzpOpen=(window.__rzpOpen||0)+1;};};"}));
    await page.route('**/api/**',async route=>{
      const p=new URL(route.request().url()).pathname,body=route.request().postDataJSON?.()||{};calls.push([p,body]);
      if(p==='/api/session')return route.fulfill({json:{authenticated:true,accounts:true,brand:'general',email:info.email,accountId:'00000000-0000-4000-8000-000000000001',persistentStorage:true,matchQuota:{used:info.usage.matchesThisMonth,limit:info.subscription.plan==='free'?2:null,resets:'1 January'}}});
      if(p==='/api/state')return route.fulfill({json:{teams:[],matches:[]}});
      if(p==='/api/ocr/status')return route.fulfill({json:{available:false}});
      if(p==='/api/account')return route.fulfill({json:info});
      if(p==='/api/account/profile'){info.name=body.name;return route.fulfill({json:{ok:true,name:body.name}});}
      if(p==='/api/account/subscribe')return route.fulfill({json:{interest:true,message:'Saved.'}});
      if(p==='/api/account/reset')return route.fulfill({json:{ok:true,message:'If that email has an account, a reset link is on its way.'}});
      if(p==='/api/account/signout-all')return route.fulfill({json:{ok:true}});
      if(p==='/api/billing/create-order'&&orderFails)return route.fulfill(orderFails);
      if(p==='/api/billing/create-order')return route.fulfill({json:{orderId:'order_TEST001',amount:70000,currency:'INR',keyId:'rzp_test_key',name:'War Desk',description:'Pro for 30 days',email:info.email}});
      if(p==='/api/billing/verify-payment'){info.subscription={plan:'pro',status:'active',interval:'30d',currentPeriodEnd:1798761600,cancelAtPeriodEnd:false};info.payments=[{id:'x1',plan:'pro',interval:'30d',amount:700,ref:body.razorpay_payment_id,at:1798000000,status:'approved',via:'razorpay'}];return route.fulfill({json:{ok:true,status:'paid'}});}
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
    assert.match(await page.locator('.status-pill').textContent(),/Active/);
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
    assert.match(await page.locator('.usage-line').first().textContent(),/10 of 2/);
    assert.equal(await page.locator('.usage-bar').getAttribute('aria-valuenow'),'2');
    assert.match(await page.locator('.usage-row').first().textContent(),/Starts again on 1 January/);
    assert.equal(await page.locator('.account-notice').count(),0,'Limits are applied, so nothing says otherwise');

    // Security and data: the reset link, and deleting the account is on this page and asks for the email.
    await page.getByRole('button',{name:'Security'}).click();
    await page.getByRole('button',{name:'Email me a reset link'}).click();
    await page.getByText('a reset link is on its way').waitFor();
    assert.equal(calls.filter(c=>c[0]==='/api/account/reset').at(-1)[1].email,'asha@example.com');
    await page.getByRole('button',{name:'Data & privacy'}).click();
    assert.equal(await page.locator('#delete-account').count(),1,'Deleting the account lives under Data & privacy');
    assert.equal(await page.locator('.account-legal a').count(),4,'Privacy, terms, refunds and contact are one tap away');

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

    // Razorpay Standard Checkout: Choose Pro opens Razorpay's window on this page; a finished payment is verified by the server and the plan switches on.
    info.upi=false;info.admin=false;info.billingReady=true;info.payments=[];info.subscription={plan:'free',status:'early_access',interval:null,currentPeriodEnd:null,cancelAtPeriodEnd:false};
    await page.goto(base);await page.locator('.account-chip').click();await page.getByRole('button',{name:'Plan & billing'}).click();
    assert.match(await page.locator('.account-card').nth(2).textContent(),/Razorpay.*right here on this page/s,'It says how paying works');
    await page.getByRole('button',{name:'Choose Pro'}).click();
    await page.waitForFunction(()=>window.__rzpOpen===1);
    assert.deepEqual(calls.filter(c=>c[0]==='/api/billing/create-order').at(-1)[1],{plan:'pro',interval:'30d'});
    const opened=await page.evaluate(()=>({key:window.__rzp[0].o.key,order:window.__rzp[0].o.order_id,amount:window.__rzp[0].o.amount,email:window.__rzp[0].o.prefill.email,secret:JSON.stringify(window.__rzp[0].o).includes('secret')}));
    assert.deepEqual(opened,{key:'rzp_test_key',order:'order_TEST001',amount:70000,email:'asha@example.com',secret:false},'The window opens with the order, the public key and no secret');
    // The customer closes the window without paying: a calm message, nothing sent to the server.
    await page.evaluate(()=>window.__rzp[0].o.modal.ondismiss());
    await page.getByText('Payment cancelled. Nothing was charged.').waitFor();
    assert.equal(calls.filter(c=>c[0]==='/api/billing/verify-payment').length,0);
    // The server's own reason is shown; only a stopped server reads as unreachable.
    await page.evaluate(()=>{window.__api=path=>api(path,{}).then(()=>'ok',e=>e.message);});
    orderFails={status:502,json:{error:'Online payment is unavailable: the payment keys were refused. Please try again later.'}};
    assert.match(await page.evaluate(()=>window.__api('billing/create-order')),/payment keys were refused/);
    orderFails={status:502,json:{status:'error',code:502,message:'Application failed to respond'}};
    assert.match(await page.evaluate(()=>window.__api('billing/create-order')),/Cannot reach War Desk/);
    orderFails={status:503,contentType:'text/html',body:'<h1>503</h1>'};
    assert.match(await page.evaluate(()=>window.__api('billing/create-order')),/Cannot reach War Desk/);
    orderFails=null;
    // A failed payment shows Razorpay's reason.
    await page.evaluate(()=>window.__rzp[0].h['payment.failed']({error:{description:'Your card was declined.'}}));
    await page.getByText('Your card was declined.').waitFor();
    // A finished payment: all three values go to the server, then the plan shows as on.
    await page.evaluate(()=>window.__rzp[0].o.handler({razorpay_payment_id:'pay_TESTPAID01',razorpay_order_id:'order_TEST001',razorpay_signature:'abc123'}));
    await page.getByText('Payment received. Your Pro plan is on.').waitFor();
    assert.deepEqual(calls.filter(c=>c[0]==='/api/billing/verify-payment').at(-1)[1],{razorpay_payment_id:'pay_TESTPAID01',razorpay_order_id:'order_TEST001',razorpay_signature:'abc123'});
    assert.match(await page.locator('.status-pill').first().textContent(),/Active/);
    assert.match(await page.locator('.pay-history').textContent(),/Paid/);

    // The owner's cards show the owner prices the server sent, and can be paid even while the account is complimentary.
    info.admin=true;info.plans=[PLANS[0],{...PLANS[1],price:{'15d':10,'30d':100,year:1000}}];info.payments=[];info.subscription={plan:'pro',status:'complimentary',interval:null,currentPeriodEnd:null,cancelAtPeriodEnd:false};
    await page.goto(base);await page.locator('.account-chip').click();await page.getByRole('button',{name:'Plan & billing'}).click();
    assert.equal(await page.locator('.owner-prices').count(),1);
    for(const [name,cost] of [['15 days','₹10'],['30 days','₹100'],['1 year','₹1,000']]){
      await page.locator('.segmented button').filter({hasText:name}).click();
      assert.equal(await page.locator('.plan-card.is-featured .plan-price strong').textContent(),cost,name);
    }
    if(process.env.SHOTS)await page.locator('.plan-grid').locator('..').screenshot({path:path.join(process.env.SHOTS,'owner-prices.png')});
    await page.getByRole('button',{name:'Choose Pro'}).click();
    await page.waitForFunction(()=>window.__rzpOpen>=1);
    assert.deepEqual(calls.filter(c=>c[0]==='/api/billing/create-order').at(-1)[1],{plan:'pro',interval:'year'});
    info.admin=false;info.plans=PLANS;info.subscription={plan:'free',status:'early_access',interval:null,currentPeriodEnd:null,cancelAtPeriodEnd:false};await page.goto(base);await page.locator('.account-chip').click();await page.getByRole('button',{name:'Plan & billing'}).click();
    assert.equal(await page.locator('.owner-prices').count(),0,'Customers never see the owner prices');
    await page.locator('.segmented button').filter({hasText:'15 days'}).click();assert.equal(await page.locator('.plan-card.is-featured .plan-price strong').textContent(),'₹500');

    // Free matches: the upload page says how many are left, stops before any work is done, and leads to the plans.
    info.usage.matchesThisMonth=1;await page.goto(base);await page.evaluate(()=>go('upload'));
    assert.match(await page.locator('.quota-notice').textContent(),/1 of 2 matches left this month/);
    info.usage.matchesThisMonth=2;await page.goto(base);await page.evaluate(()=>go('upload'));
    assert.match(await page.locator('.quota-notice').textContent(),/used your 2 free matches this month.*1 January/);
    await page.locator('#manual').click();
    assert.match(await page.locator('.action-confirmation').textContent(),/choose Pro for unlimited/);
    assert.equal(await page.evaluate(()=>draft),null,'No match is started at the limit');
    await page.locator('.action-confirmation').getByRole('button',{name:'See plans'}).click();
    await page.locator('.plan-card.is-featured').waitFor();
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:844});await page.evaluate(()=>go('upload'));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'The notice fits at '+width);
      if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,`quota-${width}.png`)});
    }
    info.subscription={plan:'pro',status:'active',interval:'30d',currentPeriodEnd:1798761600,cancelAtPeriodEnd:false};
    await page.goto(base);await page.evaluate(()=>go('upload'));
    assert.equal(await page.locator('.quota-notice').count(),0,'Pro sees no limit');
    assert.deepEqual(errors,[],'No script errors');
    console.log('PASS: account page: profile name, plans and prices, choosing a plan saves intent only, usage meter, security, deletion, paid status.');
    await browser.close();
    server.close();
  }catch(e){await browser.close().catch(()=>{});server.close();throw e;}
})().catch(e=>{console.error(e);process.exit(1);});
