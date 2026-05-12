/**
 * GET /widget.js
 *
 * Single-tag JavaScript loader for the Smart Money Signals embed.
 *
 * Embed pattern (one line, no iframe boilerplate):
 *
 *   <div id="sms-feed"></div>
 *   <script async src="https://smart-money-sol.vercel.app/widget.js"
 *           data-target="#sms-feed"
 *           data-size="standard"
 *           data-theme="dark"></script>
 *
 * Or attach to the script's own location (default):
 *
 *   <script async src="https://smart-money-sol.vercel.app/widget.js"
 *           data-size="compact"></script>
 *
 * data-* options:
 *   target — CSS selector for mount node. If omitted, mounts at the script tag.
 *   size   — compact | standard | tall   (default: standard)
 *   theme  — dark | light                (default: dark)
 *   ref    — referral string, passed to feed URL for attribution
 *   responsive — "1" forces width:100% (useful in fluid containers)
 */
import { NextResponse } from "next/server";

export const dynamic = "force-static";
export const revalidate = 3600;

const SCRIPT = `(function(){
  var BASE = "https://smart-money-sol.vercel.app";
  var SIZES = {
    compact:  { w: 380, h: 480 },
    standard: { w: 520, h: 640 },
    tall:     { w: 420, h: 800 }
  };

  function getScript() {
    var s = document.currentScript;
    if (s) return s;
    var all = document.getElementsByTagName("script");
    for (var i = all.length - 1; i >= 0; i--) {
      if ((all[i].src || "").indexOf("/widget.js") !== -1) return all[i];
    }
    return null;
  }

  function render() {
    var s = getScript();
    if (!s) return;
    var data = s.dataset || {};

    var size = SIZES[(data.size || "standard").toLowerCase()] || SIZES.standard;
    var theme = (data.theme === "light") ? "light" : "dark";
    var ref = data.ref ? encodeURIComponent(data.ref) : "";
    var responsive = data.responsive === "1";

    var src = BASE + "/embed/feed?theme=" + theme + (ref ? "&ref=" + ref : "");

    var iframe = document.createElement("iframe");
    iframe.src = src;
    iframe.width = responsive ? "100%" : String(size.w);
    iframe.height = String(size.h);
    iframe.frameBorder = "0";
    iframe.loading = "lazy";
    iframe.title = "Smart Money Signals · live feed";
    iframe.setAttribute("scrolling", "no");
    iframe.style.cssText = "border:1px solid #2a2a3e;border-radius:16px;display:block;max-width:100%;background:#0a0a14;";

    var mount = null;
    if (data.target) {
      try { mount = document.querySelector(data.target); } catch (e) {}
    }
    if (mount) {
      mount.innerHTML = "";
      mount.appendChild(iframe);
    } else if (s.parentNode) {
      s.parentNode.insertBefore(iframe, s.nextSibling);
    }
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    render();
  } else {
    document.addEventListener("DOMContentLoaded", render);
  }
})();
`;

export async function GET() {
  return new NextResponse(SCRIPT, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
      "Access-Control-Allow-Origin": "*"
    }
  });
}
