// Startup watchdog, deliberately in old-style JS so it runs on any browser.
// Reports script errors to the server log and shows them instead of a blank page.
(function () {
  var errors = [];
  function report(msg) {
    errors.push(msg);
    try {
      var x = new XMLHttpRequest();
      x.open("POST", "/api/client-log", true);
      x.setRequestHeader("Content-Type", "application/json");
      x.setRequestHeader("x-ilx", "1");
      x.send(JSON.stringify({ msg: String(msg).slice(0, 2000), ua: navigator.userAgent, url: location.href }));
    } catch (e) {}
  }
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (t && t !== window && (t.src || t.href)) report("Failed to load " + (t.src || t.href));
    else report((e.message || "error") + " at " + (e.filename || "?") + ":" + (e.lineno || "?") + ":" + (e.colno || "?"));
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    report("Unhandled promise rejection: " + (e.reason && (e.reason.stack || e.reason.message) || e.reason));
  });
  setTimeout(function () {
    var app = document.getElementById("app");
    if (app && !app.firstChild) {
      if (!errors.length) report("App did not start within 6 s (no error caught)");
      var box = document.createElement("div");
      box.className = "boot-fail";
      box.textContent = "iLaTeX could not start in this browser.\n\n" + errors.join("\n") +
        "\n\nBrowser: " + navigator.userAgent + "\n\nThis has been sent to the server log.";
      app.appendChild(box);
    }
  }, 6000);
})();
