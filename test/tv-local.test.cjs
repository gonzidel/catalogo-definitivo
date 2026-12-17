const test = require("node:test");
const assert = require("node:assert/strict");
const { FylSlides: tv } = require("../nj/public/tv-fyl-7k3q/slides.js");

const today = "2026-12-16";
function row(id, extra = {}) {
  return {
    Articulo: String(id), Color: "Rojo", Precio: "20000", "Imagen 1": "a.jpg",
    FechaPublicacion: today + "T13:00:00Z", ...extra,
  };
}

test("Argentina midnight, no fallback to yesterday or another color", () => {
  const old = row(1, {Color:"Azul", FechaPublicacion: "2026-12-16T02:59:59Z"});
  assert.deepEqual(tv.build([old], today), []);
  const last = row(1, {FechaPublicacion: "2026-12-17T02:59:59Z"});
  assert.deepEqual(tv.build([old, last], today)[0].cards, [[last]]);
  assert.equal(tv.day("2026-12-17T03:00:00Z"), "2026-12-17");
});

test("each article appears once, with up to nine per page", () => {
  for (let n = 1; n <= 50; n++) {
    const pages = tv.build(Array.from({length:n}, (_,i) => row(i)), today);
    assert.equal(pages.length, Math.ceil(n / 9));
    assert.ok(pages.every(p => p.cards.length > 0 && p.cards.length <= 9));
    assert.equal(new Set(pages.flatMap(p => p.cards.map(c => c[0].Articulo))).size,n);
  }
});

test("promo first, offers by creation date, not publication; no cross-color price", () => {
  const offers = Array.from({length:12}, (_,i) => row(i, {
    OfertaActiva:true, PrecioOferta:17000, FechaPublicacion:null,
    OfferCreatedAt:new Date(2026,10,i+1).toISOString()
  }));
  const normal = row(11, {Color:"Azul"});
  const promo = row("a", {PromoActiva:"2x$21000", FechaPublicacion:null});
  const [day, sale] = tv.build([normal, ...offers, promo], today);
  assert.deepEqual(day.cards, [[normal]]);
  assert.equal(tv.price(normal),20000);
  assert.equal(tv.price(sale.cards[1][0]),17000);
  assert.deepEqual(sale.cards.map(c=>c[0].Articulo),["a","11","10","9","8","7","6","5","4"]);
});

test("promos leave room for newer offers; only viable cards and unique posters", () => {
  const promos = Array.from({length:10},(_,i)=>row(i,{PromoActiva:"2x1", FechaPublicacion:null}));
  const offer = row("B",{OfertaActiva:true,PrecioOferta:1,OfferImageUrl:"b.jpg",FechaPublicacion:null});
  const pages = tv.build([...promos,offer,offer,row("C",{Precio:0}),row("D",{"Imagen 1":""})],today);
  assert.equal(pages.length,2);
  assert.equal(pages[0].cards[4][0],offer);
  assert.equal(pages[1].banners.length,1);
});

test("music waits for OK, skips a blocked track and respects manual pause", () => {
  const nodes = {music:{insertBefore(){}},status:{}, "music-btn":{}};
  const document = {getElementById:id=>nodes[id],createElement:()=>({})};
  let events, plays = 0, pauses = 0, next, player;
  const window = {location:{origin:"http://localhost"},YT:{
    Player:function (id, options) {
      events=options.events;
      player=this;
      Object.assign(this,{
        getIframe:()=>({}), setVolume(){}, unMute(){}, destroy(){},
        getPlaylist:()=>["a","b"], getPlaylistIndex:()=>0,
        playVideoAt:i=>{next=i;},playVideo:()=>plays++,pauseVideo:()=>pauses++,
      });
    }
  }};
  const src = require("node:fs").readFileSync(require.resolve("../nj/public/tv-fyl-7k3q/music.js"),"utf8");
  require("node:vm").runInNewContext(src,{window,document,setTimeout,clearTimeout});
  const music=window.createTvMusic(()=>{},()=>{});
  music.set("PL_test");
  assert.equal(player,undefined);
  music.toggle();
  events.onReady({target:player});
  assert.equal(plays,1);
  events.onError({data:150,target:player});
  assert.equal(next,1);
  events.onStateChange({data:1});
  music.toggle();
  events.onStateChange({data:2});
  music.set("PL_test");
  assert.equal(pauses,1);
  assert.equal(plays,1);
  music.toggle();
  assert.equal(plays,2);
  music.set("");
  assert.equal(nodes.music.hidden,true);
});
