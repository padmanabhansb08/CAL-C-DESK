// Shows the operator's contact address when the server has one (CONTACT_EMAIL).
fetch('/api/session').then(r=>r.json()).then(({contact})=>{if(contact)document.querySelector('[data-contact]').textContent=contact;}).catch(()=>{});
