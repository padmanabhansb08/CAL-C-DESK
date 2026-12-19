/* Sign-in screen for customer accounts (email or Google). Shown only when the server has accounts switched on. */

// Drafts and the offline copy stay in this browser: clear them when a different account signs in on it,
// so one customer is never shown, or offered to restore, another's tournament.
function claimBrowser(accountId){
  try{
    if(localStorage.getItem('ffk-account')===accountId)return;
    Object.keys(localStorage).filter(k=>k.startsWith('ffk-')).forEach(k=>localStorage.removeItem(k));
    localStorage.setItem('ffk-account',accountId);
  }catch{}
}

// Deleting the account for good: the one part of the Account page that is not reversible.
function deleteAccountSection(){
  return `<section class="account-card account-danger"><h2>Delete account</h2>
    <p class="caption">This permanently erases your teams, matches and results, and signs you out everywhere. It cannot be undone. Download a backup first if you want a copy.</p>
    <form id="delete-account" onsubmit="return accountDelete(event)"><label for="delete-email">Type your email to confirm</label><input id="delete-email" type="email" autocomplete="off" autocapitalize="none" spellcheck="false" required>
      <p id="delete-error" class="login-error" role="alert"></p><button type="submit" class="danger">Delete account permanently</button></form></section>`;
}
async function accountDelete(e){
  e.preventDefault();const button=e.target.querySelector('[type=submit]');button.disabled=true;
  try{
    const reply=await api('account/delete',{email:document.getElementById('delete-email').value});
    clearBrowserData();draft=null;
    $('#app').innerHTML=`<main class="auth"><h1>Account deleted</h1><p>Your tournament data has been erased.${reply.loginRemoved?'':' Your sign-in details are still held; ask us to remove them.'}</p><button type="button" onclick="location.reload()">Done</button></main>`;
  }catch(error){document.getElementById('delete-error').textContent=error.message;button.disabled=false;}
  return false;
}
function clearBrowserData(){
  try{Object.keys(localStorage).filter(k=>k.startsWith('ffk-')).forEach(k=>localStorage.removeItem(k));}catch{}
  try{indexedDB.deleteDatabase('ffk-reviewed-ocr');}catch{}
}

function accountAuth(session){
  // Links from Supabase emails and failed Google sign-ins come back with details after the "#".
  const back=new URLSearchParams(location.hash.slice(1));
  const recovery=back.get('type')==='recovery'?back.get('access_token'):null;
  const notice=back.get('auth_error')||back.get('error_description')||(back.get('type')==='signup'?'Email confirmed. Sign in to continue.':'');
  if(location.hash)history.replaceState(null,'',location.pathname);
  const MODES={
    signin:{title:'Sign in',action:'Sign in',password:'current-password'},
    signup:{title:'Create your account',action:'Create account',password:'new-password'},
    reset:{title:'Reset your password',action:'Send reset link'},
    'new-password':{title:'Choose a new password',action:'Save password',password:'new-password'}
  };
  let email='';
  const show=(mode,message='')=>{
    const m=MODES[mode],link=(to,text)=>`<button type="button" class="account-link" data-mode="${to}">${text}</button>`;
    $('#app').innerHTML=`<main class="auth-shell">
      <section class="auth-hero" aria-label="About ${esc(WarBrand.current.name)}">
        <div class="auth-hero-top"><img src="${WarBrand.current.loginBadge}" width="40" height="40" alt=""><span>${esc(WarBrand.current.name)}</span></div>
        <div class="auth-hero-body">
          <h2>Your Free Fire points table, ready in minutes.</h2>
          <p>Upload the match screenshots. ${esc(WarBrand.current.name)} reads each team's placement and eliminations, you check them, and the standings are ready to post.</p>
          <ul class="auth-points"><li>Reads result screenshots and zip files for you</li><li>Overall and per-match tables in one tap</li><li>Map wheel and live links for your stream</li></ul>
          <p class="auth-pricing">Free to start · Pro from ₹500 for 15 days · <a href="/pricing.html" target="_blank" rel="noopener">Plans and pricing</a></p>
        </div>
      </section>
      <section class="auth-card" aria-labelledby="login-heading">
        <h1 id="login-heading">${m.title}</h1>
        ${session.google&&(mode==='signin'||mode==='signup')?'<a class="account-google" href="/auth/google">Continue with Google</a><p class="account-or">or use your email</p>':''}
        <form id="account-form" novalidate>
          ${mode!=='new-password'?`<div class="auth-field"><label for="account-email" class="field-label">Email</label><input id="account-email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" required value="${esc(email)}"></div>`:''}
          ${m.password?`<div class="auth-field"><label for="account-password" class="field-label">${mode==='signin'?'Password':'Password (at least 10 characters)'}</label><div class="auth-password"><input id="account-password" type="password" autocomplete="${m.password}" autocapitalize="none" autocorrect="off" spellcheck="false" required ${mode==='signin'?'':'minlength="10"'}><button type="button" id="account-show" class="auth-show" aria-pressed="false" aria-controls="account-password">Show</button></div></div>`:''}
          <p id="login-error" class="login-error" role="alert"></p>
          <p class="account-note" role="status">${esc(message)}</p>
          <button class="primary login-submit" type="submit">${m.action}</button>
        </form>
        <p class="account-links">${mode==='signin'?link('signup','Create an account')+link('reset','Forgot password?'):link('signin','Back to sign in')}</p>
        <p class="account-legal">${mode==='signup'?'By creating an account you agree to the <a href="/terms.html" target="_blank" rel="noopener">Terms</a> and <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a>.':'<a href="/pricing.html" target="_blank" rel="noopener">Pricing</a> · <a href="/privacy.html" target="_blank" rel="noopener">Privacy</a> · <a href="/terms.html" target="_blank" rel="noopener">Terms</a> · <a href="/refunds.html" target="_blank" rel="noopener">Refunds</a> · <a href="/contact.html" target="_blank" rel="noopener">Contact</a>'}</p>
      </section></main>`;
    const form=$('#account-form'),submit=form.querySelector('[type=submit]'),field=$('#account-password');
    document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{email=$('#account-email')?.value||email;show(b.dataset.mode);});
    if(field)$('#account-show').onclick=e=>{const on=field.type==='password';field.type=on?'text':'password';e.currentTarget.textContent=on?'Hide':'Show';e.currentTarget.setAttribute('aria-pressed',String(on));};
    form.onsubmit=async e=>{
      e.preventDefault();$('#login-error').textContent='';
      if(!form.reportValidity())return;
      email=$('#account-email')?.value.trim()||email;
      submit.disabled=true;
      try{
        const reply=await api('account/'+mode,{email,password:field?.value||'',...(mode==='new-password'?{token:recovery}:{})});
        if(mode==='signin')return await init();
        show('signin',reply.message);
      }catch(error){$('#login-error').textContent=error.message;submit.disabled=false;}
    };
  };
  show(recovery?'new-password':'signin',notice);
}
