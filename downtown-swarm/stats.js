/* Play tracking with PostHog: anonymous events only, no names, no session recording.
   OFF until KEY holds the public project key (starts with phc_). EU projects: change HOST. */
(function () {
  'use strict';
  const KEY = 'phc_CkLLiA38fVbs8ct3JX64MNfkBtkUP9jgreTrubMideij';
  const HOST = 'https://us.i.posthog.com';
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname);
  if (!KEY || local || window.HOLD) return;

  const rid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  let id;
  try { id = localStorage.getItem('swarm-player'); if (!id) localStorage.setItem('swarm-player', id = rid()); }
  catch (e) { id = rid(); }

  function send(event, props) {
    try {
      fetch(HOST + '/i/v0/e/', {
        method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: KEY, event, distinct_id: id, properties: Object.assign({ game: 'downtown-swarm', $process_person_profile: false, $geoip_disable: true }, props) })
      }).catch(() => {});
    } catch (e) {}
  }

  let run = null;
  const done = (event) => {
    if (!run) return;
    send(event, Object.assign({ seconds: Math.round(G.t) }, run));
    run = null;
  };
  window.stats = {
    start() {
      done('level quit');
      run = { level: LV().n, difficulty: HARDS[hardAt].n, soldier: HEROES[hero].n };
      send('level started', run);
    },
    end(win) { done(win ? 'level won' : 'level lost'); },
    quit() { done('level quit'); }
  };
  addEventListener('pagehide', () => window.stats.quit());
  send('game opened');
})();
