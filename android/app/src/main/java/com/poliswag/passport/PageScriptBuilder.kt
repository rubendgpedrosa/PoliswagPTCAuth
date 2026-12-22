package com.poliswag.passport

import android.content.Context
import org.json.JSONObject

object PageScriptBuilder {
    private const val BRIDGE_TOKEN = "__POLISWAG_BRIDGE_NAME__"
    private const val MANUAL_TOKEN = "__POLISWAG_MANUAL__"
    private const val PROXY_CONFIG_TOKEN = "__POLISWAG_PROXY_CONFIG__"
    private const val SCREEN_CONFIG_TOKEN = "__POLISWAG_SCREEN_CONFIG__"
    private const val STORAGE_TOKEN = "__POLISWAG_IMPERVA_STORAGE__"

    @Volatile
    private var cachedTemplate: String? = null

    /**
     * Builds the script injected into the login page. The shared libs, page glue and
     * bridge reference all live inside one closure: nothing is added to the page's
     * window. [bridgeName] is generated per job (and removed from window after it is
     * captured), and [manual] leaves the form to a person.
     */
    fun loadCombinedScript(
        context: Context,
        bridgeName: String,
        manual: Boolean,
        proxyConfigJson: String? = null,
        reese84: String? = null
    ): String {
        val template = template(context)
        val dm = context.applicationContext.resources.displayMetrics
        val density = if (dm.density > 0f) dm.density.toDouble() else 1.0
        val cssWidth = if (dm.widthPixels > 0) Math.round(dm.widthPixels / density).toDouble() else 0.0
        val cssHeight = if (dm.heightPixels > 0) Math.round(dm.heightPixels / density).toDouble() else 0.0
        val screenConfigJson = JSONObject()
            .put("width", cssWidth)
            .put("height", cssHeight)
            .put("availWidth", cssWidth)
            .put("availHeight", cssHeight)
            .put("dpr", density)
            .put("colorDepth", 24)
            .put("pixelDepth", 24)
            .toString()
        val storageScript = if (!reese84.isNullOrEmpty()) {
            // Runs on every page load: keep a newer token that the site has set.
            "(function(){try{if(location.hostname==='access.pokemon.com'&&localStorage.getItem('reese84')===null){" +
                "localStorage.setItem('reese84', ${JSONObject.quote(reese84)});" +
                "}}catch(_){}})();"
        } else {
            ""
        }
        return template
            .replace(BRIDGE_TOKEN, bridgeName)
            .replace(MANUAL_TOKEN, if (manual) "true" else "false")
            .replace(PROXY_CONFIG_TOKEN, proxyConfigJson ?: "null")
            .replace(SCREEN_CONFIG_TOKEN, screenConfigJson)
            .replace(STORAGE_TOKEN, storageScript)
    }

