// Fixed, hand-labeled requests. Resolve every hostname to the loopback server.
export const fixtures = [
  ["news", "securepubads.g.doubleclick.net/tag/js/gpt.js", "www.google-analytics.com/analytics.js", "adsbygoogle"],
  ["shop", "pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "static.hotjar.com/c/hotjar-1234.js", "advertisement"],
  ["search", "www.googleadservices.com/pagead/conversion.js", "cdn.segment.com/analytics.js/v1/test/analytics.min.js", "ad-container"],
  ["video", "ads.yahoo.com/banner.js", "bat.bing.com/bat.js", "ad-wrapper"],
  ["feed", "ads.pubmatic.com/AdServer/js/showad.js", "connect.facebook.net/en_US/fbevents.js", "ad-banner"],
  ["clean", null, null, null],
];

export const heldOut = [
  ["travel", "ads.rubiconproject.com/ad.js", "www.clarity.ms/tag/local.js", "adbox"],
  ["sports", "ad.doubleclick.net/ddm/ad.js", "pixel.quantserve.com/quant.js", "ad-unit"],
  ["magazine", "ads.criteo.com/display.js", "cdn.mxpnl.com/libs/mixpanel-2-latest.min.js", "advertising"],
];
