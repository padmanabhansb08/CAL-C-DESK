/* Boot: every page renderer above is registered; start the desk. */
init().then(()=>{if(document.querySelector('.shell'))warmModules();});
