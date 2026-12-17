/* The Account page: profile, plan and billing, usage, security, data and privacy. Laid out the way the big services do
   it (a person header, tabs, one plain card per topic). Plans and prices come from the server (ffk_core/plans.py), so
   nothing about them is written here. Payments are not connected yet: choosing a paid plan saves the choice and
   nobody is charged (see ffk_core/billing.py). */
(function(root){
  const TABS=[['profile','Profile'],['plan','Plan & billing'],['usage','Usage'],['security','Security'],['data','Data & privacy']];
  let info=null,tab='profile',interval='year',failed='';

  const money=n=>new Intl.NumberFormat('en-IN',{style:'currency',currency:info?.currency||'INR',maximumFractionDigits:0}).format(n);
  const day=seconds=>seconds?new Date(seconds*1000).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'}):'';
  const planOf=id=>info.plans.find(p=>p.id===id)||info.plans[0];
  const initial=()=>(info?.name||window.accountEmail||'?').trim().charAt(0).toUpperCase();
  const tick=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

  async function load(){
    try{info=await api('account');failed='';window.accountPlanName=planOf(info.subscription.plan).name+' plan';}catch(e){failed=e.message;}
    if(page==='account')render();
  }
  root.accountRetry=()=>{failed='';render();};

  const STATUS={
    early_access:['Early access','ok'],complimentary:['Complimentary','ok'],trialing:['Trial','ok'],active:['Active','ok'],past_due:['Payment failed','warn'],canceled:['Cancelled','muted']
  };
  function statusLine(sub){
    const plan=planOf(sub.plan).name,end=day(sub.currentPeriodEnd);
    switch(sub.status){
      case 'early_access':return 'You are on the Free plan with early access: everything is unlocked while paid plans are being finished. Nothing is charged.';
      case 'complimentary':return 'This account is complimentary. It is never billed.';
      case 'trialing':return `Your ${plan} trial ends on ${end}.`;
      case 'past_due':return `The last payment for ${plan} failed. Update your payment method to keep it.`;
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
    const yearly=interval==='year';
    return info.plans.map(plan=>{
      const current=plan.id===sub.plan,price=plan.price[interval],perMonth=yearly&&price?Math.round(price/12):null;
      let action;
      if(sub.status==='complimentary')action=`<button type="button" disabled>${current?'Your plan':'Included'}</button>`;
      else if(current)action=`<button type="button" disabled>Your current plan</button>`;
      else if(plan.id==='free')action=`<button type="button" disabled>Included</button>`;
      else action=`<button type="button" class="${plan.highlight?'primary':''}" onclick="accountChoose('${plan.id}')">Choose ${esc(plan.name)}</button>`;
      return `<article class="plan-card${plan.highlight?' is-featured':''}${current?' is-current':''}" aria-labelledby="plan-${plan.id}">
        ${plan.highlight?'<span class="plan-flag">Most popular</span>':''}
        <h3 id="plan-${plan.id}">${esc(plan.name)}</h3><p class="plan-tagline">${esc(plan.tagline)}</p>
        <p class="plan-price"><strong>${price?money(price):'Free'}</strong>${price?`<span>/${yearly?'year':'month'}</span>`:''}</p>
        <p class="plan-sub">${perMonth?`about ${money(perMonth)} a month`:'&nbsp;'}</p>
        ${action}
        <ul class="plan-features">${plan.features.map(f=>`<li>${tick}<span>${esc(f)}</span></li>`).join('')}</ul></article>`;
    }).join('');
  }
  function planPanel(){
    const sub=info.subscription,plan=planOf(sub.plan),paid=info.plans.find(p=>p.id==='pro'),saving=paid&&paid.price.month?Math.round(100*(1-paid.price.year/(paid.price.month*12))):0;
    const interest=info.interest&&info.interest.plan?`<p class="account-notice" role="status">You chose <strong>${esc(planOf(info.interest.plan).name)}</strong> (${info.interest.interval==='year'?'yearly':'monthly'}). Nothing is charged: you will be asked to confirm when payments open.</p>`:'';
    return `<section class="account-card plan-current"><div class="plan-current-head"><div><span class="caption">Current plan</span><h2>${esc(plan.name)} ${pill(sub)}</h2></div>
        <button type="button" ${info.billingReady?'onclick="accountPortal()"':'disabled title="Opens when payments are switched on"'}>Manage billing</button></div>
      <p>${esc(statusLine(sub))}</p>${interest}</section>
      <section class="account-card"><div class="plan-toggle-row"><h2>Plans</h2>
        <div class="segmented" role="group" aria-label="Billing period"><button type="button" class="${interval==='month'?'active':''}" aria-pressed="${interval==='month'}" onclick="accountInterval('month')">Monthly</button><button type="button" class="${interval==='year'?'active':''}" aria-pressed="${interval==='year'}" onclick="accountInterval('year')">Yearly${saving>0?` <small>save ${saving}%</small>`:''}</button></div></div>
        <div class="plan-grid">${planCards(sub)}</div></section>
      <section class="account-card"><h2>Payment method</h2><p class="caption">No payment method on file. You will add one when you choose a paid plan; your card details go straight to our payment partner and never touch this app.</p>
        <div class="actions"><button type="button" disabled title="Opens when payments are switched on">Add payment method</button></div></section>
      <section class="account-card"><h2>Invoices</h2><p class="caption">No invoices yet. They will appear here, each one a download.</p></section>`;
  }

  function meter(label,used,limit,note=''){
    const open=limit==null,pct=open?0:Math.min(100,Math.round(100*used/limit));
    return `<div class="usage-row"><div class="usage-line"><span>${esc(label)}</span><strong>${used}${open?' · unlimited':' of '+limit}</strong></div>${open?'':`<div class="usage-bar" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${Math.min(used,limit)}"><span class="${pct>=100?'is-full':pct>=80?'is-near':''}" style="width:${pct}%"></span></div>`}${note?`<p class="caption">${esc(note)}</p>`:''}</div>`;
  }
  function usagePanel(){
    const plan=planOf(info.subscription.plan),u=info.usage,limits=plan.limits||{};
    return `<section class="account-card"><h2>Usage</h2><p class="caption">This month on the ${esc(plan.name)} plan.</p>
      ${meter('Matches saved this month',u.matchesThisMonth,limits.matchesPerMonth)}
      <div class="usage-row"><div class="usage-line"><span>Teams saved</span><strong>${u.teams}</strong></div></div>
      <div class="usage-row"><div class="usage-line"><span>Matches saved in total</span><strong>${u.matchesTotal}</strong></div></div>
      ${u.enforced?'':'<p class="account-notice">Early access: plan limits are not applied yet, so nothing stops you at the limit.</p>'}</section>`;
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
        <p class="account-legal"><a href="/privacy.html" target="_blank" rel="noopener">Privacy policy</a> · <a href="/terms.html" target="_blank" rel="noopener">Terms</a></p></section>
      ${root.deleteAccountSection?root.deleteAccountSection():''}`;
  }

  root.renderAccountPage=function(){
    if(!info){
      if(!failed)load();
      return `<div class="account-page"><div class="panel empty" role="status">${failed?`<p role="alert">${esc(failed)}</p><button type="button" class="primary" onclick="accountRetry()">Try again</button>`:'<p>Loading your account…</p>'}</div></div>`;
    }
    const sub=info.subscription,panels={profile:profilePanel,plan:planPanel,usage:usagePanel,security:securityPanel,data:dataPanel};
    return `<div class="account-page">
      <header class="account-head"><span class="account-avatar" aria-hidden="true">${esc(initial())}</span><div class="account-who"><h1>${esc(info.name||info.email)}</h1><p>${info.name?esc(info.email):''}</p></div><span class="plan-pill plan-${esc(sub.plan)}">${esc(planOf(sub.plan).name)}</span></header>
      <nav class="account-tabs" aria-label="Account sections">${TABS.map(([id,text])=>`<button type="button" class="${tab===id?'active':''}" ${tab===id?'aria-current="page"':''} onclick="accountTab('${id}')">${text}</button>`).join('')}</nav>
      <div class="account-body">${(panels[tab]||profilePanel)()}</div></div>`;
  };
  root.openAccount=()=>{tab='profile';go('account');};
  root.accountTab=id=>{tab=id;render();window.scrollTo?.(0,0);};
  root.accountInterval=value=>{interval=value;render();};

  root.accountSaveName=async event=>{
    event.preventDefault();const button=event.target.querySelector('[type=submit]');button.disabled=true;
    try{const reply=await api('account/profile',{name:document.getElementById('acct-name').value});info.name=reply.name;toast('Saved','success');render();}
    catch(e){toast(e.message,'error');button.disabled=false;}
    return false;
  };
  // Choosing a paid plan: with payments off this only saves the choice; with payments on the server answers with the payment page.
  root.accountChoose=async id=>{
    const plan=planOf(id),period=interval==='year'?'yearly':'monthly';
    const ok=await confirmAction({title:`Choose ${plan.name}?`,message:info.billingReady?`You will go to our payment partner to pay ${money(plan.price[interval])} ${interval==='year'?'a year':'a month'} for ${plan.name}.`:`Payments are not open yet. We will save ${plan.name} (${period}, ${money(plan.price[interval])}) as your choice. Nothing is charged, and you will be asked to confirm before it ever is.`,accept:info.billingReady?'Continue to payment':'Save my choice',cancel:'Not now'});
    if(!ok)return;
    try{
      const reply=await api('account/subscribe',{plan:id,interval});
      if(reply.url){location.href=reply.url;return;}
      info.interest={plan:id,interval,at:Date.now()/1000};toast(reply.message||'Saved','success');render();
    }catch(e){toast(e.message,'error');}
  };
  root.accountPortal=async()=>{try{const reply=await api('account/billing-portal',{});if(reply.url)location.href=reply.url;}catch(e){toast(e.message,'error');}};
  root.accountReset=async()=>{try{const reply=await api('account/reset',{email:info.email});toast(reply.message||'Check your email.','success');}catch(e){toast(e.message,'error');}};
  root.accountSignOutAll=async()=>{
    if(!await confirmAction({title:'Sign out of all devices?',message:'Everyone using this account will need to sign in again, including you.',accept:'Sign out everywhere',cancel:'Stay signed in'}))return;
    try{await api('account/signout-all',{});clearBrowserData();location.reload();}catch(e){toast(e.message,'error');}
  };
  // The account's own name for the sidebar and menus, once it is known.
  root.accountName=()=>info?.name||'';
})(typeof window==='undefined'?globalThis:window);
