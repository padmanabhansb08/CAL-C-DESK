/* The Account page: profile, plan and billing, usage, security, data and privacy. Laid out the way the big services do
   it (a person header, tabs, one plain card per topic). Plans and prices come from the server (ffk_core/plans.py), so
   nothing about them is written here. Payment is by UPI to the owner's own UPI ID: the customer pays, sends the
   reference, and the owner approves it on the Payments tab (see ffk_core/billing.py and docs/ACCOUNTS.md). */
(function(root){
  const TABS=[['profile','Profile'],['plan','Plan & billing'],['usage','Usage'],['security','Security'],['data','Data & privacy']];
  let info=null,tab='profile',interval='30d',failed='',admin=null;
  const PERIODS=[['15d','15 days','for 15 days','15 days',15],['30d','30 days','for 30 days','30 days',30],['year','1 year','for 1 year','year',365]];
  const period=id=>PERIODS.find(p=>p[0]===id)||PERIODS[1];

  const money=n=>new Intl.NumberFormat('en-IN',{style:'currency',currency:info?.currency||'INR',maximumFractionDigits:0}).format(n);
  const day=seconds=>seconds?new Date(seconds*1000).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'}):'';
  const planOf=id=>info.plans.find(p=>p.id===id)||info.plans[0];
  const initial=()=>(info?.name||window.accountEmail||'?').trim().charAt(0).toUpperCase();
  const tick=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

  // The sidebar and the upload page show the plan and its matches; both change the moment a payment goes through.
  function learn(){
    const plan=planOf(info.subscription.plan),u=info.usage;window.accountPlanName=plan.name+' plan';
    window.matchQuota={used:u.matchesThisMonth,limit:u.enforced?plan.limits?.matchesPerMonth??null:null,resets:u.resets};
  }
  async function load(){
    try{info=await api('account');failed='';learn();}catch(e){failed=e.message;}
    if(page==='account')render();
    if(info?.admin)loadAdmin();
  }
  root.accountRetry=()=>{failed='';render();};

  const STATUS={
    early_access:['Active','ok'],complimentary:['Complimentary','ok'],trialing:['Trial','ok'],active:['Active','ok'],past_due:['Payment failed','warn'],canceled:['Cancelled','muted'],expired:['Ended','muted']
  };
  const PAY_STATUS={pending:['Waiting for approval','warn'],approved:['Paid','ok'],rejected:['Not approved','muted']};
  function statusLine(sub){
    const plan=planOf(sub.plan).name,end=day(sub.currentPeriodEnd);
    switch(sub.status){
      case 'early_access':{const n=planOf(sub.plan).limits?.matchesPerMonth;return `You are on the Free plan${n==null?'':`: ${n} matches a month`}. Nothing is charged.`;}
      case 'complimentary':return 'This account is complimentary. It is never billed.';
      case 'trialing':return `Your ${plan} trial ends on ${end}.`;
      case 'past_due':return `The last payment for ${plan} failed. Update your payment method to keep it.`;
      case 'expired':return `${sub.previousPlan?planOf(sub.previousPlan).name:'Your paid plan'} ended${end?' on '+end:''}. Choose a plan to switch it on again.`;
      case 'canceled':return end?`${plan} was cancelled. You keep it until ${end}.`:`${plan} was cancelled.`;
      default:return sub.cancelAtPeriodEnd?`${plan} ends on ${end}.`:end?`${plan} renews on ${end}.`:`${plan} is active.`;
    }
  }
  const pill=sub=>{const [text,kind]=STATUS[sub.status]||['','muted'];return `<span class="status-pill status-${kind}">${esc(text)}</span>`;};

  function profilePanel(){
    return `<section class="account-card"><h2>Profile</h2>
      <form class="account-form" onsubmit="return accountSaveName(event)">
        <label for="acct-name">Display name</label><input id="acct-name" maxlength="60" autocomplete="name" value="${esc(info.name)}" placeholder="How should we address you?">
        <label for="acct-email">Email</label><input id="acct-email" value="${esc(info.email)}" readonly aria-describedby="acct-email-note">
        <p id="acct-email-note" class="caption">This is the email you sign in with. To change it, write to us and we will help.</p>
        <div class="actions"><button type="submit" class="primary">Save</button></div>
      </form></section>`;
  }

  function planCards(sub){
    return info.plans.map(plan=>{
      const current=plan.id===sub.plan,price=plan.price[interval],perDay=price?Math.round(price/period(interval)[4]):null;
      let action;
      if(sub.status==='complimentary')action=`<button type="button" disabled>${current?'Your plan':'Included'}</button>`;
      else if(current&&plan.id!=='free'&&info.upi)action=`<button type="button" onclick="accountChoose('${plan.id}')">Extend ${esc(plan.name)}</button>`;
      else if(current)action=`<button type="button" disabled>Your current plan</button>`;
      else if(plan.id==='free')action=`<button type="button" disabled>Included</button>`;
      else action=`<button type="button" class="${plan.highlight?'primary':''}" onclick="accountChoose('${plan.id}')">Choose ${esc(plan.name)}</button>`;
      return `<article class="plan-card${plan.highlight?' is-featured':''}${current?' is-current':''}" aria-labelledby="plan-${plan.id}">
        ${plan.highlight?'<span class="plan-flag">Most popular</span>':''}
        <h3 id="plan-${plan.id}">${esc(plan.name)}</h3><p class="plan-tagline">${esc(plan.tagline)}</p>
        <p class="plan-price"><strong>${price?money(price):'Free'}</strong>${price?`<span>/${period(interval)[3]}</span>`:''}</p>
        <p class="plan-sub">${perDay?`about ${money(perDay)} a day`:'&nbsp;'}</p>
        ${action}
        <ul class="plan-features">${plan.features.map(f=>`<li>${tick}<span>${esc(f)}</span></li>`).join('')}</ul></article>`;
    }).join('');
  }
  // Owner only: pay a token amount to try the whole payment for real, for each length of time.
  function testPayRow(){
    if(!info.admin||!info.billingReady)return '';
    return `<section class="account-card test-pay"><h2>Try a real payment <span class="status-pill status-muted">Owner only</span></h2><p class="caption">Pays ${money(info.testAmount||10)} through Razorpay and switches on the same Pro days as a full payment, so you can check the whole thing end to end. Customers never see this.</p>
      <div class="actions">${PERIODS.map(([id,label])=>`<button type="button" onclick="accountTestPay('${id}')">Test ${esc(label)} · ${money(info.testAmount||10)}</button>`).join('')}</div></section>`;
  }
  function pendingNotice(){
    const waiting=(info.payments||[]).filter(p=>p.status==='pending');
    return waiting.length?`<p class="account-notice" role="status">${waiting.length===1?'Your payment is':'Your '+waiting.length+' payments are'} waiting for approval: ${money(waiting[0].amount)} for ${esc(planOf(waiting[0].plan).name)} ${esc(period(waiting[0].interval)[2])}. Your plan switches on as soon as we see it.</p>`:'';
  }
  function planPanel(){
    const sub=info.subscription,plan=planOf(sub.plan),paid=info.plans.find(p=>p.id==='pro'),saving=paid&&paid.price['30d']?Math.round(100*(1-paid.price.year/(paid.price['30d']*365/30))):0;
    const interest=info.interest&&info.interest.plan?`<p class="account-notice" role="status">You chose <strong>${esc(planOf(info.interest.plan).name)}</strong> (${period(info.interest.interval)[2]}). Nothing is charged: you will be asked to confirm when payments open.</p>`:'';
    return `<section class="account-card plan-current"><div class="plan-current-head"><div><span class="caption">Current plan</span><h2>${esc(plan.name)} ${pill(sub)}</h2></div>
        <button type="button" ${info.billingReady?'onclick="accountPortal()"':'disabled title="Opens when payments are switched on"'}>Manage billing</button></div>
      <p>${esc(statusLine(sub))}</p>${interest}${pendingNotice()}</section>
      <section class="account-card"><div class="plan-toggle-row"><h2>Plans</h2>
        <div class="segmented" role="group" aria-label="How long">${PERIODS.map(([id,label])=>`<button type="button" class="${interval===id?'active':''}" aria-pressed="${interval===id}" onclick="accountInterval('${id}')">${label}${id==='year'&&saving>0?` <small>save ${saving}%</small>`:''}</button>`).join('')}</div></div>
        <div class="plan-grid">${planCards(sub)}</div></section>
      ${testPayRow()}
      ${paymentCards()}`;
  }
  function paymentCards(){
    const list=(info.payments||[]).slice().reverse();
    const history=list.length?`<ul class="pay-history">${list.map(p=>{const [text,kind]=PAY_STATUS[p.status]||['','muted'];return `<li><div><strong>${esc(planOf(p.plan).name)} · ${esc(period(p.interval)[1])}${p.test?' · test':''}</strong><small>${esc(day(p.at))} · ${p.ref?'ref '+esc(p.ref):'paid online'}</small></div><span class="pay-amount">${money(p.amount)}</span><span class="status-pill status-${kind}">${esc(text)}</span></li>`;}).join('')}</ul>`:'<p class="caption">No payments yet.</p>';
    return `<section class="account-card"><h2>How to pay</h2>${info.billingReady
        ?'<p class="caption">You pay in Razorpay\'s secure window with UPI, card or netbanking, right here on this page. Your plan switches on by itself as soon as the payment goes through. Your card details never reach us.</p>':info.upi
        ?'<p class="caption">Pay with any UPI app: Google Pay, PhonePe, Paytm or BHIM. No card is needed and there is no extra fee. After you pay, send us the UPI reference from your payment app, and we switch your plan on when we see the payment.</p>'
        :'<p class="caption">Payments are not open yet. Choose a plan and we will save your choice.</p>'}</section>
      <section class="account-card"><h2>Payment history</h2>${history}</section>`;
  }

  function meter(label,used,limit,note=''){
    const open=limit==null,pct=open?0:Math.min(100,Math.round(100*used/limit));
    return `<div class="usage-row"><div class="usage-line"><span>${esc(label)}</span><strong>${used}${open?' · unlimited':' of '+limit}</strong></div>${open?'':`<div class="usage-bar" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${Math.min(used,limit)}"><span class="${pct>=100?'is-full':pct>=80?'is-near':''}" style="width:${pct}%"></span></div>`}${note?`<p class="caption">${esc(note)}</p>`:''}</div>`;
  }
  function usagePanel(){
    const plan=planOf(info.subscription.plan),u=info.usage,limits=plan.limits||{};
    return `<section class="account-card"><h2>Usage</h2><p class="caption">This month on the ${esc(plan.name)} plan.</p>
      ${meter('Matches saved this month',u.matchesThisMonth,limits.matchesPerMonth,limits.matchesPerMonth!=null&&u.resets?'Starts again on '+u.resets+'. Deleted matches still count, except in the first 10 minutes.':'')}
      <div class="usage-row"><div class="usage-line"><span>Teams saved</span><strong>${u.teams}</strong></div></div>
      <div class="usage-row"><div class="usage-line"><span>Matches saved in total</span><strong>${u.matchesTotal}</strong></div></div>
      ${u.enforced?'':'<p class="account-notice">Plan limits are not applied right now, so nothing stops you at the limit.</p>'}</section>`;
  }

  function securityPanel(){
    return `<section class="account-card"><h2>Password</h2><p class="caption">We email a link to ${esc(info.email)}. Open it to choose a new password.</p>
        <div class="actions"><button type="button" onclick="accountReset()">Email me a reset link</button></div></section>
      <section class="account-card"><h2>Devices</h2><p class="caption">Signed in on a phone you lost, or a shared computer? End every sign-in, including this one.</p>
        <div class="actions"><button type="button" onclick="accountSignOutAll()">Sign out of all devices</button><button type="button" onclick="logout()">Sign out here</button></div></section>`;
  }

  function dataPanel(){
    return `<section class="account-card"><h2>Your data</h2><p class="caption">Your teams, matches and results are saved to your account as you work. Download a copy any time.</p>
        <div class="actions"><button type="button" onclick="openBackup()">Backup and restore</button></div>
        <p class="account-legal"><a href="/privacy.html" target="_blank" rel="noopener">Privacy policy</a> · <a href="/terms.html" target="_blank" rel="noopener">Terms</a> · <a href="/refunds.html" target="_blank" rel="noopener">Refunds</a> · <a href="/contact.html" target="_blank" rel="noopener">Contact</a></p></section>
      ${root.deleteAccountSection?root.deleteAccountSection():''}`;
  }

  root.renderAccountPage=function(){
    if(!info){
      if(!failed)load();
      return `<div class="account-page"><div class="panel empty" role="status">${failed?`<p role="alert">${esc(failed)}</p><button type="button" class="primary" onclick="accountRetry()">Try again</button>`:'<p>Loading your account…</p>'}</div></div>`;
    }
    const sub=info.subscription,panels={profile:profilePanel,plan:planPanel,usage:usagePanel,security:securityPanel,data:dataPanel,payments:paymentsPanel};
    const tabs=info.admin?[...TABS.slice(0,2),['payments','Payments'+(admin?.pending?.length?' ('+admin.pending.length+')':'')],...TABS.slice(2)]:TABS;
    return `<div class="account-page">
      <header class="account-head"><span class="account-avatar" aria-hidden="true">${esc(initial())}</span><div class="account-who"><h1>${esc(info.name||info.email)}</h1><p>${info.name?esc(info.email):''}</p></div><span class="plan-pill plan-${esc(sub.plan)}">${esc(planOf(sub.plan).name)}</span></header>
      <nav class="account-tabs" aria-label="Account sections">${tabs.map(([id,text])=>`<button type="button" class="${tab===id?'active':''}" ${tab===id?'aria-current="page"':''} onclick="accountTab('${id}')">${text}</button>`).join('')}</nav>
      <div class="account-body">${(panels[tab]||profilePanel)()}</div></div>`;
  };
  root.openAccount=()=>{tab='profile';go('account');};
  // Straight to the plans, also from an unfinished match: its draft is kept on this device.
  root.openPlans=()=>{if(busy)return;tab='plan';page='account';render();};
  root.accountTab=id=>{tab=id;render();window.scrollTo?.(0,0);if(id==='payments')loadAdmin();};
  root.accountInterval=value=>{interval=value;render();};

  root.accountSaveName=async event=>{
    event.preventDefault();const button=event.target.querySelector('[type=submit]');button.disabled=true;
    try{const reply=await api('account/profile',{name:document.getElementById('acct-name').value});info.name=reply.name;toast('Saved','success');render();}
    catch(e){toast(e.message,'error');button.disabled=false;}
    return false;
  };
  // Choosing a paid plan: with payments off this only saves the choice; with payments on the server answers with the payment page.
  root.accountTestPay=when=>payWithRazorpay('pro',when,true);
  root.accountChoose=async id=>{
    if(info.billingReady)return payWithRazorpay(id,interval);
    if(info.upi)return openUpiPay(id,interval);
    const plan=planOf(id),span=period(interval)[2];
    const ok=await confirmAction({title:`Choose ${plan.name}?`,message:info.billingReady?`You will go to our payment partner to pay ${money(plan.price[interval])} for ${plan.name} ${span}.`:`Payments are not open yet. We will save ${plan.name} ${span} (${money(plan.price[interval])}) as your choice. Nothing is charged, and you will be asked to confirm before it ever is.`,accept:info.billingReady?'Continue to payment':'Save my choice',cancel:'Not now'});
    if(!ok)return;
    try{
      const reply=await api('account/subscribe',{plan:id,interval});
      if(reply.url){location.href=reply.url;return;}
      info.interest={plan:id,interval,at:Date.now()/1000};toast(reply.message||'Saved','success');render();
    }catch(e){toast(e.message,'error');}
  };
  // ---- Paying by UPI: the amount, a QR picture (computers) or a button (phones), then the reference from the payment app.
  async function openUpiPay(id,when){
    let d;try{d=await api('account/upi?plan='+encodeURIComponent(id)+'&interval='+encodeURIComponent(when));}catch(e){return toast(e.message,'error');}
    const plan=planOf(id),span=period(when)[2];
    modal(`<div class="panel-head"><div><span class="caption">${esc(plan.name)} ${esc(span)}</span><h2>Pay ${money(d.amount)} by UPI</h2></div><button type="button" onclick="closeModal()">Close</button></div>
      <ol class="upi-steps"><li>Pay exactly <strong>${money(d.amount)}</strong> to <strong>${esc(d.name)}</strong> with any UPI app.</li><li>Copy the <strong>UPI reference</strong> (also called UTR) from your payment app, then enter it below.</li></ol>
      <div class="upi-pay">${d.qr?`<div class="upi-qr" role="img" aria-label="UPI payment QR code for ${money(d.amount)}">${d.qr}</div>`:''}
        <div class="upi-side"><a class="upi-open button-like primary" href="${esc(d.link)}">Open my UPI app</a>
          <p class="caption">${d.qr?'Scan the QR with your phone, or pay':'Pay'} to this UPI ID:</p>
          <p class="upi-id"><code id="upi-id">${esc(d.upiId)}</code><button type="button" onclick="accountCopyUpi()">Copy</button></p></div></div>
      <form class="upi-form" onsubmit="return accountPaySubmit(event,'${esc(id)}','${esc(when)}')">
        <label for="upi-ref">UPI reference (UTR)</label><input id="upi-ref" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" placeholder="Usually 12 digits, shown after you pay" required>
        <p id="upi-error" class="login-error" role="alert"></p>
        <button type="submit" class="primary">I have paid</button>
        <p class="caption">We check each payment against our bank before switching your plan on, so it can take a little while.</p></form>`,{width:'min(560px,96vw)',className:'brand-dialog'});
  }
  root.accountCopyUpi=async()=>{const text=document.getElementById('upi-id')?.textContent||'';try{await navigator.clipboard.writeText(text);toast('UPI ID copied','success');}catch{toast('Select the UPI ID and copy it.');}};
  root.accountPaySubmit=async(event,id,when)=>{
    event.preventDefault();const button=event.target.querySelector('[type=submit]');button.disabled=true;document.getElementById('upi-error').textContent='';
    try{
      const reply=await api('account/pay',{plan:id,interval:when,ref:document.getElementById('upi-ref').value});
      (info.payments||(info.payments=[])).push(reply.payment);closeModal();tab='plan';toast(reply.message,'success');render();
    }catch(e){document.getElementById('upi-error').textContent=e.message;button.disabled=false;}
    return false;
  };

  // ---- The owner's page: payments waiting to be checked against the bank.
  async function loadAdmin(){try{admin=await api('admin/payments');if(page==='account')render();}catch{admin=null;}}
  function paymentsPanel(){
    if(!admin)return '<section class="account-card"><h2>Payments</h2><p class="caption">Loading payments…</p></section>';
    const row=(p,decided)=>{const [text,kind]=PAY_STATUS[p.status]||['','muted'];
      return `<li class="admin-pay"><div class="admin-pay-main"><strong>${esc(p.email||'Unknown')}</strong><span>${esc(planOf(p.plan).name)} · ${esc(period(p.interval)[1])} · <b>${money(p.amount)}</b></span><small>ref <code>${esc(p.ref)}</code> · ${esc(day(p.decidedAt||p.at))}</small>${p.duplicate?'<span class="status-pill status-warn">Same reference used more than once</span>':''}</div>
        ${decided?`<span class="status-pill status-${kind}">${esc(text)}</span>`:`<div class="admin-pay-actions"><button type="button" class="primary" onclick="accountDecide('${esc(p.owner)}','${esc(p.id)}','approve')">Approve</button><button type="button" onclick="accountDecide('${esc(p.owner)}','${esc(p.id)}','reject')">Reject</button></div>`}</li>`;};
    return `<section class="account-card"><h2>Waiting for approval</h2><p class="caption">Open your bank or UPI app and look for each amount and reference before you approve. Approving switches the customer's plan on for the days they paid for.</p>
        ${admin.pending.length?`<ul class="admin-pays">${admin.pending.map(p=>row(p,false)).join('')}</ul>`:'<p class="caption">Nothing is waiting.</p>'}</section>
      <section class="account-card"><h2>Recently decided</h2>${admin.recent.length?`<ul class="admin-pays">${admin.recent.map(p=>row(p,true)).join('')}</ul>`:'<p class="caption">No decisions yet.</p>'}</section>`;
  }
  root.accountDecide=async(owner,id,action)=>{
    const p=admin.pending.find(x=>x.id===id&&x.owner===owner);if(!p)return;
    const ok=await confirmAction(action==='approve'
      ?{title:'Approve this payment?',message:`Check that ${money(p.amount)} with reference ${p.ref} is in your bank account. Then ${p.email} gets ${planOf(p.plan).name} ${period(p.interval)[2]}.`,accept:'Approve',cancel:'Not yet'}
      :{title:'Reject this payment?',message:`${p.email} will see that the payment was not approved and can send it again.`,accept:'Reject',cancel:'Not yet'});
    if(!ok)return;
    try{await api('admin/payments/decide',{owner,id,action});toast(action==='approve'?'Approved. Their plan is on.':'Rejected','success');await loadAdmin();}catch(e){toast(e.message,'error');}
  };
  root.accountPortal=async()=>{try{const reply=await api('account/billing-portal',{});if(reply.url)location.href=reply.url;}catch(e){toast(e.message,'error');}};
  root.accountReset=async()=>{try{const reply=await api('account/reset',{email:info.email});toast(reply.message||'Check your email.','success');}catch(e){toast(e.message,'error');}};
  root.accountSignOutAll=async()=>{
    if(!await confirmAction({title:'Sign out of all devices?',message:'Everyone using this account will need to sign in again, including you.',accept:'Sign out everywhere',cancel:'Stay signed in'}))return;
    try{await api('account/signout-all',{});clearBrowserData();location.reload();}catch(e){toast(e.message,'error');}
  };
  // ---- Razorpay Standard Checkout: the server makes the order, Razorpay's window opens on this page, and the server checks the result.
  function loadCheckout(){
    if(window.Razorpay)return Promise.resolve();
    return loadCheckout.pending||=new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src='https://checkout.razorpay.com/v1/checkout.js';
      script.onload=resolve;script.onerror=()=>{loadCheckout.pending=null;script.remove();reject(Error('Could not load the payment window. Check your connection and try again.'));};
      document.head.append(script);
    });
  }
  async function payWithRazorpay(id,when,test=false){
    let order;
    try{[order]=await Promise.all([api('billing/create-order',{plan:id,interval:when,...(test?{test:true}:{})}),loadCheckout()]);}catch(e){return toast(e.message,'error');}
    let finished=false;
    const checkout=new Razorpay({
      key:order.keyId,amount:order.amount,currency:order.currency,name:order.name,description:order.description,order_id:order.orderId,
      prefill:{email:order.email},theme:{color:'#2f6bff'},
      handler:async response=>{
        finished=true;
        try{
          const reply=await api('billing/verify-payment',{razorpay_payment_id:response.razorpay_payment_id,razorpay_order_id:response.razorpay_order_id,razorpay_signature:response.razorpay_signature});
          await afterPayment(reply.status==='paid');
        }catch(e){toast(e.message+' If money left your account, your plan switches on within a few minutes.','error');}
      },
      modal:{ondismiss:()=>{if(!finished)toast('Payment cancelled. Nothing was charged.');}}
    });
    checkout.on('payment.failed',response=>{finished=true;toast((response.error&&response.error.description)||'The payment failed. Nothing was charged.','error');});
    checkout.open();
  }
  // After a paid checkout: reload the account. If Razorpay is still confirming, look again a few times.
  async function afterPayment(paid){
    let tries=0;
    for(;;){
      try{info=await api('account');learn();}catch{break;}
      if(info.subscription.plan!=='free'){tab='plan';if(page==='account')render();return toast(`Payment received. Your ${planOf(info.subscription.plan).name} plan is on.`,'success');}
      if(paid||++tries>=8)break;
      await new Promise(r=>setTimeout(r,3000));
    }
    if(page==='account')render();
    toast('We are still confirming your payment. Your plan switches on as soon as it goes through.');
  }
  // The account's own name for the sidebar and menus, once it is known.
  root.accountName=()=>info?.name||'';
})(typeof window==='undefined'?globalThis:window);
