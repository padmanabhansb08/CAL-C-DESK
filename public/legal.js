// Fills in who runs this War Desk: the support address and, if set, the business name, phone and address
// (CONTACT_EMAIL, BUSINESS_NAME, CONTACT_PHONE, CONTACT_ADDRESS on the server). Rows with nothing to show stay hidden.
fetch('/api/session').then(r=>r.json()).then(({contact,business})=>{
  const b=business||{};
  if(contact){
    document.querySelectorAll('[data-contact]').forEach(n=>{n.textContent=contact;});
    document.querySelectorAll('[data-contact-link]').forEach(a=>{a.href='mailto:'+contact;});
  }
  for(const key of ['business','phone','address']){
    const row=document.querySelector(`[data-row="${key}"]`);
    if(!row) continue;
    const value=b[key];
    if(value){row.querySelector(`[data-${key}]`).textContent=value;row.classList.add('has-value');}
  }
}).catch(()=>{});
