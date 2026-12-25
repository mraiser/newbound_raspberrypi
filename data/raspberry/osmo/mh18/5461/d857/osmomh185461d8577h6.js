var me = this;
var ME = document.getElementById(me.UUID);

// The gauge and the polling live in the library's shared script
// (raspberry/_ASSETS/raspi.js): every Raspberry tile on the page shares one
// request per machine. ME.DATA: {peer?, title?, units? ('c' or 'f'; default
// follows the browser's language: Fahrenheit for en-US, Celsius elsewhere)}.
me.ready = function(){
  function go(){ window.Raspi.tile(ME.querySelector('.raspi-tile'), 'temperature', ME.DATA || {}); }
  if (window.Raspi) return go();
  var s = document.getElementById('raspi-js');
  if (!s) {
    s = document.createElement('script');
    s.id = 'raspi-js';
    s.src = '../app/asset/raspberry/raspi.js?v=1';
    document.head.appendChild(s);
  }
  s.addEventListener('load', go);
};
