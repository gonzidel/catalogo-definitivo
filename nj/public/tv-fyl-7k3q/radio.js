/* Radio FyL: tracks go straight from eleMusic.fm to the native audio player.
 * Keep only the current queue in memory. Never proxy or save the audio. */
window.createFylRadio = function (initial) {
  "use strict";
  var channels = [
    ["elevator", "Retro Lounge"], ["tropical", "Tropical"],
    ["light-jazz", "Jazz suave"], ["acoustic-guitar", "Acústica"],
    ["soft-piano", "Piano"], ["ambient", "Ambient"]
  ];
  var index = 0;
  channels.forEach(function (channel, i) { if (channel[0] === initial) index = i; });
  var bar = document.getElementById("radio");
  var button = document.getElementById("radio-play");
  var name = document.getElementById("station");
  var audio = new Audio();
  var offsets = {}, queues = {}, wanted = false, version = 0, loading = false;
  var retryAt = 0, timer, watchdog, failures = 0, expires = 0;
  bar.hidden = false;
  audio.preload = "none";

  function status(text) {
    name.textContent = channels[index][1];
    button.textContent = text;
  }
  function stop(text) {
    wanted = false;
    clearTimeout(timer);
    if (!loading) clearTimeout(watchdog);
    audio.pause();
    status(text);
  }
  function retry() {
    clearTimeout(watchdog);
    if (!wanted) return;
    if (++failures > 4) {
      stop("Sin señal · OK para reintentar");
      return;
    }
    status("Reconectando…");
    clearTimeout(timer);
    timer = setTimeout(next, Math.max(3000 * failures, retryAt - Date.now()));
  }
  function play() {
    if (!wanted) return;
    status("Conectando…");
    var token = version;
    clearTimeout(watchdog);
    watchdog = setTimeout(function () {
      if (token === version && wanted) {
        version++;
        audio.pause();
        retry();
      }
    }, 20000);
    var promise = audio.play();
    if (promise) promise.catch(function (error) {
      if (version !== token || !wanted) return;
      if (error.name === "NotAllowedError") stop("OK para escuchar");
      else retry();
    });
  }
  function next() {
    clearTimeout(timer);
    clearTimeout(watchdog);
    loading = false;
    var slug = channels[index][0], token = ++version;
    var queue = queues[slug] || [];
    var track;
    while (queue.length) {
      track = queue.shift();
      if (track.url_expires_at * 1000 <= Date.now() + 60000 || !/^https:\/\//.test(track.url)) continue;
      expires = track.url_expires_at * 1000;
      audio.src = track.url;
      status("OK para escuchar");
      play();
      return;
    }
    if (Date.now() < retryAt) {
      status("Esperando señal…");
      timer = setTimeout(next, retryAt - Date.now());
      return;
    }
    loading = true;
    status("Buscando señal…");
    watchdog = setTimeout(function () {
      if (token !== version) return;
      version++;
      loading = false;
      status("Sin señal · OK para reintentar");
      retry();
    }, 15000);
    fetch("https://elemusic.fm/api/v1/stations/" + slug + "/queue?limit=12&offset=" + (offsets[slug] || 0), {cache:"no-store"})
      .then(function (res) {
        if (res.status === 429) {
          var delay = res.headers.get("Retry-After");
          retryAt = Math.max(Date.now() + 60000, Date.now() + Number(delay) * 1000 || Date.parse(delay) || 0);
        }
        if (!res.ok) throw new Error("Radio " + res.status);
        return res.json();
      })
      .then(function (data) {
        if (token !== version) return;
        if (!data.tracks || !data.tracks.length) throw new Error("Empty station");
        loading = false;
        offsets[slug] = (data.offset + data.tracks.length) % data.total || 0;
        queues[slug] = data.tracks;
        next();
      }).catch(function () {
        if (token !== version) return;
        loading = false;
        clearTimeout(watchdog);
        status("Sin señal · OK para reintentar");
        retry();
      });
  }
  function toggle() {
    if (wanted) {
      stop("OK para reanudar");
      return;
    }
    wanted = true;
    failures = 0;
    if (loading) return;
    if (expires > Date.now() + 60000 && !audio.error && !audio.ended && audio.src) play();
    else next();
  }
  function change(delta) {
    audio.pause();
    expires = failures = 0;
    index = (index + delta + channels.length) % channels.length;
    wanted = true;
    next();
  }
  audio.onplaying = function () {
    if (!wanted) return audio.pause();
    failures = 0;
    clearTimeout(timer);
    clearTimeout(watchdog);
    status("OK para pausar");
  };
  audio.onended = function () { if (wanted) next(); };
  audio.onerror = function () { if (wanted && audio.error) retry(); };
  audio.onwaiting = function () {
    if (!wanted || loading) return;
    clearTimeout(watchdog);
    watchdog = setTimeout(retry, 20000);
  };
  button.onclick = function () { toggle(); this.blur(); };
  document.getElementById("channel-next").onclick = function () { change(1); this.blur(); };
  document.getElementById("channel-prev").onclick = function () { change(-1); this.blur(); };
  next();
  return { toggle:toggle, change:change };
};
