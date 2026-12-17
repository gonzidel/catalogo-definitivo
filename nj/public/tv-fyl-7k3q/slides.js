/* Pure slide selection. Keep compatible with older TV browsers and Node tests. */
(function (root) {
  "use strict";
  function day(date) {
    var time = new Date(date).getTime();
    // Buenos Aires (UTC-3), independent of the TV's configured timezone/locale.
    return isFinite(time) ? new Date(time - 10800000).toISOString().slice(0, 10) : "";
  }
  function time(value) { return Date.parse(value) || 0; }
  function image(row) {
    return row["Imagen Principal"] || row["Imagen 1"] || row["Imagen 2"] || row["Imagen 3"];
  }
  function promo(row) {
    return /^(2x1|2x\$\d+(?:\.\d+)?)$/.test(row.PromoActiva) ? row.PromoActiva : "";
  }
  function price(row) {
    return Number(row.OfertaActiva ? row.PrecioOferta : row.Precio);
  }
  function groups(rows) {
    var index = Object.create(null), cards = [];
    rows.forEach(function (row) {
      var key = row.Articulo;
      if (!index[key]) {
        index[key] = [];
        cards.push(index[key]);
      }
      if (!index[key].some(function (r) { return r.Color === row.Color; })) index[key].push(row);
    });
    return cards;
  }
  function build(rows, today) {
    var slides = [], banners = [], seen = Object.create(null);
    var valid = rows.filter(function (row) {
      return row.Articulo && image(row) && price(row) > 0 && isFinite(price(row));
    });
    var published = groups(valid.filter(function (row) {
      return row.FechaPublicacion && day(row.FechaPublicacion) === today;
    }).sort(function (a, b) { return time(b.FechaPublicacion) - time(a.FechaPublicacion); }));
    var deals = valid.filter(function (r) { return r.OfertaActiva || promo(r); })
      .sort(function (a, b) {
        return time(b.OfferCreatedAt) - time(a.OfferCreatedAt) ||
          time(b.FechaPublicacion) - time(a.FechaPublicacion);
      });
    rows.forEach(function (row) {
      var id = row.OfferCampaignId || row.OfferImageUrl;
      if (row.OfertaActiva && row.OfferImageUrl && !seen[id]) {
        seen[id] = true;
        banners.push(row);
      }
    });
    // Reserve the first four positions for promos, then newest
    // discounts. Fill unused positions from either list without duplicates.
    var promos = groups(deals.filter(promo));
    var offers = groups(deals.filter(function (r) { return r.OfertaActiva && !promo(r); }));
    var specials = [], used = Object.create(null);
    promos.slice(0, 4).concat(offers, promos.slice(4)).forEach(function (card) {
      var key = card[0].Articulo;
      if (!used[key] && specials.length < 9) {
        specials.push(card);
        used[key] = true;
      }
    });
    var count = Math.ceil(published.length / 9);
    for (var i = 0; i < count; i++) {
      // Prefer a featured card and two complete rows. Keep the last
      // page large enough to avoid a page with just one or two items.
      var remaining = count - i - 1;
      var size = published.length;
      if (remaining) {
        var capacity = published.length - 7 * remaining;
        size = capacity >= 9 ? 9 : capacity >= 6 ? 7 : 5;
      }
      slides.push({ cards: published.splice(0, size) });
    }
    if (specials.length) slides.splice(Math.min(3, count), 0, { sale: true, cards: specials });
    while (banners.length) slides.push({ banners: banners.splice(0, 3) });
    return slides;
  }
  root.FylSlides = { day: day, build: build, image: image, price: price, promo: promo };
})(typeof module === "object" ? module.exports : window);
