import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SPECIAL_BANNER_COLORS,
  normalizeBannerHexColor,
  parseSpecialBannerMeta,
  serializeSpecialBannerMeta,
  specialBannerColorStyle,
} from "./curated-banner-tags";

describe("special banner colors", () => {
  it("normalizes short and long hex", () => {
    assert.equal(normalizeBannerHexColor("#abc"), "#aabbcc");
    assert.equal(normalizeBannerHexColor("3D2B1F"), "#3d2b1f");
    assert.equal(normalizeBannerHexColor("nope"), null);
  });

  it("defaults colors when meta lacks them", () => {
    const meta = parseSpecialBannerMeta(
      JSON.stringify({ overline: "FIESTAS", ctaLabel: "Ver" })
    );
    assert.equal(meta.overline, "FIESTAS");
    assert.equal(meta.bgColor, DEFAULT_SPECIAL_BANNER_COLORS.bgColor);
    assert.equal(meta.accentColor, DEFAULT_SPECIAL_BANNER_COLORS.accentColor);
  });

  it("roundtrips custom colors", () => {
    const json = serializeSpecialBannerMeta({
      overline: "PROMO",
      ctaLabel: "Ir",
      bgColor: "#112233",
      accentColor: "#CD844D",
    });
    const meta = parseSpecialBannerMeta(json);
    assert.equal(meta.bgColor, "#112233");
    assert.equal(meta.accentColor, "#cd844d");
    assert.deepEqual(specialBannerColorStyle(meta), {
      "--csb-bg": "#112233",
      "--csb-accent": "#cd844d",
    });
  });
});