    private fun template(context: Context): String {
        cachedTemplate?.let { return it }
        synchronized(this) {
            cachedTemplate?.let { return it }
            val assets = context.applicationContext.assets
            // The shared libs come from extension/lib (copied into the assets at build
            // time); content_android.js is this app's own glue.
            val pageLogic = assets.open("pageLogic.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
            val inputSim = assets.open("inputSim.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
            val proxyAlign = assets.open("proxy_align.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
            val contentJs = assets.open("content_android.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
            val combined = """
                (function () {
                'use strict';
                var __pwScope = {};
                var self = __pwScope;
                var globalThis = __pwScope;
                var __poliswagProxyConfig = $PROXY_CONFIG_TOKEN;
                __POLISWAG_IMPERVA_STORAGE__
                $pageLogic
                ;
                $inputSim
                ;
                var __pwBridgeName = "$BRIDGE_TOKEN";
                var __poliswagBridge = window[__pwBridgeName];
                var __poliswagBridgeHidden = false;
                try {
                  var __d = Object.getOwnPropertyDescriptor(window, __pwBridgeName);
                  if (__d && __d.configurable) {
                    delete window[__pwBridgeName];
                    __poliswagBridgeHidden = !(__pwBridgeName in window);
                  } else if (__d && __d.writable) {
                    window[__pwBridgeName] = undefined;
                    __poliswagBridgeHidden = window[__pwBridgeName] === undefined;
                  } else if (__d) {
                    Object.defineProperty(window, __pwBridgeName, {
                      value: undefined, configurable: true, enumerable: false, writable: false
                    });
                    __poliswagBridgeHidden = window[__pwBridgeName] === undefined;
                  }
                } catch (_) {}
                // Small compatibility patches applied before the page's own scripts run.
                // Patched functions/getters are dressed as native code so descriptor and
                // Function.prototype.toString checks see normal browser functions.
                var __pwFakeNative = new WeakSet();
                var __pwOrigToString = Function.prototype.toString;
                function __pwNativeLike(fn, name) {
                  try { Object.defineProperty(fn, 'name', { value: name, configurable: true }); } catch (_) {}
                  try { __pwFakeNative.add(fn); } catch (_) {}
                  return fn;
                }
                __pwScope.__nativeLike = __pwNativeLike;
                var __pwFakeToString = __pwNativeLike({
                  toString() {
                    if (__pwFakeNative.has(this)) {
                      var n = this.name || '';
                      return 'function ' + n + '() { [native code] }';
                    }
                    return __pwOrigToString.call(this);
                  }
                }.toString, 'toString');
                try {
                  Object.defineProperty(Function.prototype, 'toString', {
                    value: __pwFakeToString,
                    writable: true,
                    enumerable: false,
                    configurable: true
                  });
                } catch (_) {}
                // WebRTC leak guard: proxied WebView traffic must not expose the real
                // IP through ICE/STUN candidates. Force relay-only ICE with no STUN/TURN
                // servers while keeping a native-looking RTCPeerConnection constructor.
                try {
                  var __pwOrigRTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
                  if (typeof __pwOrigRTC === 'function' && !(__poliswagProxyConfig && __poliswagProxyConfig.exitIp)) {
                    var __pwSafeRTC = __pwNativeLike(function RTCPeerConnection(config) {
                      var safe = {};
                      if (config && typeof config === 'object') {
                        for (var k in config) {
                          if (Object.prototype.hasOwnProperty.call(config, k)) safe[k] = config[k];
                        }
                      }
                      safe.iceServers = [];
                      safe.iceTransportPolicy = 'relay';
                      return new __pwOrigRTC(safe);
                    }, 'RTCPeerConnection');
                    __pwSafeRTC.prototype = __pwOrigRTC.prototype;
                    try {
                      Object.defineProperty(__pwOrigRTC.prototype, 'constructor', {
                        value: __pwSafeRTC,
                        writable: true,
                        configurable: true,
                        enumerable: false
                      });
                    } catch (_) {}
                    try { Object.setPrototypeOf(__pwSafeRTC, __pwOrigRTC); } catch (_) {}
                    var __pwRTCNames = ['RTCPeerConnection', 'webkitRTCPeerConnection'];
                    for (var __pwRi = 0; __pwRi < __pwRTCNames.length; __pwRi++) {
                      var __pwRtcName = __pwRTCNames[__pwRi];
                      if (typeof window[__pwRtcName] === 'function') {
                        Object.defineProperty(window, __pwRtcName, {
                          value: __pwSafeRTC,
                          writable: true,
                          enumerable: true,
                          configurable: true
                        });
                      }
                    }
                  }
                } catch (_) {}
                try {
                  var __pwScreenCfg = $SCREEN_CONFIG_TOKEN;
                  var __pwScreenProto = window.Screen && Screen.prototype;
                  function __pwPatchScreenNumber(prop, value) {
                    try {
                      if (!__pwScreenProto || typeof value !== 'number' || value <= 0) return;
                      var current = window.screen ? window.screen[prop] : undefined;
                      if (typeof current === 'number' && current > 0 && Math.abs(current - value) <= 1) return;
                      var holder = {};
                      Object.defineProperty(holder, prop, {
                        get: function () { return value; },
                        configurable: true
                      });
                      var getter = __pwNativeLike(Object.getOwnPropertyDescriptor(holder, prop).get, 'get ' + prop);
                      Object.defineProperty(__pwScreenProto, prop, {
                        get: getter,
                        set: undefined,
                        enumerable: true,
                        configurable: true
                      });
                    } catch (_) {}
                  }
                  if (__pwScreenCfg && typeof __pwScreenCfg === 'object' && __pwScreenCfg.width > 0) {
                    __pwPatchScreenNumber('width', __pwScreenCfg.width);
                    __pwPatchScreenNumber('height', __pwScreenCfg.height);
                    __pwPatchScreenNumber('availWidth', __pwScreenCfg.availWidth || __pwScreenCfg.width);
                    __pwPatchScreenNumber('availHeight', __pwScreenCfg.availHeight || __pwScreenCfg.height);
                    __pwPatchScreenNumber('colorDepth', __pwScreenCfg.colorDepth || 24);
                    __pwPatchScreenNumber('pixelDepth', __pwScreenCfg.pixelDepth || 24);
                    if (typeof __pwScreenCfg.dpr === 'number' && __pwScreenCfg.dpr > 0 &&
                        (typeof window.devicePixelRatio !== 'number' ||
                         Math.abs(window.devicePixelRatio - __pwScreenCfg.dpr) > 0.05)) {
                      try {
                        var __pwDprHolder = {};
                        Object.defineProperty(__pwDprHolder, 'devicePixelRatio', {
                          get: function () { return __pwScreenCfg.dpr; },
                          configurable: true
                        });
                        var __pwDprGetter = __pwNativeLike(
                          Object.getOwnPropertyDescriptor(__pwDprHolder, 'devicePixelRatio').get,
                          'get devicePixelRatio'
                        );
                        Object.defineProperty(window, 'devicePixelRatio', {
                          get: __pwDprGetter,
                          set: undefined,
                          enumerable: true,
                          configurable: true
                        });
                      } catch (_) {}
                    }
                  }
                } catch (_) {}
                try {
                  if (typeof window.screenX === 'number' && Math.abs(window.screenX) > 0.5) {
                    var __pwScreenXGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                      get screenX() { return 0; }
                    }, 'screenX').get, 'get screenX');
                    Object.defineProperty(window, 'screenX', {
                      get: __pwScreenXGetter,
                      set: undefined,
                      enumerable: true,
                      configurable: true
                    });
                  }
                  if (typeof window.screenY === 'number' && Math.abs(window.screenY) > 0.5) {
                    var __pwScreenYGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                      get screenY() { return 0; }
                    }, 'screenY').get, 'get screenY');
                    Object.defineProperty(window, 'screenY', {
                      get: __pwScreenYGetter,
                      set: undefined,
                      enumerable: true,
                      configurable: true
                    });
                  }
                } catch (_) {}
                try {
                  if (window.outerWidth <= 0 || window.innerWidth > window.outerWidth) {
                    var __pwOuterWidthGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                      get outerWidth() {
                        return Math.max(window.innerWidth || 0, (__pwScreenCfg && __pwScreenCfg.width) || 0, 0);
                      }
                    }, 'outerWidth').get, 'get outerWidth');
                    Object.defineProperty(window, 'outerWidth', {
                      get: __pwOuterWidthGetter,
                      set: undefined,
                      enumerable: true,
                      configurable: true
                    });
                  }
                  if (window.outerHeight <= 0 || window.innerHeight > window.outerHeight) {
                    var __pwOuterHeightGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                      get outerHeight() {
                        return Math.max(window.innerHeight || 0, (__pwScreenCfg && __pwScreenCfg.height) || 0, 0);
                      }
                    }, 'outerHeight').get, 'get outerHeight');
                    Object.defineProperty(window, 'outerHeight', {
                      get: __pwOuterHeightGetter,
                      set: undefined,
                      enumerable: true,
                      configurable: true
                    });
                  }
                } catch (_) {}
                try {
                  if (typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 0 &&
                      typeof window.matchMedia === 'function') {
                    var __pwProbe = window.matchMedia('(pointer: coarse)');
                    if (__pwProbe && __pwProbe.matches === false) {
                      var __pwOrigMatchMedia = window.matchMedia;
                      var __pwMatchMedia = __pwNativeLike({
                        matchMedia(query) {
                          var mql = __pwOrigMatchMedia.call(window, query);
                          try {
                            var q = String(query || '').replace(/\s+/g, '').toLowerCase();
                            if (q === '(pointer:coarse)' || q === '(any-pointer:coarse)' || q === '(hover:none)') {
                              var matchesGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                                get matches() { return true; }
                              }, 'matches').get, 'get matches');
                              Object.defineProperty(mql, 'matches', { get: matchesGetter, configurable: true });
                            }
                          } catch (_) {}
                          return mql;
                        }
                      }.matchMedia, 'matchMedia');
                      Object.defineProperty(window, 'matchMedia', {
                        value: __pwMatchMedia,
                        writable: true,
                        enumerable: true,
                        configurable: true
                      });
                    }
                  }
                } catch (_) {}
                try {
                  if (typeof window.chrome === 'undefined') {
                    var __pwApp = {
                      isInstalled: false,
                      installState: __pwNativeLike({
                        installState(cb) {
                          if (typeof cb === 'function') cb('not_installed');
                          return 'not_installed';
                        }
                      }.installState, 'installState'),
                      runningState: __pwNativeLike({
                        runningState() { return 'cannot_run'; }
                      }.runningState, 'runningState'),
                      getDetails: __pwNativeLike({
                        getDetails() { return null; }
                      }.getDetails, 'getDetails'),
                      getIsInstalled: __pwNativeLike({
                        getIsInstalled() { return false; }
                      }.getIsInstalled, 'getIsInstalled')
                    };
                    var __pwChrome = {
                      app: __pwApp,
                      runtime: {},
                      csi: __pwNativeLike({
                        csi() {
                          return {
                            onloadT: Date.now(),
                            startE: Date.now(),
                            pageT: (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0,
                            tran: 15
                          };
                        }
                      }.csi, 'csi'),
                      loadTimes: __pwNativeLike({
                        loadTimes() {
                          var origin = (typeof performance !== 'undefined' && performance.timeOrigin)
                            ? performance.timeOrigin : Date.now();
                          return {
                            requestTime: origin / 1000,
                            startLoadTime: 0,
                            commitLoadTime: 0,
                            finishDocumentLoadTime: 0,
                            finishLoadTime: 0,
                            firstPaintTime: 0,
                            firstPaintAfterLoadTime: 0,
                            navigationType: 'Other',
                            wasFetchedViaSpdy: true,
                            wasNpnNegotiated: true,
                            npnNegotiatedProtocol: 'h2',
                            wasAlternateProtocolAvailable: false,
                            connectionInfo: 'h2'
                          };
                        }
                      }.loadTimes, 'loadTimes')
                    };
                    Object.defineProperty(window, 'chrome', {
                      value: __pwChrome,
                      configurable: true,
                      enumerable: true,
                      writable: true
                    });
                  }
                } catch (_) {}
                // Repair JavaScript UA-CH values if the WebView's own metadata still
                // exposes Android WebView or non-Chrome fields.
                try {
                  if (typeof navigator !== 'undefined' && navigator.userAgentData) {
                    var __pwUAD = navigator.userAgentData;
                    var __pwUADProto = Object.getPrototypeOf(__pwUAD);
                    var __pwUAMajor = (String(navigator.userAgent || '').match(/Chrome\/(\d+)/) || [])[1] || '0';
                    function __pwBuildBrands(full) {
                      var major = String(full || __pwUAMajor || '0').split('.')[0];
                      var seed = parseInt(major, 10) || 0;
                      var chars = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
                      var gv = ['8', '99', '24'][seed % 3];
                      var gBrand = 'Not' + chars[seed % chars.length] + 'A' + chars[(seed + 1) % chars.length] + 'Brand';
                      var input = [
                        { brand: gBrand, version: gv, full: gv + '.0.0.0' },
                        { brand: 'Chromium', version: major, full: full || (major + '.0.0.0') },
                        { brand: 'Google Chrome', version: major, full: full || (major + '.0.0.0') }
                      ];
                      var orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
                      var order = orders[seed % orders.length];
                      var out = [null, null, null];
                      for (var i = 0; i < 3; i++) out[order[i]] = input[i];
                      return out;
                    }
                    function __pwFixBrands(list, withFull) {
                      if (!Array.isArray(list)) return list;
                      var bad = list.some(function (b) { return b && /Android WebView/i.test(b.brand || ''); }) ||
                        !list.some(function (b) { return b && b.brand === 'Google Chrome'; });
                      if (!bad) return list;
                      var full = '';
                      for (var i = 0; i < list.length; i++) {
                        if (list[i] && list[i].brand === 'Chromium' && list[i].fullVersion) full = list[i].fullVersion;
                      }
                      if (!full) {
                        for (var j = 0; j < list.length; j++) {
                          if (list[j] && list[j].fullVersion) { full = list[j].fullVersion; break; }
                        }
                      }
                      var built = __pwBuildBrands(full);
                      return built.map(function (b) {
                        return withFull
                          ? { brand: b.brand, version: b.version, fullVersion: b.full }
                          : { brand: b.brand, version: b.version };
                      });
                    }
                    try {
                      var __pwBrandsDesc = Object.getOwnPropertyDescriptor(__pwUADProto, 'brands');
                      if (__pwBrandsDesc && typeof __pwBrandsDesc.get === 'function') {
                        var currentBrands = __pwUAD.brands;
                        var badBrands = Array.isArray(currentBrands) &&
                          currentBrands.some(function (b) { return /Android WebView/i.test(b.brand || ''); });
                        if (badBrands) {
                          var __pwOrigBrandsGetter = __pwBrandsDesc.get;
                          var __pwNewBrandsGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                            get brands() {
                              return __pwFixBrands(__pwOrigBrandsGetter.call(this), false);
                            }
                          }, 'brands').get, 'get brands');
                          Object.defineProperty(__pwUADProto, 'brands', {
                            get: __pwNewBrandsGetter,
                            set: undefined,
                            enumerable: true,
                            configurable: true
                          });
                        }
                      }
                    } catch (_) {}
                    try {
                      var __pwMobileDesc = Object.getOwnPropertyDescriptor(__pwUADProto, 'mobile');
                      if (__pwMobileDesc && typeof __pwMobileDesc.get === 'function' && __pwUAD.mobile === false) {
                        var __pwNewMobileGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                          get mobile() { return true; }
                        }, 'mobile').get, 'get mobile');
                        Object.defineProperty(__pwUADProto, 'mobile', {
                          get: __pwNewMobileGetter,
                          set: undefined,
                          enumerable: true,
                          configurable: true
                        });
                      }
                    } catch (_) {}
                    try {
                      var __pwOrigGHEV = __pwUAD.getHighEntropyValues;
                      if (typeof __pwOrigGHEV === 'function') {
                        var __pwNewGHEV = __pwNativeLike({
                          getHighEntropyValues(hints) {
                            var list = Array.isArray(hints) ? hints.slice() : [];
                            return __pwOrigGHEV.call(this, list).then(function (values) {
                              var out = {};
                              for (var k in values) {
                                if (Object.prototype.hasOwnProperty.call(values, k)) out[k] = values[k];
                              }
                              if (out.brands) out.brands = __pwFixBrands(out.brands, false);
                              if (out.fullVersionList) out.fullVersionList = __pwFixBrands(out.fullVersionList, true);
                              if (list.indexOf('architecture') >= 0) out.architecture = '';
                              if (list.indexOf('bitness') >= 0) out.bitness = '';
                              if (list.indexOf('wow64') >= 0) out.wow64 = false;
                              if (list.indexOf('formFactors') >= 0) out.formFactors = ['Mobile'];
                              if (list.indexOf('platformVersion') >= 0 && out.platformVersion) {
                                var pv = String(out.platformVersion).split('.');
                                while (pv.length < 3) pv.push('0');
                                out.platformVersion = pv.slice(0, 3).join('.');
                              }
                              return out;
                            });
                          }
                        }.getHighEntropyValues, 'getHighEntropyValues');
                        Object.defineProperty(__pwUADProto, 'getHighEntropyValues', {
                          value: __pwNewGHEV,
                          writable: true,
                          enumerable: true,
                          configurable: true
                        });
                      }
                    } catch (_) {}
                  }
                } catch (_) {}
                try {
                  if (navigator.webdriver) {
                    var __pwWebdriverGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                      get webdriver() { return false; }
                    }, 'webdriver').get, 'get webdriver');
                    Object.defineProperty(Navigator.prototype, 'webdriver', {
                      get: __pwWebdriverGetter,
                      set: undefined,
                      enumerable: true,
                      configurable: true
                    });
                  }
                } catch (_) {}
                try {
                  if (document.visibilityState !== 'visible' || document.hidden) {
                    var __pwVisibilityGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                      get visibilityState() { return 'visible'; }
                    }, 'visibilityState').get, 'get visibilityState');
                    var __pwHiddenGetter = __pwNativeLike(Object.getOwnPropertyDescriptor({
                      get hidden() { return false; }
                    }, 'hidden').get, 'get hidden');
                    Object.defineProperty(Document.prototype, 'visibilityState', {
                      get: __pwVisibilityGetter,
                      set: undefined,
                      enumerable: true,
                      configurable: true
                    });
                    Object.defineProperty(Document.prototype, 'hidden', {
                      get: __pwHiddenGetter,
                      set: undefined,
                      enumerable: true,
                      configurable: true
                    });
                  }
                } catch (_) {}
                try {
                  var __pwOrigHasFocus = Document.prototype.hasFocus;
                  var __pwNeedsHasFocus = false;
                  try { __pwNeedsHasFocus = !__pwOrigHasFocus.call(document); } catch (_) { __pwNeedsHasFocus = true; }
                  if (__pwNeedsHasFocus) {
                    var __pwHasFocus = __pwNativeLike({
                      hasFocus() {
                        try {
                          if (__pwOrigHasFocus && __pwOrigHasFocus.call(this)) return true;
                        } catch (_) {}
                        return true;
                      }
                    }.hasFocus, 'hasFocus');
                    Object.defineProperty(Document.prototype, 'hasFocus', {
                      value: __pwHasFocus,
                      enumerable: true,
                      writable: true,
                      configurable: true
                    });
                  }
                } catch (_) {}
                // Timezone/WebRTC alignment with the proxy's real exit. Runs before the
                // page's own scripts; when no exit was found the relay-only guard above
                // stays in place instead.
                $proxyAlign
                try {
                  if (__pwScope.proxyAlign && __poliswagProxyConfig) {
                    __pwScope.proxyAlign.installProxyShim(__poliswagProxyConfig);
                  }
                } catch (_) {}
                var __poliswagManual = $MANUAL_TOKEN;
                $contentJs
                })();
            """.trimIndent()
            cachedTemplate = combined
            return combined
        }
    }
}
