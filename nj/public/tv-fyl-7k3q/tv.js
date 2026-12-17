/* FyL Local TV — grilla multi-producto, ES5-safe (no ?. / ??) */
(function () {
  "use strict";

  var CLOUD_NAME = "dnuedzuzm";

  /** Prefijo /nj cuando la app corre bajo /nj */
  function apiBase() {
    var path = window.location.pathname || "";
    if (path.indexOf("/nj/") === 0 || path === "/nj") return "/nj";
    return "";
  }

  var THEMES = ["warm", "dark", "cream"];
  var THEME_STORAGE_KEY = "fyl_tv_theme";

  function getQueryParam(name) {
    var search = window.location.search || "";
    var match = search.match(new RegExp("[?&]" + name + "=([^&]*)"));
    return match ? decodeURIComponent(match[1].replace(/\+/g, " ")) : "";
  }

  function formatCurrency(n) {
    var num = Number(n);
    if (!isFinite(num)) return "N/A";
    try {
      return (
        "$" +
        num.toLocaleString("es-AR", {
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        })
      );
    } catch (e) {
      return "$" + Math.round(num);
    }
  }

  function withCloudinaryTransform(src, transform) {
    if (!src || typeof src !== "string") return "";
    var clean = src.indexOf("//") === 0 ? "https:" + src : src;
    if (clean.indexOf("res.cloudinary.com") === -1) return clean;
    return clean.replace("/upload/", "/upload/" + transform + "/");
  }

  function resolveImage(img, width) {
    var transform =
      width >= 900 ? "t_fyl_pdp/f_auto/q_auto" : "t_fyl_card/f_auto/q_auto";
    if (!img) return "";
    if (typeof img === "string") {
      if (img.indexOf("res.cloudinary.com") !== -1) {
        return withCloudinaryTransform(img, transform);
      }
      if (img.indexOf("http") === 0 || img.indexOf("//") === 0) return img;
      return (
        "https://res.cloudinary.com/" +
        CLOUD_NAME +
        "/image/upload/" +
        transform +
        "/" +
        img
      );
    }
    if (img.public_id) {
      return (
        "https://res.cloudinary.com/" +
        CLOUD_NAME +
        "/image/upload/" +
        transform +
        "/" +
        img.public_id
      );
    }
    var url = img.url || img.secure_url || "";
    if (url.indexOf("res.cloudinary.com") !== -1) {
      return withCloudinaryTransform(url, transform);
    }
    return url;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function apiGet(path) {
    var url = apiBase() + path;
    return fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          throw new Error("HTTP " + res.status + ": " + t);
        });
      }
      return res.json();
    });
  }

  function applyTheme(theme) {
    if (THEMES.indexOf(theme) === -1) theme = "warm";
    state.theme = theme;
    document.body.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch (e) {}
    if (els.themeBtn) {
      var labels = { warm: "Fondo cálido", dark: "Fondo oscuro", cream: "Fondo claro" };
      els.themeBtn.textContent = labels[theme] || "Fondo";
    }
  }

  function cycleTheme() {
    var idx = THEMES.indexOf(state.theme);
    var next = THEMES[(idx + 1) % THEMES.length];
    applyTheme(next);
  }

  function initTheme() {
    var saved = "";
    try {
      saved = localStorage.getItem(THEME_STORAGE_KEY) || "";
    } catch (e) {}
    var fromQuery = getQueryParam("theme");
    applyTheme(fromQuery || saved || "warm");
    if (els.themeBtn) {
      els.themeBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        cycleTheme();
        els.themeBtn.blur();
      });
    }
  }

  /* ——— Render ——— */
  function scheduleNightlyReload() {
    function msUntilNight() {
      var now = new Date();
      var target = new Date(now.getTime());
      target.setHours(3, 15, 0, 0);
      if (target <= now) target.setDate(target.getDate() + 1);
      return target - now;
    }
    setTimeout(function () {
      window.location.reload();
    }, msUntilNight());
  }

  /* TV controls and local rendering */
  var stage = document.getElementById("tv-stage");
  var controls = document.getElementById("controls");
  var els = { themeBtn: document.getElementById("theme-btn") };
  var state = { theme:"warm" };
  var logic = window.FylSlides;
  var offsets = Object.create(null);
  var day = logic.day(Date.now()), slides = [], index = 0;
  var timer, colors, hideControls, request = 0, lastRows = "";
  var logo = '<img src="/logo.png" alt="FyL Moda">';

  function fit() {
    var available = window.innerWidth - document.getElementById("music").offsetWidth;
    var height = innerHeight - document.getElementById("radio").offsetHeight;
    var scale = Math.min(available / innerWidth, height / (innerWidth * 9 / 16));
    var shift = Math.floor(Date.now() / 60000) % 3 - 1;
    stage.style.left = ((available - innerWidth * scale) / 2 + shift) + "px";
    stage.style.top = ((height - innerWidth * scale * 9 / 16) / 2 - shift) + "px";
    stage.style.transform = "scale(" + scale + ")";
  }
  function notify() {
    controls.classList.add("visible");
    clearTimeout(hideControls);
    hideControls = setTimeout(function () { controls.classList.remove("visible"); }, 5000);
  }
  var radio = getQueryParam("radio");
  var music = radio ? window.createFylRadio(radio) : window.createTvMusic(fit, notify);

  function label(row, length) {
    var text = String(row.Descripcion || "").trim().split(/[.\n]/)[0].trim();
    if (text.length > length) {
      text = text.slice(0, length + 1).replace(/\s+\S*$/, "").replace(/\s+(de|con|y|para|en|del|a|por)$/i, "");
    }
    return escapeHtml(text || "Art. " + row.Articulo);
  }
  function card(row, pos, sale, balanced) {
    var hero = pos === 0 && !balanced, promo = logic.promo(row);
    var deal = promo || row.OfertaActiva;
    var amount = formatCurrency(logic.price(row));
    if (promo) amount = promo === "2x1" ? "2×1" : "2× " + formatCurrency(promo.slice(3));
    var tag = "";
    if (!sale) tag = promo ? "PROMO" : deal ? "OFERTA" : hero ? "PUBLICADOS HOY" : "";
    var src = logic.image(row);
    var raw = typeof src === "string" && /^https:\/\//.test(src) ? src : "";
    var image = '<img src="' + escapeHtml(resolveImage(src, hero ? 1000 : 400)) +
      '" data-original="' + escapeHtml(raw) + '" alt="' + escapeHtml(row.Articulo + " · " + row.Color) + '">';
    var name = "<em>" + label(row, hero ? 24 : pos < 4 ? 22 : 19) + "</em>";
    var before = hero && row.OfertaActiva && !promo && Number(row.Precio) > logic.price(row)
      ? "<s>" + formatCurrency(row.Precio) + "</s>" : "";
    var badge = tag ? '<span class="tag">' + tag + "</span>" : "";
    var content = name + "<div>" + (hero ? "" : badge) + before + amount + "</div>";
    if (hero && !sale) content = logo + "<div>" + content + "</div>";
    return '<figure class="' + (deal ? "deal" : "") + (promo ? " promo" : "") + '">' +
      '<div class="photo">' + image + "</div>" + (hero ? badge : "") +
      "<figcaption>" + content + "</figcaption></figure>";
  }

  function render(slide, animate) {
    var panel = document.createElement("section");
    var round = 0;
    clearInterval(colors);
    if (!slide) {
      panel.className = "idle";
      panel.innerHTML = logo;
    } else if (slide.banners) {
      panel.className = "banners";
      panel.innerHTML = slide.banners.map(function (r) {
        return '<img src="' + escapeHtml(r.OfferImageUrl) + '" alt="' + escapeHtml(r.OfferTitle || "Ofertas") + '">';
      }).join("");
    } else {
      var cards = slide.cards.slice();
      var balanced = cards.length === 8 || cards.length === 6;
      var heading = slide.sale ? "<header>" + logo + (cards.some(function (c) {
        return logic.promo(c[0]);
      }) ? "PROMOS Y OFERTAS" : "OFERTAS") + "</header>" : balanced ? "<header>" + logo + "PUBLICADOS HOY</header>" : "";
      panel.className = (slide.sale ? "sale " : "") + (cards.length < 5 ? "sparse" : "");
      panel.setAttribute("data-count", cards.length);
      if (balanced) panel.classList.add("balanced");
      var tiles = cards.map(function (group, i) {
        var key = group[0].Articulo;
        var offset = slide.sale ? 0 : (offsets[key] || 0) % group.length;
        if (!slide.sale) offsets[key] = offset + 4;
        cards[i] = group.slice(offset).concat(group.slice(0, offset));
        return card(cards[i][0], i, slide.sale, balanced);
      });
      var lead = balanced || cards.length < 5 ? "" : tiles.shift();
      var cut = tiles.length / 2;
      panel.innerHTML = heading + (cards.length < 5 ? tiles.join("") :
        lead + '<article><div class="row">' + tiles.slice(0, cut).join("") +
        '</div><div class="row">' + tiles.slice(cut).join("") + "</div></article>");
      var figures = panel.getElementsByTagName("figure");
      for (var i = 0; i < figures.length; i++) figures[i].style.animationDelay = i * 48 + "ms";
      colors = setInterval(function () {
        round++;
        cards.forEach(function (group, pos) {
          if (group.length < 2) return;
          var next = group[round % group.length];
          var box = document.createElement("div");
          box.innerHTML = card(next, pos, slide.sale, balanced);
          var tile = box.firstChild;
          var img = tile.querySelector("img");
          function swap() {
            if (panel === stage.lastChild && group[round % group.length] === next) {
              panel.classList.remove("enter");
              figures[pos].parentNode.replaceChild(tile, figures[pos]);
            }
          }
          if (img.complete && img.naturalWidth) swap();
          else img.onload = swap;
        });
      }, 3500);
    }
    while (stage.childElementCount > 1) stage.removeChild(stage.firstChild);
    var old = stage.firstChild;
    if (animate) panel.classList.add("enter");
    stage.appendChild(panel);
    if (old) setTimeout(function () { if (old.parentNode) old.parentNode.removeChild(old); }, 1200);
  }

  function move(delta) {
    clearTimeout(timer);
    if (!slides.length) { render(null, false); return; }
    index = (index + delta + slides.length) % slides.length;
    render(slides[index], slides.length > 1);
    if (slides.length > 1) timer = setTimeout(function () { move(1); }, 12000);
    var next = slides[(index + 1) % slides.length];
    (next.cards || []).forEach(function (group, i) {
      var img = new Image();
      img.src = resolveImage(logic.image(group[0]), i ? 400 : 1000);
    });
  }

  function refresh() {
    var token = ++request;
    var pl = getQueryParam("pl");
    if (!radio) {
      if (pl) music.set(pl);
      else apiGet("/api/tv/settings").then(function (data) {
        if (token === request) music.set(data.youtube_playlist_id);
      }).catch(function (error) { console.warn("[tv] settings", error); });
    }
    apiGet("/api/tv/catalog").then(function (rows) {
      if (token !== request || !Array.isArray(rows)) return;
      var signature = JSON.stringify(rows);
      if (lastRows === signature) return;
      slides = logic.build(rows, day);
      lastRows = signature;
      if (index >= slides.length) index = 0;
      move(0);
    }).catch(function (error) { console.warn("[tv] catalog", error); });
  }

  function keydown(e) {
    var key = e.key, code = e.keyCode || e.which;
    if (radio && (key === "ArrowUp" || code === 38 || key === "ArrowDown" || code === 40)) {
      if (!e.repeat) music.change(key === "ArrowUp" || code === 38 ? 1 : -1);
    } else if (key === "ArrowLeft" || code === 37 || code === 412) move(-1);
    else if (key === "ArrowRight" || code === 39 || code === 417) move(1);
    else if (key === "Enter" || key === " " || code === 13 || code === 32 || code === 10252) {
      if (e.target === els.themeBtn || (radio && e.target.closest && e.target.closest("#radio"))) return;
      if (!e.repeat) music.toggle();
    } else if (code === 84) { cycleTheme(); notify(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  stage.addEventListener("error", function (e) {
    var img = e.target, original = img.getAttribute("data-original");
    if (original && img.src !== original) img.src = original;
  }, true);
  initTheme();
  window.addEventListener("resize", fit);
  document.addEventListener("mousemove", notify);
  document.addEventListener("keydown", keydown, true);
  fit();
  refresh();
  setInterval(refresh, 5 * 60000);
  setInterval(function () {
    fit();
    var today = logic.day(Date.now());
    if (today !== day) {
      day = today;
      offsets = Object.create(null);
      lastRows = "";
      slides = [];
      move(0);
      refresh();
    }
  }, 10000);
  scheduleNightlyReload();
})();
