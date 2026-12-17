/* player-save.js: player accounts, cloud saves and leaderboards for the games site.
   Loaded in <head> of every game (before the game's own scripts) and on the hub.
   - Games keep using localStorage as before. When a player is chosen, each game's save key is
     quietly redirected to that player's own copy, and changes are copied to Firebase.
   - Talks to Firebase through its REST endpoints (no SDK download needed).
   - Without window.PS_CONFIG (no Firebase project yet) it does nothing, so games work as today.
   Globals set by the site build: PS_CONFIG {apiKey, projectId, admins[], emu?}, PS_GAMES {slug: {...}}, PS_SLUG. */
(function () {
  'use strict';
  var CFG = window.PS_CONFIG || null;
  var GAMES = window.PS_GAMES || {};
  var SLUG = window.PS_SLUG || null;
  var ADMIN = !!window.PS_ADMIN;
  var HUB = !SLUG && !ADMIN;
  var ROOT = HUB ? './' : '../';
  var LS;
  try { LS = window.localStorage; } catch (e) { return; }
  if (!LS) return;
  var P = Storage.prototype, rawGet = P.getItem, rawSet = P.setItem, rawRemove = P.removeItem;
  function lget(k) { try { return rawGet.call(LS, k); } catch (e) { return null; } }
  function lset(k, v) { try { rawSet.call(LS, k, v); return true; } catch (e) { return false; } }
  function ldel(k) { try { rawRemove.call(LS, k); } catch (e) {} }
  function jget(k, d) { try { var v = JSON.parse(lget(k)); return v == null ? d : v; } catch (e) { return d; } }
  function jset(k, v) { lset(k, JSON.stringify(v)); }
  function now() { return Date.now(); }
  function rid(n) { var s = '', a = 'abcdefghijkmnopqrstuvwxyz23456789'; for (var i = 0; i < (n || 8); i++) s += a[Math.floor(Math.random() * a.length)]; return s; }

  /* ------------------------------------------------------------------ state */
  // ps.state = {auth:{uid,idToken,refreshToken,exp,login,kind}, pid, profiles:{pid:{tag,icon,kid,boards}}}
  var ST = jget('ps.state', {});
  function saveST() { jset('ps.state', ST); }
  var DEV = lget('ps.device'); if (!DEV) { DEV = rid(10); lset('ps.device', DEV); }
  var KEYS = {}; // save key -> slug
  Object.keys(GAMES).forEach(function (s) { if (GAMES[s].key) KEYS[GAMES[s].key] = s; });
  function signedIn() { return !!(CFG && ST.auth && ST.auth.uid); }
  function player() { return signedIn() && ST.pid && ST.profiles && ST.profiles[ST.pid] ? ST.profiles[ST.pid] : null; }
  function nsKey(k, pid) { return 'ps:' + ST.auth.uid + ':' + (pid || ST.pid) + ':' + k; }
  function active() { return !!player(); }

  /* ---------------------------------------------- localStorage redirection */
  // Only the games' own save keys are redirected, and only while a player is chosen.
  P.getItem = function (k) {
    if (this === LS && KEYS[k] && active()) return rawGet.call(this, nsKey(k));
    return rawGet.apply(this, arguments);
  };
  P.setItem = function (k, v) {
    if (this === LS && KEYS[k] && active()) {
      var nk = nsKey(k), old = rawGet.call(this, nk);
      rawSet.call(this, nk, v);
      if (old !== String(v)) changed(k, String(v));
      return;
    }
    return rawSet.apply(this, arguments);
  };
  P.removeItem = function (k) {
    if (this === LS && KEYS[k] && active()) { rawRemove.call(this, nsKey(k)); changed(k, null); return; }
    return rawRemove.apply(this, arguments);
  };

  // meta per save: {t: last local change, s: cloud time we last matched, d: unsynced change}
  function metaKey(k, pid) { return nsKey(k, pid) + '#m'; }
  function getMeta(k, pid) { return jget(metaKey(k, pid), { t: 0, s: 0, d: false }); }
  function setMeta(k, m, pid) { jset(metaKey(k, pid), m); }
  var blocked = {}; // keys waiting on "newer progress" choice: don't upload over the cloud copy
  function changed(k, v) {
    var m = getMeta(k); m.t = now(); m.d = true; setMeta(k, m);
    trackEarned(k, v);
    schedule();
  }

  /* ------------------------------------------------------------ network */
  var EMU = CFG && CFG.emu; // {auth:'http://127.0.0.1:9099', fs:'http://127.0.0.1:8080'} for local testing
  function authUrl(path) { return (EMU ? EMU.auth + '/' : 'https://') + 'identitytoolkit.googleapis.com/v1/' + path + '?key=' + CFG.apiKey; }
  function tokenUrl() { return (EMU ? EMU.auth + '/' : 'https://') + 'securetoken.googleapis.com/v1/token?key=' + CFG.apiKey; }
  function docsRoot() { return 'projects/' + CFG.projectId + '/databases/(default)/documents'; }
  function fsUrl(path) { return (EMU ? EMU.fs : 'https://firestore.googleapis.com') + '/v1/' + docsRoot() + (path ? '/' + path : ''); }
  function PSErr(code, msg) { var e = new Error(msg || code); e.code = code; return e; }

  function post(url, body, headers, keepalive) {
    return fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: JSON.stringify(body), keepalive: !!keepalive })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw PSErr((j.error && j.error.message) || ('HTTP' + r.status)); return j; }); });
  }
  function setAuth(j, login, kind) {
    ST.auth = { uid: j.localId || j.user_id, idToken: j.idToken || j.id_token, refreshToken: j.refreshToken || j.refresh_token,
      exp: now() + (+(j.expiresIn || j.expires_in || 3600) - 120) * 1000,
      login: login || (ST.auth && ST.auth.login), kind: kind || (ST.auth && ST.auth.kind) };
    saveST();
  }
  var refreshing = null;
  function token() {
    if (!signedIn()) return Promise.reject(PSErr('SIGNED_OUT'));
    if (ST.auth.exp > now()) return Promise.resolve(ST.auth.idToken);
    if (!refreshing) {
      refreshing = fetch(tokenUrl(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(ST.auth.refreshToken) })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw PSErr((j.error && j.error.message) || 'REFRESH'); return j; }); })
        .then(function (j) { setAuth(j); return ST.auth.idToken; })
        .catch(function (e) { if (/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN/.test(e.code)) { signOut(true); } throw e; })
        .then(function (t) { refreshing = null; return t; }, function (e) { refreshing = null; throw e; });
    }
    return refreshing;
  }
  function fs(method, path, body, opts) {
    opts = opts || {};
    return token().then(function (t) {
      var url = opts.url || fsUrl(path);
      return fetch(url, { method: method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
        body: body ? JSON.stringify(body) : undefined, keepalive: !!opts.keepalive });
    }).then(function (r) {
      if (r.status === 404 && opts.allow404) return null;
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw PSErr((j.error && (j.error.status || j.error.message)) || ('HTTP' + r.status), j.error && j.error.message);
        return j;
      });
    });
  }
  // Firestore value encoding
  function enc(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === 'string') return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
    var f = {}; Object.keys(v).forEach(function (k) { if (v[k] !== undefined) f[k] = enc(v[k]); }); return { mapValue: { fields: f } };
  }
  function dec(x) {
    if (!x) return null;
    if ('stringValue' in x) return x.stringValue;
    if ('integerValue' in x) return +x.integerValue;
    if ('doubleValue' in x) return +x.doubleValue;
    if ('booleanValue' in x) return x.booleanValue;
    if ('nullValue' in x) return null;
    if ('timestampValue' in x) return x.timestampValue;
    if ('arrayValue' in x) return (x.arrayValue.values || []).map(dec);
    if ('mapValue' in x) return decFields(x.mapValue.fields || {});
    return null;
  }
  function decFields(f) { var o = {}; Object.keys(f || {}).forEach(function (k) { o[k] = dec(f[k]); }); return o; }
  function fields(o) { return enc(o).mapValue.fields; }
  function docName(path) { return docsRoot() + '/' + path; }
  function getDoc(path) { return fs('GET', path, null, { allow404: true }).then(function (j) { return j ? decFields(j.fields) : null; }); }
  function setDoc(path, obj, keepalive) { return fs('PATCH', path, { fields: fields(obj) }, { keepalive: keepalive }); }
  function commit(writes) { return fs('POST', null, { writes: writes }, { url: fsUrl('') .replace(/\/$/, '') + ':commit' }); }
  function upd(path, obj, exists) { var w = { update: { name: docName(path), fields: fields(obj) } }; if (exists !== undefined) w.currentDocument = { exists: exists }; return w; }
  function del(path) { return { delete: docName(path) }; }
  function list(path) { return fs('GET', path + '?pageSize=300', null, { allow404: true }).then(function (j) { return ((j && j.documents) || []).map(function (d) { return { id: d.name.split('/').pop(), data: decFields(d.fields) }; }); }); }
  function query(parent, sq) {
    return fs('POST', null, { structuredQuery: sq }, { url: fsUrl(parent) + ':runQuery' })
      .then(function (rows) { return (rows || []).filter(function (r) { return r.document; }).map(function (r) { return { id: r.document.name.split('/').pop(), data: decFields(r.document.fields) }; }); });
  }
  function countAbove(parent, period, score) {
    return fs('POST', null, { structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: period }],
      where: { fieldFilter: { field: { fieldPath: 'score' }, op: 'GREATER_THAN', value: enc(score) } } }, aggregations: [{ alias: 'n', count: {} }] } },
      { url: fsUrl(parent) + ':runAggregationQuery' })
      .then(function (rows) { var r = rows && rows[0] && rows[0].result; return r ? dec(r.aggregateFields.n) : 0; });
  }

  /* ---------------------------------------------------------- accounts */
  var USER_DOMAIN = function () { return CFG.projectId + '.firebaseapp.com'; };
  function loginEmail(kind, login) { return kind === 'user' ? 'u-' + login.toLowerCase() + '@' + USER_DOMAIN() : login.trim(); }
  function signUp(kind, login, pw) {
    return post(authUrl('accounts:signUp'), { email: loginEmail(kind, login), password: pw, returnSecureToken: true })
      .then(function (j) {
        setAuth(j, login.trim(), kind); ST.profiles = {}; ST.pid = null; saveST();
        if (kind === 'email') post(authUrl('accounts:sendOobCode'), { requestType: 'VERIFY_EMAIL', idToken: ST.auth.idToken }).catch(function () {});
        return setDoc('users/' + ST.auth.uid, { created: now(), kind: kind });
      });
  }
  function signIn(kind, login, pw) {
    return post(authUrl('accounts:signInWithPassword'), { email: loginEmail(kind, login), password: pw, returnSecureToken: true })
      .then(function (j) { setAuth(j, login.trim(), kind); ST.profiles = {}; ST.pid = null; saveST(); return loadProfiles(); });
  }
  function resetPassword(email) { return post(authUrl('accounts:sendOobCode'), { requestType: 'PASSWORD_RESET', email: email.trim() }); }
  function signOut(silent) {
    flush();
    ST = {}; saveST();
    if (!silent) location.href = ROOT;
  }
  function loadProfiles() {
    return list('users/' + ST.auth.uid + '/profiles').then(function (docs) {
      var p = {}; docs.forEach(function (d) { p[d.id] = d.data; });
      ST.profiles = p; if (ST.pid && !p[ST.pid]) ST.pid = null; saveST(); return p;
    });
  }
  function normTag(t) { return (t || '').trim().replace(/\s+/g, ' '); }
  function tagProblem(t) {
    t = normTag(t);
    if (t.length < 3 || t.length > 20) return 'Use 3 to 20 letters or numbers.';
    if (!/^[A-Za-z0-9 _-]+$/.test(t)) return 'Only letters, numbers, spaces, - and _.';
    if (rude(t)) return 'Please pick a different name.';
    return '';
  }
  var BAD = ['fuck','fuk','shit','bitch','cunt','dick','cock','pussy','asshole','arse','bastard','slut','whore','fag','nigg','nigga','retard','penis','vagina','boob','tits','porn','sex','nazi','hitler','kill','rape','damn','crap','piss','wank','twat','jizz','cum','anal','hore','hoe','kkk','spic','chink','kike','gay','lesbo','dildo','butt','poop','pee','fart','stupid','idiot','dumb','hate'];
  function rude(t) {
    var s = t.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't').replace(/8/g, 'b').replace(/\$/g, 's');
    return BAD.some(function (w) { return s.indexOf(w) >= 0; });
  }
  var ADJ = ['Brave','Sunny','Speedy','Happy','Jolly','Mighty','Clever','Bouncy','Lucky','Sparkly','Cosmic','Fuzzy','Zippy','Giggly','Super','Rocket','Turbo','Breezy','Snappy','Dizzy'];
  var NOUN = ['Otter','Fox','Panda','Tiger','Koala','Penguin','Dino','Turtle','Owl','Bunny','Puppy','Kitten','Llama','Dragon','Whale','Bee','Frog','Lion','Hedgehog','Monkey'];
  function kidTag() { return ADJ[Math.floor(Math.random() * ADJ.length)] + ' ' + NOUN[Math.floor(Math.random() * NOUN.length)] + ' ' + (10 + Math.floor(Math.random() * 90)); }
  // Create or change a profile. Reserves the tag (unique) in the same commit.
  function saveProfile(pid, data) {
    var uid = ST.auth.uid, old = pid && ST.profiles[pid], tag = normTag(data.tag), tl = tag.toLowerCase();
    pid = pid || rid(8);
    var prof = { tag: tag, icon: data.icon, kid: !!data.kid, boards: data.boards !== false, created: (old && old.created) || now() };
    var writes = [];
    if (!old || old.tag.toLowerCase() !== tl) {
      writes.push(upd('tags/' + tl, { uid: uid, pid: pid, tag: tl }, false));
      if (old) writes.push(del('tags/' + old.tag.toLowerCase()));
    }
    writes.push(upd('users/' + uid + '/profiles/' + pid, prof));
    return commit(writes).catch(function (e) {
      if (/ALREADY_EXISTS|FAILED_PRECONDITION/.test(e.code + e.message)) throw PSErr('TAG_TAKEN', 'That name is taken. Try another.');
      throw e;
    }).then(function () {
      ST.profiles[pid] = prof; saveST();
      if (old && (old.tag !== tag || JSON.stringify(old.icon) !== JSON.stringify(prof.icon))) refreshBoardNames(pid, prof);
      return pid;
    });
  }
  function refreshBoardNames(pid, prof) {
    var id = ST.auth.uid + '_' + pid;
    Object.keys(GAMES).forEach(function (s) {
      if (!GAMES[s].score) return;
      ['all', weekId()].forEach(function (per) {
        var path = 'boards/' + s + '/' + per + '/' + id;
        getDoc(path).then(function (d) { if (d) { d.tag = prof.tag; d.icon = prof.icon; return setDoc(path, d); } }).catch(function () {});
      });
    });
  }
  function deleteProfile(pid) {
    var uid = ST.auth.uid, prof = ST.profiles[pid], base = 'users/' + uid + '/profiles/' + pid;
    return list(base + '/saves').then(function (saves) {
      var w = saves.map(function (s) { return del(base + '/saves/' + s.id); });
      w.push(del(base)); w.push(del('tags/' + prof.tag.toLowerCase()));
      Object.keys(GAMES).forEach(function (s) { if (GAMES[s].score) { w.push(del('boards/' + s + '/all/' + uid + '_' + pid)); w.push(del('boards/' + s + '/' + weekId() + '/' + uid + '_' + pid)); } });
      return commit(w);
    }).then(function () { delete ST.profiles[pid]; if (ST.pid === pid) ST.pid = null; saveST(); });
  }
  function deleteAccount() {
    var pids = Object.keys(ST.profiles || {});
    return pids.reduce(function (p, pid) { return p.then(function () { return deleteProfile(pid); }); }, Promise.resolve())
      .then(function () { return commit([del('users/' + ST.auth.uid)]); })
      .then(function () { return token(); })
      .then(function (t) { return post(authUrl('accounts:delete'), { idToken: t }); })
      .then(function () { ST = {}; saveST(); });
  }
  function choose(pid) { ST.pid = pid; saveST(); }

  /* -------------------------------------------------------------- sync */
  var timer = null, firstChange = 0;
  function schedule() {
    if (!signedIn()) return;
    if (!firstChange) firstChange = now();
    clearTimeout(timer);
    // upload 4 s after the last change, but never later than 30 s after the first one
    timer = setTimeout(flush, Math.max(0, Math.min(4000, firstChange + 30000 - now())));
  }
  function dirtyKeys() { return Object.keys(KEYS).filter(function (k) { return getMeta(k).d; }); }
  var pushing = false;
  function flush(keepalive) {
    clearTimeout(timer); firstChange = 0;
    if (!active() || pushing || !navigator.onLine) return Promise.resolve();
    var keys = dirtyKeys().filter(function (k) { return !blocked[k]; });
    if (!keys.length) return Promise.resolve();
    pushing = true;
    return keys.reduce(function (p, k) { return p.then(function () { return push(k, keepalive); }); }, Promise.resolve())
      .then(function () { pushing = false; }, function () { pushing = false; });
  }
  function savePath(k, pid) { return 'users/' + ST.auth.uid + '/profiles/' + (pid || ST.pid) + '/saves/' + KEYS[k]; }
  // Upload one save. If another device changed the cloud copy since we last matched it,
  // the newer of the two wins and the other is kept as a backup ("prev").
  function push(k, keepalive) {
    var pid = ST.pid, m = getMeta(k, pid), data = lget(nsKey(k, pid)), path = savePath(k, pid);
    var send = function (doc) {
      return setDoc(path, doc, keepalive && (doc.data || '').length < 60000).then(function () {
        var mm = getMeta(k, pid); if (mm.t === m.t) { mm.d = false; } mm.s = doc.t; setMeta(k, mm, pid);
      });
    };
    if (keepalive) return send({ data: data || '', t: m.t, dev: DEV, earned: earnedOf(k, pid) }).catch(function () {});
    return getDoc(path).then(function (c) {
      var doc = { data: data || '', t: m.t, dev: DEV, earned: earnedOf(k, pid) };
      if (c && c.t > m.s && c.data !== doc.data) {
        if (c.t > m.t) { // cloud is newer: take it, keep ours as the backup
          lset(nsKey(k, pid), c.data); setMeta(k, { t: c.t, s: c.t, d: false }, pid);
          mergeEarned(k, c.earned, pid);
          return setDoc(path, Object.assign({}, c, { prev: { data: doc.data, t: doc.t, dev: DEV } })).then(function () { if (!HUB && KEYS[k] === SLUG) offerReload(true); });
        }
        doc.prev = { data: c.data, t: c.t, dev: c.dev || '' };
      } else if (c && c.prev) doc.prev = c.prev;
      if (c) doc.earned = Math.max(doc.earned || 0, c.earned || 0);
      return send(doc);
    }).then(function () { return postScore(k); }).catch(function (e) { console.warn('[player-save] upload', e.code || e); });
  }
  // Download newer saves. On the hub every game is pulled before it opens; in a game, its own save.
  function pull(keys) {
    if (!active()) return Promise.resolve();
    var pid = ST.pid;
    return keys.reduce(function (p, k) {
      return p.then(function () { return getDoc(savePath(k, pid)); }).then(function (c) {
        if (!c) return;
        var m = getMeta(k, pid), local = lget(nsKey(k, pid));
        mergeEarned(k, c.earned, pid);
        if (c.t > m.s && c.data !== local) {
          if (!m.d || c.t > m.t) {
            if (!HUB) { blocked[k] = c; offerReload(false); return; }
            if (m.d && local != null) setDoc(savePath(k, pid), Object.assign({}, c, { prev: { data: local, t: m.t, dev: DEV } })).catch(function () {});
            if (c.data) lset(nsKey(k, pid), c.data); else ldel(nsKey(k, pid));
            setMeta(k, { t: c.t, s: c.t, d: false }, pid);
          }
        } else if (c.data === local && !m.d) { m.s = c.t; setMeta(k, m, pid); }
      }).catch(function (e) { console.warn('[player-save] download', e.code || e); });
    }, Promise.resolve());
  }
  function adoptBlocked() {
    Object.keys(blocked).forEach(function (k) { var c = blocked[k]; lset(nsKey(k), c.data); setMeta(k, { t: c.t, s: c.t, d: false }); });
    blocked = {}; location.reload();
  }
  function keepLocal() {
    Object.keys(blocked).forEach(function (k) { var m = getMeta(k); m.d = true; m.t = Math.max(now(), m.t); setMeta(k, m); });
    blocked = {}; flush();
  }
  // Backups: restore the previous copy kept after a clash between devices.
  function listBackups() {
    return list('users/' + ST.auth.uid + '/profiles/' + ST.pid + '/saves').then(function (d) { return d.filter(function (x) { return x.data.prev && x.data.prev.data; }); });
  }
  function restoreBackup(slug) {
    var k = GAMES[slug].key, path = savePath(k);
    return getDoc(path).then(function (c) {
      var prev = c.prev, doc = { data: prev.data, t: now(), dev: DEV, earned: c.earned || 0, prev: { data: c.data, t: c.t, dev: c.dev || '' } };
      return setDoc(path, doc).then(function () { lset(nsKey(k), prev.data); setMeta(k, { t: doc.t, s: doc.t, d: false }); });
    });
  }
  // Move saves that were on this device before sign-in into the chosen player.
  function deviceSaves() { return Object.keys(KEYS).filter(function (k) { return lget(k) != null; }); }
  function importDeviceSaves() {
    deviceSaves().forEach(function (k) {
      var v = lget(k);
      if (lget(nsKey(k)) == null) { lset(nsKey(k), v); setMeta(k, { t: now(), s: 0, d: true }); trackEarned(k, v); }
    });
    jset('ps.imported.' + ST.auth.uid, 1);
    return flush();
  }

  /* -------------------------------------------------------- leaderboards */
  function weekId(d) {
    d = d ? new Date(d) : new Date();
    var t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    var day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
    var y = t.getUTCFullYear(), w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
    return 'w' + y + '-' + (w < 10 ? '0' : '') + w;
  }
  // Score of a save, per game kind (set in games.json):
  //  max: biggest number in an array field; len: length of an array field; sumlen: total length of arrays in an object field;
  //  earned: total coins ever gained, tracked from increases of a coins field.
  function scoreOf(k, pid, raw) {
    var g = GAMES[KEYS[k]], sc = g && g.score; if (!sc) return null;
    if (sc.kind === 'earned') return earnedOf(k, pid);
    var s; try { s = JSON.parse(raw == null ? lget(nsKey(k, pid)) : raw); } catch (e) { return 0; }
    if (!s) return 0;
    var v = s[sc.field];
    if (sc.kind === 'max') return Math.round(Math.max.apply(null, [0].concat((v || []).filter(function (x) { return typeof x === 'number'; }))));
    if (sc.kind === 'len') return (v || []).length;
    if (sc.kind === 'sumlen') return Object.keys(v || {}).reduce(function (a, x) { return a + ((v[x] || []).length || 0); }, 0);
    return 0;
  }
  function earnKey(k, pid) { return nsKey(k, pid) + '#e'; }
  function earnedOf(k, pid) { return jget(earnKey(k, pid), { e: 0 }).e || 0; }
  function mergeEarned(k, e, pid) { var x = jget(earnKey(k, pid), { e: 0, c: null }); if ((e || 0) > x.e) { x.e = e; jset(earnKey(k, pid), x); } }
  function trackEarned(k, raw) {
    var g = GAMES[KEYS[k]], sc = g && g.score; if (!sc || sc.kind !== 'earned' || raw == null) return;
    var c; try { c = +JSON.parse(raw)[sc.field]; } catch (e) { return; }
    if (!isFinite(c)) return;
    var x = jget(earnKey(k), { e: 0, c: null });
    if (x.c != null && c > x.c) x.e += Math.round(c - x.c);
    x.c = c; jset(earnKey(k), x);
  }
  function boardKey(slug) { return 'ps:' + ST.auth.uid + ':' + ST.pid + ':board:' + slug; }
  // Post the player's score to the all-time board and this week's board.
  // Weekly: games where the score only grows (levels, gems, coins) rank what was gained this week;
  // distance games rank the best distance of everyone who played this week.
  var fresh = {}; // boards read from the cloud during this page visit
  function postScore(k, retry) {
    var slug = KEYS[k], g = GAMES[slug], prof = player();
    if (!g || !g.score || !prof) return Promise.resolve();
    var score = scoreOf(k, ST.pid), wk = weekId(), cache = jget(boardKey(slug), {}), id = ST.auth.uid + '_' + ST.pid;
    var useCache = fresh[slug] && cache.wk === wk;
    if (useCache && cache.all >= score && cache.posted) return Promise.resolve();
    var allP = 'boards/' + slug + '/all/' + id, wkP = 'boards/' + slug + '/' + wk + '/' + id;
    var gain = g.score.kind !== 'max';
    return Promise.all([useCache ? { score: cache.all } : getDoc(allP), useCache ? { base: cache.base, score: cache.wscore } : getDoc(wkP)]).then(function (r) {
      fresh[slug] = 1;
      var all = r[0], w = r[1];
      var prevAll = all && all.score != null ? all.score : 0;
      var best = Math.max(score, prevAll);
      var base = w && w.base != null ? w.base : (gain ? Math.min(prevAll, score) : 0);
      var wscore = gain ? Math.max(0, best - base) : best;
      if (w && w.score != null) wscore = Math.max(wscore, w.score);
      var common = { uid: ST.auth.uid, pid: ST.pid, tag: prof.tag, icon: prof.icon, kid: !!prof.kid, t: now() };
      return Promise.all([
        setDoc(allP, Object.assign({ score: best }, common)),
        setDoc(wkP, Object.assign({ score: wscore, base: base }, common))
      ]).then(function () { jset(boardKey(slug), { all: best, wk: wk, base: base, wscore: wscore, posted: 1 }); });
    }).catch(function (e) {
      fresh[slug] = 0;
      if (!retry && /PERMISSION|FAILED_PRECONDITION/.test(e.code)) return postScore(k, true); // another device moved it on: re-read and retry
      console.warn('[player-save] score', e.code || e);
    });
  }
  function topScores(slug, period) {
    return query('boards/' + slug, { from: [{ collectionId: period }], orderBy: [{ field: { fieldPath: 'score' }, direction: 'DESCENDING' }], limit: 10 });
  }
  function myRank(slug, period) {
    if (!active()) return Promise.resolve(null);
    return getDoc('boards/' + slug + '/' + period + '/' + ST.auth.uid + '_' + ST.pid).then(function (d) {
      if (!d) return null;
      return countAbove('boards/' + slug, period, d.score).then(function (n) { return { rank: n + 1, data: d }; });
    });
  }

  /* --------------------------------------------------------------- UI */
  var ANIMALS = ['🦊','🐻','🐼','🐨','🐯','🦁','🐸','🐵','🐧','🐢','🦉','🐙','🦄','🐶','🐱','🐰','🐹','🦖','🐳','🦋','🐝','🐞','🦒','🦔'];
  var COLORS = ['#ff6b6b','#ff9f43','#f7c600','#2ecc71','#1abc9c','#3498db','#5b5bd6','#a55eea','#ff6fb5','#555c6e'];
  function iconHtml(icon, size) {
    size = size || 44; icon = icon || { t: 'a', v: '🙂' };
    if (icon.t === 'i') return '<span class="av" style="width:' + size + 'px;height:' + size + 'px;background:' + esc(icon.c || '#3498db') + ';font-size:' + Math.round(size * .42) + 'px">' + esc(icon.v) + '</span>';
    return '<span class="av" style="width:' + size + 'px;height:' + size + 'px;background:#fff;font-size:' + Math.round(size * .62) + 'px">' + esc(icon.v) + '</span>';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtScore(slug, n) { var sc = GAMES[slug].score; return (n || 0).toLocaleString() + (sc.unit ? ' ' + sc.unit : ''); }

  var CSS = '\
:host{all:initial}\
*{box-sizing:border-box;font-family:"Baloo 2",ui-rounded,-apple-system,system-ui,sans-serif}\
.av{display:inline-flex;align-items:center;justify-content:center;border-radius:50%;color:#fff;font-weight:800;flex:none;box-shadow:inset 0 -3px 0 rgba(0,0,0,.12),0 2px 6px rgba(0,0,0,.18);line-height:1}\
.veil{position:fixed;inset:0;background:rgba(20,30,60,.45);display:flex;align-items:center;justify-content:center;z-index:2147483646;padding:16px;-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}\
.card{background:#fff;border-radius:28px;max-width:560px;width:100%;max-height:92vh;overflow:auto;padding:22px 22px 18px;box-shadow:0 20px 60px rgba(0,0,0,.3);color:#24304a;position:relative;-webkit-overflow-scrolling:touch}\
h2{margin:0 0 12px;font-size:28px;line-height:1.1}\
h3{margin:14px 0 8px;font-size:19px}\
p{margin:6px 0;font-size:16px;line-height:1.35}\
.x{position:absolute;right:12px;top:10px;width:40px;height:40px;border-radius:50%;border:0;background:#eef2f8;font-size:20px;color:#24304a}\
button{font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}\
.btn{border:0;border-radius:16px;padding:11px 18px;font-size:18px;font-weight:800;background:#3b82f6;color:#fff;box-shadow:0 4px 0 #1d4fb8}\
.btn:active{transform:translateY(3px);box-shadow:0 1px 0 #1d4fb8}\
.btn.g{background:#eef2f8;color:#24304a;box-shadow:0 4px 0 #c9d3e3}\
.btn.r{background:#ef4444;box-shadow:0 4px 0 #b91c1c}\
.btn.ok{background:#22c55e;box-shadow:0 4px 0 #15803d}\
.btn[disabled]{opacity:.5}\
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:12px}\
input{font:inherit;font-size:18px;width:100%;padding:11px 14px;border-radius:14px;border:2px solid #d6deeb;margin:5px 0;color:#24304a;background:#fff}\
input:focus{outline:none;border-color:#3b82f6}\
.tabs{display:flex;gap:6px;background:#eef2f8;border-radius:16px;padding:4px;margin:4px 0 10px;overflow-x:auto}\
.tabs button{flex:1;border:0;background:none;border-radius:12px;padding:8px 10px;font-size:16px;font-weight:800;color:#5a6786;white-space:nowrap}\
.tabs button.on{background:#fff;color:#24304a;box-shadow:0 2px 6px rgba(0,0,0,.1)}\
.err{color:#d92d2d;font-weight:700;min-height:20px;font-size:15px}\
.note{color:#6b7792;font-size:14px}\
.who{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:14px;margin-top:8px}\
.who button{border:0;background:#f3f6fb;border-radius:22px;padding:14px 6px 10px;display:flex;flex-direction:column;align-items:center;gap:8px;font-size:17px;font-weight:800;color:#24304a}\
.who button:active{transform:scale(.96)}\
.grid{display:grid;grid-template-columns:repeat(6,1fr);gap:8px}\
.grid button{border:3px solid transparent;background:#f3f6fb;border-radius:16px;padding:6px 0;font-size:30px;line-height:1.2}\
.grid button.on{border-color:#3b82f6;background:#e3edff}\
.sw{display:flex;gap:8px;flex-wrap:wrap}\
.sw button{width:36px;height:36px;border-radius:50%;border:3px solid #fff;box-shadow:0 0 0 2px #d6deeb}\
.sw button.on{box-shadow:0 0 0 3px #24304a}\
ol{list-style:none;padding:0;margin:6px 0}\
li{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:14px;font-size:17px}\
li:nth-child(odd){background:#f5f8fc}\
li.me{background:#fff4c2}\
li .n{width:28px;text-align:center;font-weight:800;color:#7b88a6}\
li .t{flex:1;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\
li .s{font-weight:800}\
.item{display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:1px solid #eef2f8}\
.item .t{flex:1;font-weight:700}\
.small{font-size:15px;padding:7px 12px;border-radius:12px}\
.badge{position:fixed;left:calc(max(10px,env(safe-area-inset-left)) + 54px);bottom:max(10px,env(safe-area-inset-bottom));z-index:2147483645;border:0;padding:0;background:none;border-radius:50%;box-shadow:0 3px 10px rgba(0,0,0,.25)}\
.banner{position:fixed;left:50%;transform:translateX(-50%);top:max(10px,env(safe-area-inset-top));z-index:2147483646;background:#fff;border-radius:18px;padding:10px 14px;box-shadow:0 8px 24px rgba(0,0,0,.25);display:flex;gap:10px;align-items:center;font-size:16px;font-weight:700;color:#24304a;max-width:94vw}\
.chip{display:flex;align-items:center;gap:8px;border:0;background:rgba(255,255,255,.9);border-radius:999px;padding:5px 14px 5px 5px;font-size:18px;font-weight:800;color:#24304a;box-shadow:0 4px 12px rgba(0,0,0,.18)}\
.chip.plain{padding:9px 16px}\
.bar{position:fixed;right:max(14px,env(safe-area-inset-right));top:max(14px,env(safe-area-inset-top));z-index:2147483645;display:flex;gap:10px}\
.hold{position:relative;overflow:hidden}\
.hold i{position:absolute;left:0;top:0;bottom:0;width:0;background:rgba(59,130,246,.25)}\
';
  var host, root;
  function ui() {
    if (root) return root;
    host = document.createElement('div'); host.id = 'player-save-ui';
    root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var st = document.createElement('style'); st.textContent = CSS; root.appendChild(st);
    (document.body || document.documentElement).appendChild(host);
    return root;
  }
  function el(html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; }
  function modal(html, onClose) {
    var v = el('<div class="veil"><div class="card"><button class="x" aria-label="Close">✕</button>' + html + '</div></div>');
    function close() { v.remove(); if (onClose) onClose(); }
    v.querySelector('.x').onclick = close;
    v.addEventListener('click', function (e) { if (e.target === v) close(); });
    ui().appendChild(v); v.close = close; return v;
  }
  function $(v, s) { return v.querySelector(s); }

  // Sign in / create account
  function signInDialog(mode, kind) {
    mode = mode || 'in'; kind = kind || 'email';
    var v = modal('<h2>' + (mode === 'in' ? 'Sign in' : 'Create your account') + '</h2>' +
      '<div class="tabs"><button data-k="email" class="' + (kind === 'email' ? 'on' : '') + '">Email</button><button data-k="user" class="' + (kind === 'user' ? 'on' : '') + '">Username</button></div>' +
      '<input id="l" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="' + (kind === 'email' ? 'Email address' : 'Username') + '" type="' + (kind === 'email' ? 'email' : 'text') + '">' +
      '<input id="p" type="password" autocomplete="' + (mode === 'in' ? 'current-password' : 'new-password') + '" placeholder="Password' + (mode === 'up' ? ' (6 or more characters)' : '') + '">' +
      (mode === 'up' && kind === 'user' ? '<p class="note">With a username there is no way to reset a forgotten password, so keep it somewhere safe.</p>' : '') +
      '<div class="err"></div>' +
      '<div class="row"><button class="btn" id="go">' + (mode === 'in' ? 'Sign in' : 'Create account') + '</button>' +
      (mode === 'in' && kind === 'email' ? '<button class="btn g small" id="fp">Forgot password?</button>' : '') + '</div>' +
      '<p class="note" style="margin-top:14px">' + (mode === 'in' ? 'New here? <a href="#" id="sw">Create an account</a>' : 'Already have one? <a href="#" id="sw">Sign in</a>') + '</p>');
    v.querySelectorAll('.tabs button').forEach(function (b) { b.onclick = function () { v.close(); signInDialog(mode, b.dataset.k); }; });
    $(v, '#sw').onclick = function (e) { e.preventDefault(); v.close(); if (mode === 'in') ageGate(); else signInDialog('in', kind); };
    var err = $(v, '.err');
    if ($(v, '#fp')) $(v, '#fp').onclick = function () {
      var em = $(v, '#l').value; if (!/@/.test(em)) { err.textContent = 'Type your email first.'; return; }
      resetPassword(em).then(function () { err.style.color = '#15803d'; err.textContent = 'Check your email for a reset link.'; }, function () { err.textContent = 'Could not send. Check the address.'; });
    };
    $(v, '#go').onclick = function () {
      var l = $(v, '#l').value.trim(), p = $(v, '#p').value;
      if (kind === 'user' && !/^[A-Za-z0-9_.-]{3,20}$/.test(l)) { err.textContent = 'Usernames are 3 to 20 letters or numbers.'; return; }
      if (kind === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(l)) { err.textContent = 'That email does not look right.'; return; }
      if (p.length < 6) { err.textContent = 'Passwords need at least 6 characters.'; return; }
      this.disabled = true; err.textContent = '';
      var b = this;
      (mode === 'in' ? signIn(kind, l, p) : signUp(kind, l, p)).then(function () {
        v.close(); if (HUB) renderHub();
        if (mode === 'up') profileDialog(null, { first: true }); else afterSignIn();
      }, function (e) {
        b.disabled = false;
        var c = e.code || '';
        err.textContent = /EMAIL_EXISTS/.test(c) ? (kind === 'user' ? 'That username is taken.' : 'That email already has an account. Sign in instead.')
          : /INVALID_LOGIN|INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_EMAIL/.test(c) ? 'That ' + (kind === 'user' ? 'username' : 'email') + ' or password is not right.'
          : /TOO_MANY/.test(c) ? 'Too many tries. Wait a few minutes.'
          : /WEAK_PASSWORD/.test(c) ? 'Pick a longer password.'
          : 'Could not connect. Check the internet and try again.';
      });
    };
  }
  function ageGate() {
    var v = modal('<h2>Are you 13 or older?</h2><p>Grown-ups and teens can make an account. Younger players get added by a grown-up as a player on their account.</p>' +
      '<div class="row"><button class="btn ok" id="y">Yes, I\'m 13 or older</button><button class="btn g" id="n">No</button></div>');
    $(v, '#y').onclick = function () { v.close(); signInDialog('up'); };
    $(v, '#n').onclick = function () { v.close(); modal('<h2>Ask a grown-up</h2><p>Ask a grown-up to make an account. They can add you as a player, and you can pick a fun name and animal.</p>'); };
  }
  function afterSignIn() {
    if (!Object.keys(ST.profiles || {}).length) { profileDialog(null, { first: true }); return; }
    whoDialog();
  }

  // Create or edit a player: gamer tag + icon
  function profileDialog(pid, opt) {
    opt = opt || {};
    var old = pid ? ST.profiles[pid] : null, kid = old ? !!old.kid : !!opt.kid;
    var icon = old ? JSON.parse(JSON.stringify(old.icon)) : { t: 'a', v: ANIMALS[Math.floor(Math.random() * ANIMALS.length)] };
    var boards = old ? old.boards !== false : true;
    var tag = old ? old.tag : (kid ? kidTag() : '');
    var v = modal('<h2>' + (old ? 'Edit player' : kid ? 'Add a kid player' : opt.first ? 'Make your player' : 'Add a player') + '</h2>' +
      '<h3>Gamer tag</h3>' +
      (kid ? '<div class="row" style="margin-top:0"><span id="tg" style="font-size:22px;font-weight:800">' + esc(tag) + '</span><button class="btn g small" id="rr">🎲 New name</button></div><p class="note">Kid names are picked for them, so nothing personal ends up on a leaderboard.</p>'
           : '<input id="tg" maxlength="20" autocapitalize="off" spellcheck="false" placeholder="Your gamer tag" value="' + esc(tag) + '"><p class="note">Shown on leaderboards. Don\'t use your real name.</p>') +
      '<h3>Icon</h3><div class="tabs"><button data-t="a">Animal</button><button data-t="i">Initials</button></div><div id="ic"></div>' +
      '<div class="row"><span id="pv"></span><span class="note">Preview</span></div>' +
      (kid ? '<div class="row"><label style="display:flex;gap:10px;align-items:center;font-size:17px;font-weight:700"><input type="checkbox" id="bd" style="width:24px;height:24px;margin:0"' + (boards ? ' checked' : '') + '> Show leaderboards to this player</label></div>' : '') +
      '<div class="err"></div><div class="row"><button class="btn ok" id="sv">Save</button>' + (old ? '<button class="btn r small" id="dl">Delete player</button>' : '') + '</div>');
    function paint() {
      v.querySelectorAll('.tabs button').forEach(function (b) { b.className = b.dataset.t === icon.t ? 'on' : ''; });
      var ic = $(v, '#ic');
      if (icon.t === 'a') {
        ic.innerHTML = '<div class="grid">' + ANIMALS.map(function (a) { return '<button class="' + (a === icon.v ? 'on' : '') + '">' + a + '</button>'; }).join('') + '</div>';
        ic.querySelectorAll('button').forEach(function (b) { b.onclick = function () { icon.v = b.textContent; paint(); }; });
      } else {
        ic.innerHTML = '<input id="in" maxlength="3" placeholder="Initials" value="' + esc(icon.v) + '" style="text-transform:uppercase;max-width:160px"><div class="sw">' +
          COLORS.map(function (c) { return '<button style="background:' + c + '" class="' + (c === icon.c ? 'on' : '') + '" data-c="' + c + '"></button>'; }).join('') + '</div>';
        ic.querySelector('#in').oninput = function () { icon.v = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3); $(v, '#pv').innerHTML = iconHtml(icon, 56); };
        ic.querySelectorAll('.sw button').forEach(function (b) { b.onclick = function () { icon.c = b.dataset.c; paint(); }; });
      }
      $(v, '#pv').innerHTML = iconHtml(icon, 56);
    }
    v.querySelectorAll('.tabs button').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.t === icon.t) return;
        if (b.dataset.t === 'i') { var t = (kid ? tag : $(v, '#tg').value) || ''; icon = { t: 'i', v: t.split(/\s+/).map(function (w) { return w[0] || ''; }).join('').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 2) || 'AB', c: COLORS[5] }; }
        else icon = { t: 'a', v: ANIMALS[0] };
        paint();
      };
    });
    if ($(v, '#rr')) $(v, '#rr').onclick = function () { tag = kidTag(); $(v, '#tg').textContent = tag; };
    paint();
    var err = $(v, '.err');
    $(v, '#sv').onclick = function () {
      var t = kid ? tag : $(v, '#tg').value, prob = tagProblem(t);
      if (prob) { err.textContent = prob; return; }
      if (icon.t === 'i' && !icon.v) { err.textContent = 'Type 1 to 3 initials.'; return; }
      var b = this; b.disabled = true; err.textContent = '';
      saveProfile(pid, { tag: t, icon: icon, kid: kid, boards: $(v, '#bd') ? $(v, '#bd').checked : true }).then(function (newPid) {
        v.close();
        if (!pid) {
          if (!ST.pid) { choose(newPid); maybeImport(); }
          if (opt.first && !HUB) location.reload();
        }
        if (HUB) renderHub();
        if (opt.after) opt.after();
      }, function (e) { b.disabled = false; err.textContent = e.code === 'TAG_TAKEN' ? e.message : 'Could not save. Check the internet and try again.'; });
    };
    if ($(v, '#dl')) $(v, '#dl').onclick = function () {
      if (this.dataset.sure !== '1') { this.dataset.sure = '1'; this.textContent = 'Tap again: deletes this player and their saves'; return; }
      deleteProfile(pid).then(function () { v.close(); if (HUB) renderHub(); if (opt.after) opt.after(); }, function () { err.textContent = 'Could not delete. Try again.'; });
    };
  }
  function maybeImport() {
    if (!deviceSaves().length || lget('ps.imported.' + ST.auth.uid)) return;
    var v = modal('<h2>Use this device\'s progress?</h2><p>This device has game progress from before you signed in. Move it into <b>' + esc(player().tag) + '</b>?</p>' +
      '<div class="row"><button class="btn ok" id="y">Yes, move it</button><button class="btn g" id="n">No, start fresh</button></div>');
    $(v, '#y').onclick = function () { importDeviceSaves(); v.close(); };
    $(v, '#n').onclick = function () { jset('ps.imported.' + ST.auth.uid, 1); v.close(); };
  }

  // Who's playing?
  function whoDialog() {
    var ps = ST.profiles || {}, ids = Object.keys(ps).sort(function (a, b) { return (ps[a].created || 0) - (ps[b].created || 0); });
    var v = modal('<h2>Who\'s playing?</h2><div class="who">' +
      ids.map(function (id) { return '<button data-id="' + id + '">' + iconHtml(ps[id].icon, 72) + '<span>' + esc(ps[id].tag) + '</span></button>'; }).join('') +
      '</div><div class="row"><button class="btn g small" id="acct">⚙️ Account</button></div>');
    v.querySelectorAll('.who button').forEach(function (b) {
      b.onclick = function () {
        flush(); choose(b.dataset.id); v.close();
        if (HUB) { renderHub(); pull(Object.keys(KEYS)); maybeImport(); } else location.reload();
      };
    });
    $(v, '#acct').onclick = function () { v.close(); gate(accountDialog); };
  }
  // Parent gate: hold 3 s, then a sum. Only used when a kid player is active.
  function gate(then) {
    var p = player();
    if (!p || !p.kid) { then(); return; }
    var a = 3 + Math.floor(Math.random() * 7), b = 4 + Math.floor(Math.random() * 6);
    var v = modal('<h2>Grown-ups only</h2><p>Press and hold the button for 3 seconds.</p><div class="row"><button class="btn hold" id="h"><i></i>Hold me</button></div><div id="q" style="display:none"><p>What is ' + a + ' + ' + b + '?</p><input id="ans" inputmode="numeric" style="max-width:140px"><div class="err"></div><div class="row"><button class="btn" id="ok">OK</button></div></div>');
    var h = $(v, '#h'), bar = $(v, '#h i'), t0 = 0, raf;
    function step() { var f = Math.min(1, (now() - t0) / 3000); bar.style.width = f * 100 + '%'; if (f >= 1) { $(v, '#q').style.display = ''; h.style.display = 'none'; } else raf = requestAnimationFrame(step); }
    h.addEventListener('pointerdown', function (e) { e.preventDefault(); t0 = now(); step(); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (n) { h.addEventListener(n, function () { cancelAnimationFrame(raf); if ($(v, '#q').style.display === 'none') bar.style.width = '0'; }); });
    $(v, '#ok').onclick = function () { if (+$(v, '#ans').value === a + b) { v.close(); then(); } else $(v, '.err').textContent = 'Not quite.'; };
  }
  function accountDialog() {
    var ps = ST.profiles || {}, ids = Object.keys(ps);
    var admin = CFG.admins && CFG.admins.indexOf(ST.auth.uid) >= 0;
    var v = modal('<h2>Account</h2><p class="note">Signed in as <b>' + esc(ST.auth.login) + '</b></p>' +
      '<h3>Players</h3>' + ids.map(function (id) { return '<div class="item">' + iconHtml(ps[id].icon, 40) + '<span class="t">' + esc(ps[id].tag) + (ps[id].kid ? ' <span class="note">(kid)</span>' : '') + '</span><button class="btn g small" data-e="' + id + '">Edit</button></div>'; }).join('') +
      '<div class="row"><button class="btn small" id="ak">+ Add kid player</button><button class="btn g small" id="aa">+ Add player</button></div>' +
      '<h3>Backups</h3><div id="bk" class="note">Checking…</div>' +
      '<h3>Account ID</h3><p class="note" style="user-select:all;-webkit-user-select:all">' + esc(ST.auth.uid) + '</p>' +
      '<div class="row">' + (admin ? '<a class="btn g small" style="text-decoration:none" href="' + ROOT + 'admin/">Admin</a>' : '') +
      '<button class="btn g small" id="so">Sign out</button><button class="btn r small" id="da">Delete account</button></div><div class="err"></div>');
    v.querySelectorAll('[data-e]').forEach(function (b) { b.onclick = function () { v.close(); profileDialog(b.dataset.e, { after: accountDialog }); }; });
    $(v, '#ak').onclick = function () { v.close(); profileDialog(null, { kid: true, after: accountDialog }); };
    $(v, '#aa').onclick = function () { v.close(); profileDialog(null, { after: accountDialog }); };
    $(v, '#so').onclick = function () { signOut(); };
    $(v, '#da').onclick = function () {
      if (this.dataset.sure !== '1') { this.dataset.sure = '1'; this.textContent = 'Tap again: deletes the account, all players and saves'; return; }
      this.disabled = true;
      deleteAccount().then(function () { location.href = ROOT; }, function () { $(v, '.err').textContent = 'Could not delete. Sign out and in again, then retry.'; });
    };
    if (ST.pid) listBackups().then(function (b) {
      var box = $(v, '#bk');
      if (!b.length) { box.textContent = 'No backups for ' + player().tag + '. One is kept when two devices clash.'; return; }
      box.innerHTML = b.map(function (x) { var g = GAMES[x.id] || { name: x.id }; return '<div class="item"><span class="t">' + esc(g.name) + ' <span class="note">from ' + new Date(x.data.prev.t).toLocaleString() + '</span></span><button class="btn g small" data-r="' + x.id + '">Restore</button></div>'; }).join('');
      box.querySelectorAll('[data-r]').forEach(function (r) { r.onclick = function () { r.disabled = true; restoreBackup(r.dataset.r).then(function () { r.textContent = 'Restored'; }, function () { r.textContent = 'Failed'; }); }; });
    }, function () { $(v, '#bk').textContent = 'Offline.'; });
  }

  // Leaderboards
  function boardDialog(slug) {
    var ranked = Object.keys(GAMES).filter(function (s) { return GAMES[s].score; });
    slug = slug && GAMES[slug] && GAMES[slug].score ? slug : ranked[0];
    var period = 'all';
    var v = modal('<h2>🏆 Leaderboards</h2>' + (HUB ? '<div class="tabs" id="gt">' + ranked.map(function (s) { return '<button data-s="' + s + '">' + GAMES[s].emoji + ' ' + esc(GAMES[s].name) + '</button>'; }).join('') + '</div>' : '<p style="font-weight:800">' + GAMES[slug].emoji + ' ' + esc(GAMES[slug].name) + '</p>') +
      '<div class="tabs" id="pt"><button data-p="wk">This week</button><button data-p="all">All time</button></div><p class="note" id="lb"></p><div id="list">Loading…</div><div id="mine"></div>');
    function draw() {
      if ($(v, '#gt')) $(v, '#gt').querySelectorAll('button').forEach(function (b) { b.className = b.dataset.s === slug ? 'on' : ''; });
      $(v, '#pt').querySelectorAll('button').forEach(function (b) { b.className = (b.dataset.p === 'all') === (period === 'all') ? 'on' : ''; });
      var sc = GAMES[slug].score, per = period === 'all' ? 'all' : weekId();
      $(v, '#lb').textContent = period === 'all' ? sc.label : (sc.kind === 'max' ? sc.label + ', players this week' : sc.label + ', gained this week');
      $(v, '#list').textContent = 'Loading…'; $(v, '#mine').innerHTML = '';
      var me = signedIn() && ST.pid ? ST.auth.uid + '_' + ST.pid : '';
      var want = slug + per;
      topScores(slug, per).then(function (rows) {
        if (want !== slug + (period === 'all' ? 'all' : weekId())) return;
        $(v, '#list').innerHTML = rows.length ? '<ol>' + rows.map(function (r, i) {
          return '<li class="' + (r.id === me ? 'me' : '') + '"><span class="n">' + (i + 1) + '</span>' + iconHtml(r.data.icon, 34) + '<span class="t">' + esc(r.data.tag) + '</span><span class="s">' + fmtScore(slug, r.data.score) + '</span></li>';
        }).join('') + '</ol>' : '<p class="note">No scores yet. Be the first!</p>';
        if (me && !rows.some(function (r) { return r.id === me; })) myRank(slug, per).then(function (m) {
          if (m) $(v, '#mine').innerHTML = '<ol><li class="me"><span class="n">' + m.rank + '</span>' + iconHtml(m.data.icon, 34) + '<span class="t">' + esc(m.data.tag) + '</span><span class="s">' + fmtScore(slug, m.data.score) + '</span></li></ol>';
        }).catch(function () {});
      }, function () { $(v, '#list').innerHTML = '<p class="note">Could not load. Check the internet.</p>'; });
    }
    if ($(v, '#gt')) $(v, '#gt').querySelectorAll('button').forEach(function (b) { b.onclick = function () { slug = b.dataset.s; draw(); }; });
    $(v, '#pt').querySelectorAll('button').forEach(function (b) { b.onclick = function () { period = b.dataset.p; draw(); }; });
    // make sure our own latest score is posted before showing the board
    (SLUG && GAMES[SLUG].key ? flush().then(function () { return postScore(GAMES[SLUG].key); }) : Promise.resolve()).then(draw, draw);
  }
  function boardsAllowed() { var p = player(); return !p || p.boards !== false; }

  // Hub: player chip + leaderboard button, top right
  var bar;
  function renderHub() {
    if (!CFG) return;
    if (bar) bar.remove();
    bar = el('<div class="bar"></div>');
    var p = player();
    if (signedIn() && boardsAllowed()) { var lb = el('<button class="chip plain">🏆</button>'); lb.onclick = function () { boardDialog(); }; bar.appendChild(lb); }
    if (!signedIn()) { var b = el('<button class="chip plain">👤 Sign in</button>'); b.onclick = function () { signInDialog('in'); }; bar.appendChild(b); }
    else if (p) { var c = el('<button class="chip">' + iconHtml(p.icon, 40) + '<span>' + esc(p.tag) + '</span></button>'); c.onclick = whoDialog; bar.appendChild(c); }
    else { var w = el('<button class="chip plain">Who\'s playing?</button>'); w.onclick = afterSignIn; bar.appendChild(w); }
    ui().appendChild(bar);
  }
  // Game: player badge next to the home button
  function renderGame() {
    var p = player(); if (!p) return;
    var b = el('<button class="badge" aria-label="Player">' + iconHtml(p.icon, 46) + '</button>');
    b.onclick = function () {
      var g = GAMES[SLUG], canBoard = g && g.score && boardsAllowed();
      var v = modal('<div class="row" style="margin-top:0">' + iconHtml(p.icon, 64) + '<h2 style="margin:0">' + esc(p.tag) + '</h2></div>' +
        '<div class="row">' + (canBoard ? '<button class="btn" id="lb">🏆 Leaderboard</button>' : '') + '<button class="btn g" id="sw">Switch player</button></div>');
      if ($(v, '#lb')) $(v, '#lb').onclick = function () { v.close(); boardDialog(SLUG); };
      $(v, '#sw').onclick = function () { flush(); location.href = ROOT + '#who'; };
    };
    ui().appendChild(b);
  }
  var bannerEl;
  function offerReload(auto) {
    if (bannerEl) return;
    var go = function () { if (auto) location.reload(); else adoptBlocked(); };
    bannerEl = el('<div class="banner">☁️ Newer progress from another device <button class="btn small" id="ld">Load it</button>' + (auto ? '' : '<button class="btn g small" id="kp">Keep this</button>') + '</div>');
    var add = function () {
      ui().appendChild(bannerEl);
      bannerEl.querySelector('#ld').onclick = go;
      if (bannerEl.querySelector('#kp')) bannerEl.querySelector('#kp').onclick = function () { bannerEl.remove(); bannerEl = null; keepLocal(); };
    };
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
  }

  /* ------------------------------------------------------------ start */
  if (!CFG) return;
  window.addEventListener('pagehide', function () { flush(true); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(true); else if (active() && SLUG && GAMES[SLUG] && GAMES[SLUG].key) pull([GAMES[SLUG].key]); });
  window.addEventListener('online', function () { flush(); });
  function start() {
    if (ADMIN) return;
    if (HUB) {
      renderHub();
      if (signedIn()) {
        loadProfiles().then(function () {
          renderHub();
          if (!ST.pid || location.hash === '#who') { history.replaceState(null, '', location.pathname); afterSignIn(); }
          return pull(Object.keys(KEYS)).then(function () { return flush(); });
        }).catch(function () {});
      }
    } else if (active() && GAMES[SLUG] && GAMES[SLUG].key) {
      renderGame();
      var k = GAMES[SLUG].key;
      pull([k]).then(function () { return flush(); }).then(function () { if (getMeta(k).s) postScore(k); });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  // for the admin page and tests
  window.PlayerSave = { state: function () { return ST; }, signIn: signIn, signUp: signUp, signOut: signOut, saveProfile: saveProfile, choose: choose,
    flush: flush, pull: pull, postScore: postScore, topScores: topScores, myRank: myRank, weekId: weekId, scoreOf: scoreOf,
    getDoc: getDoc, setDoc: setDoc, list: list, query: query, commit: commit, del: del, upd: upd, deleteProfile: deleteProfile,
    deleteAccount: deleteAccount, restoreBackup: restoreBackup, listBackups: listBackups, iconHtml: iconHtml, esc: esc,
    boardDialog: boardDialog, signInDialog: signInDialog, nsKey: nsKey, getMeta: getMeta, games: GAMES, css: CSS };
})();
