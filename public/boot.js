// Classic (non-module) script: if the Firebase SDK can't load (offline, blocked CDN), say so
// instead of sitting on "Loading…" forever. app.js sets window.__cfpBooted once it is running.
setTimeout(function(){
  if(!window.__cfpBooted){
    var b = document.getElementById('statusBanner');
    b.className = 'banner closed'; b.textContent = 'Could not load the pool. Check your connection and refresh the page.';
  }
}, 12000);
