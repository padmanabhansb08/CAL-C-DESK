/* Two designs: the neutral War Desk everyone gets, and the FFK Prasanth one for its owner's account.
   The server says which ("brand" in its replies); static markup marked data-ffk / data-general follows along. */
(function(root){
  // Weak devices (2 GB or less of memory, 4 or fewer cores, or "save data" on) get a lighter page: no background
  // blur and no looping decoration. Everything still works; it just draws less.
  try{const c=navigator.connection;if((c&&c.saveData)||(navigator.deviceMemory||8)<=2||(navigator.hardwareConcurrency||8)<=4)document.documentElement.classList.add('lite');}catch{}
  const BRANDS={
    general:{key:'general',name:'War Desk',wordmark:'WAR<br>DESK',sub:'TOURNAMENTS',top:'WAR DESK',title:'War Desk',
      tagline:'Results, standings and exports for your Free Fire tournaments.',loginBadge:'assets/desk-logo.svg',avatar:'assets/desk-logo.svg',
      champion:'CHAMPION',teamExample:'For example, Team Phoenix',accent:'#2f6bff',accentDark:'#16327a',
      socials:[]},
    ffk:{key:'ffk',name:'FFK War Desk',wordmark:'FFK<br>PRASANTH',sub:'WAR DESK',top:'FFK WAR DESK',title:'FFK / War Desk',
      tagline:'Results, standings and finals for FFK Prasanth tournaments.',loginBadge:'assets/mascot-badge.webp',avatar:'assets/channel-avatar.jpg',
      champion:'FFK WAR CHAMPION',teamExample:'For example, FFK Phoenix',accent:'#e50914',accentDark:'#8e0a0f',
      socials:[['instagram','https://www.instagram.com/ffk_prasanth/','Instagram'],['youtube','https://www.youtube.com/@FFK_Prasanth','YouTube']]}
  };
  const api={current:BRANDS.general,apply(key){
    api.current=BRANDS[key]||BRANDS.general;
    if(root.document){root.document.documentElement.dataset.brand=api.current.key;
      if(!root.document.body?.dataset.keepTitle)root.document.title=api.current.title;}
    return api.current;
  }};
  root.WarBrand=api;
})(typeof window==='undefined'?globalThis:window);
