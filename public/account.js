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

// The signed-in account: who it is, the two policies, and deleting it for good.
function openAccount(){
  modal(`<div class="panel-head"><h2>Account</h2><button type="button" onclick="closeModal()">Close</button></div>
    <p>Signed in as <strong>${esc(window.accountEmail)}</strong></p><p class="account-legal"><a href="/privacy.html" target="_blank" rel="noopener">Privacy</a> · <a href="/terms.html" target="_blank" rel="noopener">Terms</a></p>
    <details class="account-delete"><summary>Delete my account</summary>
      <p>This permanently erases your teams, matches and results, and signs you out everywhere. It cannot be undone. To keep a copy, download a backup first.</p>
      <form id="delete-account"><label for="delete-email">Type your email to confirm</label><input id="delete-email" type="email" autocomplete="off" autocapitalize="none" spellcheck="false" required>
        <p id="delete-error" class="login-error" role="alert"></p><button type="submit" class="danger">Delete account permanently</button></form></details>`);
  $('#delete-account').onsubmit=async e=>{
    e.preventDefault();const button=e.target.querySelector('[type=submit]');button.disabled=true;
    try{
      const reply=await api('account/delete',{email:$('#delete-email').value});
      clearBrowserData();draft=null;
      closeModal();
      $('#app').innerHTML=`<main class="auth"><h1>Account deleted</h1><p>Your tournament data has been erased.${reply.loginRemoved?'':' Your sign-in details are still held; ask us to remove them.'}</p><button type="button" onclick="location.reload()">Done</button></main>`;
    }catch(error){$('#delete-error').textContent=error.message;button.disabled=false;}
  };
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
    $('#app').innerHTML=`<main class="login">
      <section class="login-brand"><img class="login-badge" src="${WarBrand.current.loginBadge}" alt="" width="508" height="424"><p class="login-wordmark">${WarBrand.current.name}</p><p class="login-tagline">${WarBrand.current.tagline}</p></section>
      <section class="login-panel" aria-labelledby="login-heading">
        <h1 id="login-heading">${m.title}</h1>
        ${session.google&&(mode==='signin'||mode==='signup')?'<a class="account-google" href="/auth/google">Continue with Google</a><p class="account-or">or use your email</p>':''}
        <form id="account-form" novalidate>
          ${mode!=='new-password'?`<label for="account-email" class="field-label">Email</label><input id="account-email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" required value="${esc(email)}">`:''}
          ${m.password?`<label for="account-password" class="field-label">${mode==='signin'?'Password':'Password (at least 10 characters)'}</label><input id="account-password" type="password" autocomplete="${m.password}" autocapitalize="none" autocorrect="off" spellcheck="false" required ${mode==='signin'?'':'minlength="10"'}><label class="account-show"><input type="checkbox" id="account-show"> Show password</label>`:''}
          <p id="login-error" class="login-error" role="alert"></p>
          <p class="account-note" role="status">${esc(message)}</p>
          ${mode==='signup'?'<p class="account-legal">By creating an account you agree to the <a href="/terms.html" target="_blank" rel="noopener">Terms</a> and <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a>.</p>':''}
          <button class="primary login-submit" type="submit">${m.action}</button>
        </form>
        <p class="account-links">${mode==='signin'?link('signup','Create an account')+link('reset','Forgot password?'):link('signin','Back to sign in')}</p>
        <p class="account-legal"><a href="/privacy.html" target="_blank" rel="noopener">Privacy</a> · <a href="/terms.html" target="_blank" rel="noopener">Terms</a></p>
      </section></main>`;
    const form=$('#account-form'),submit=form.querySelector('[type=submit]'),field=$('#account-password');
    document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{email=$('#account-email')?.value||email;show(b.dataset.mode);});
    if(field)$('#account-show').onchange=e=>{field.type=e.target.checked?'text':'password';};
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
