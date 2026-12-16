/* The player stays in its own visible area, outside the rotating panels. */
window.createTvMusic = function (resize, notify) {
  "use strict";
  var panel = document.getElementById("music");
  var button = document.getElementById("music-btn");
  var status = document.getElementById("status");
  var playlist = "", player = null, ready = false, wanted = false;
  var loading = false, timeout, generation = 0;

  function message(text) {
    status.textContent = text;
    button.textContent = wanted ? "Pausar música" : "OK · Música";
  }
  function close() {
    generation++;
    clearTimeout(timeout);
    if (player) player.destroy();
    player = null;
    wanted = ready = false;
    panel.hidden = true;
    resize();
  }
  function failed(code) {
    close();
    button.textContent = "YouTube no disponible" + (code ? " (" + code + ")" : "") + " · OK para reintentar";
    notify();
  }
  function blocked() {
    clearTimeout(timeout);
    wanted = false;
    message("OK para reproducir");
  }
  function create() {
    if (!wanted || player) return;
    if (!window.YT || !window.YT.Player) {
      if (loading) return;
      loading = true;
      var script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.onerror = function () { loading = false; if (wanted) failed(); };
      window.onYouTubeIframeAPIReady = function () { loading = false; create(); };
      document.head.appendChild(script);
      return;
    }
    var token = ++generation, skipped = 0;
    var mount = document.createElement("div");
    mount.id = "yt-player";
    var old = document.getElementById("yt-player");
    if (old) old.parentNode.removeChild(old);
    panel.insertBefore(mount, status);
    player = new window.YT.Player("yt-player", {
      playerVars: {
        listType:"playlist", list:playlist, loop:1, autoplay:0,
        playsinline:1, controls:1, fs:0, origin:window.location.origin
      },
      events: {
        onReady:function (event) {
          if (generation !== token) return;
          clearTimeout(timeout);
          ready = true;
          event.target.getIframe().tabIndex = -1;
          if (wanted) {
            event.target.unMute();
            event.target.setVolume(70);
            event.target.playVideo();
          }
        },
        onAutoplayBlocked:function () { if (generation === token) blocked(); },
        onError:function (event) {
          if (generation !== token) return;
          var code = event.data;
          var list = event.target.getPlaylist() || [];
          var pos = event.target.getPlaylistIndex();
          // Do not loop on a missing playlist or a sequence of blocked tracks.
          if (wanted && [100, 101, 150].indexOf(code) >= 0 &&
              pos >= 0 && ++skipped < Math.min(list.length, 5)) {
            message("Buscando el siguiente tema…");
            event.target.playVideoAt((pos + 1) % list.length);
            return;
          }
          failed(code);
        },
        onStateChange:function (event) {
          if (generation !== token) return;
          if (event.data === 1) {
            skipped = 0;
            wanted = true;
            message("OK para pausar");
          } else if (event.data === 2) {
            // Respect an explicit pause, including one made inside YouTube.
            blocked();
          } else if (event.data === 0 && wanted) {
            // Let YouTube advance; only intervene if still ended.
            setTimeout(function () {
              if (generation !== token || !wanted || player.getPlayerState() !== 0) return;
              var list = player.getPlaylist() || [];
              player.playVideoAt((player.getPlaylistIndex() + 1) % (list.length || 1));
            }, 1500);
          }
        }
      }
    });
  }
  function toggle() {
    if (!playlist) return;
    if (wanted) {
      wanted = false;
      if (ready) player.pauseVideo();
      else close();
      message("OK para reanudar");
    } else {
      wanted = true;
      panel.hidden = false;
      resize();
      message("Iniciando música…");
      if (ready) {
        player.unMute();
        player.playVideo();
      } else {
        timeout = setTimeout(function () { loading = false; failed(); }, 20000);
        create();
      }
    }
  }
  button.onclick = function () { toggle(); button.blur(); };
  return {
    toggle:toggle,
    set:function (value) {
      var next = String(value || "").trim();
      if (next === playlist) return;
      var resume = wanted;
      close();
      playlist = next;
      button.hidden = !next;
      message("");
      if (next && resume) toggle();
      else if (next) notify();
    }
  };
};
