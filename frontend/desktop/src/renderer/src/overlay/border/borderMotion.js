/* DO NOT EDIT. JS (Web Animations API) is used on purpose: CSS pause/reduced-motion rules cannot freeze it. */
(function () {
  var rot = function (el, ms, rev) {
    return el.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
      { duration: ms, iterations: Infinity, direction: rev ? 'reverse' : 'normal' });
  };
  var stop = null, hideTimer = null;
  function start(edge, reduced) {
    var list = [];
    if (!reduced) {
      edge.querySelectorAll('.ov-sweep').forEach(function (el) {
        var comet = el.classList.contains('comet'), drift = el.classList.contains('drift');
        list.push(rot(el, comet ? 3600 : drift ? 8000 : 5000, drift));
      });
    }
    var glow = edge.querySelector('.ov-blur.glow');
    if (glow) list.push(glow.animate([{ opacity: .85 }, { opacity: .55 }, { opacity: .85 }],
      { duration: reduced ? 6000 : 3200, iterations: Infinity, easing: 'ease-in-out' }));
    return function () { list.forEach(function (a) { a.cancel(); }); };
  }
  window.ovBorder = {
    show: function (reduced) {
      var e = document.getElementById('ovEdge');
      clearTimeout(hideTimer); e.classList.add('on');
      if (stop) stop(); stop = start(e, !!reduced);
    },
    hide: function () {
      var e = document.getElementById('ovEdge'); e.classList.remove('on');
      hideTimer = setTimeout(function () { if (stop) { stop(); stop = null; } }, 400);
    }
  };
})();

